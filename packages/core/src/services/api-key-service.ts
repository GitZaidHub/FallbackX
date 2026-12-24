import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import {
  API_KEY_FORMAT_PATTERN,
  generateApiKey,
  hashApiKey,
  safeHexEqual,
} from '../crypto';
import {ProjectPermission} from '../permissions';
import type {
  ApiKeyRepository,
  AuditLogRepository,
  ProjectRepository,
} from '../repositories';
import {
  ApiKeyScope,
  toPublicApiKey,
  type AuthenticatedApiKey,
  type PublicApiKey,
  type RequestContext,
} from '../types';
import type {ProjectService} from './project-service';

export interface ApiKeyServiceDependencies {
  apiKeyRepository: ApiKeyRepository;
  projectRepository: ProjectRepository;
  auditLogRepository: AuditLogRepository;
  projectService: ProjectService;
  apiKeyPepper: string;
}

export interface CreateApiKeyCommand {
  name: string;
  environment?: 'live' | 'test';
  scopes?: ApiKeyScope[];
  expiresAt?: Date | null;
}

export interface CreatedApiKeyResult {
  apiKey: PublicApiKey;
  /** Plaintext secret returned ONLY ONCE at creation time. */
  secretKey: string;
}

const DEFAULT_SCOPES: ApiKeyScope[] = [ApiKeyScope.LLM_INVOKE, ApiKeyScope.MODELS_READ];

export class ApiKeyService {
  private readonly apiKeys: ApiKeyRepository;
  private readonly projects: ProjectRepository;
  private readonly auditLogs: AuditLogRepository;
  private readonly projectService: ProjectService;
  private readonly pepper: string;

  constructor(deps: ApiKeyServiceDependencies) {
    this.apiKeys = deps.apiKeyRepository;
    this.projects = deps.projectRepository;
    this.auditLogs = deps.auditLogRepository;
    this.projectService = deps.projectService;
    this.pepper = deps.apiKeyPepper;
  }

  async createApiKey(
    userId: string,
    projectId: string,
    command: CreateApiKeyCommand,
    ctx: RequestContext = {},
  ): Promise<CreatedApiKeyResult> {
    await this.projectService.requireMembershipWithPermission(
      userId,
      projectId,
      ProjectPermission.API_KEY_CREATE,
    );

    const expiresAt = command.expiresAt ?? null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      throw new GatewayError(
        'API key expiration must be in the future',
        GatewayErrorCode.INVALID_REQUEST,
        400,
        true,
      );
    }

    const scopes =
      command.scopes && command.scopes.length > 0
        ? Array.from(new Set(command.scopes))
        : DEFAULT_SCOPES;

    const generated = generateApiKey(this.pepper, command.environment ?? 'live');
    const record = await this.apiKeys.create({
      projectId,
      createdByUserId: userId,
      name: command.name.trim(),
      keyPrefix: generated.keyPrefix,
      keyHash: generated.keyHash,
      scopes,
      expiresAt,
    });

    // Audit metadata never contains rawKey or keyHash.
    await this.auditLogs.record({
      projectId,
      actorUserId: userId,
      action: 'api_key.created',
      resourceType: 'api_key',
      resourceId: record.id,
      requestId: ctx.requestId ?? null,
      ipAddress: ctx.ipAddress ?? null,
      metadata: {
        name: record.name,
        keyPrefix: record.keyPrefix,
        scopes: record.scopes,
        expiresAt: record.expiresAt ? record.expiresAt.toISOString() : null,
      },
    });

    return {
      apiKey: toPublicApiKey(record),
      secretKey: generated.rawKey,
    };
  }

  async listApiKeys(userId: string, projectId: string): Promise<PublicApiKey[]> {
    await this.projectService.requireMembershipWithPermission(
      userId,
      projectId,
      ProjectPermission.API_KEY_READ,
    );

    const records = await this.apiKeys.listByProject(projectId);
    return records.map(toPublicApiKey);
  }

  async revokeApiKey(
    userId: string,
    projectId: string,
    keyId: string,
    ctx: RequestContext = {},
  ): Promise<PublicApiKey> {
    await this.projectService.requireMembershipWithPermission(
      userId,
      projectId,
      ProjectPermission.API_KEY_REVOKE,
    );

    const existing = await this.apiKeys.findByIdInProject(keyId, projectId);
    if (!existing) {
      throw new GatewayError('API key not found', GatewayErrorCode.NOT_FOUND, 404, true);
    }

    if (existing.revokedAt) {
      return toPublicApiKey(existing);
    }

    const revoked = await this.apiKeys.revoke(keyId, projectId, new Date());
    if (!revoked) {
      throw new GatewayError('API key not found', GatewayErrorCode.NOT_FOUND, 404, true);
    }

    await this.auditLogs.record({
      projectId,
      actorUserId: userId,
      action: 'api_key.revoked',
      resourceType: 'api_key',
      resourceId: revoked.id,
      requestId: ctx.requestId ?? null,
      ipAddress: ctx.ipAddress ?? null,
      metadata: {keyPrefix: revoked.keyPrefix},
    });

    return toPublicApiKey(revoked);
  }

  async authenticateApiKey(
    rawKey: string,
    requiredScope?: ApiKeyScope,
  ): Promise<AuthenticatedApiKey> {
    const trimmed = rawKey.trim();
    if (!API_KEY_FORMAT_PATTERN.test(trimmed)) {
      throw new GatewayError(
        'Invalid API key',
        GatewayErrorCode.API_KEY_INVALID,
        401,
        true,
      );
    }

    const computedHash = hashApiKey(trimmed, this.pepper);
    const record = await this.apiKeys.findByHash(computedHash);

    if (!record || !safeHexEqual(computedHash, record.keyHash)) {
      throw new GatewayError(
        'Invalid API key',
        GatewayErrorCode.API_KEY_INVALID,
        401,
        true,
      );
    }

    if (record.revokedAt) {
      throw new GatewayError(
        'API key has been revoked',
        GatewayErrorCode.API_KEY_REVOKED,
        401,
        true,
      );
    }

    if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) {
      throw new GatewayError(
        'API key has expired',
        GatewayErrorCode.API_KEY_EXPIRED,
        401,
        true,
      );
    }

    const project = await this.projects.findById(record.projectId);
    if (!project || !project.isActive) {
      throw new GatewayError(
        'API key project is inactive',
        GatewayErrorCode.FORBIDDEN,
        403,
        true,
      );
    }

    if (requiredScope && !record.scopes.includes(requiredScope)) {
      throw new GatewayError(
        'API key lacks required permission scope',
        GatewayErrorCode.FORBIDDEN,
        403,
        true,
      );
    }

    // Best-effort touch; never fail an otherwise valid request if updating lastUsedAt fails.
    this.apiKeys.markUsed(record.id, new Date()).catch(() => undefined);

    return {
      id: record.id,
      projectId: record.projectId,
      keyPrefix: record.keyPrefix,
      scopes: [...record.scopes],
    };
  }
}
