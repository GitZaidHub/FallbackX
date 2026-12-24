import type {ProviderRegistry} from '@fallbackx/providers';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import {ProjectPermission} from '../permissions';
import type {AuditLogRepository} from '../repositories';
import type {ProjectService} from '../services/project-service';
import type {RequestContext} from '../types';
import {
  buildDefaultRoutingPolicy,
  type PublicRoutingPolicy,
  type RoutingPolicyRecord,
  type RoutingPolicyRepository,
  type RoutingTarget,
  type UpsertRoutingPolicyInput,
} from './types';

export interface RoutingPolicyServiceDependencies {
  routingPolicyRepository: RoutingPolicyRepository;
  projectService: ProjectService;
  auditLogRepository: AuditLogRepository;
  providerRegistry: ProviderRegistry;
  defaultTargets?: readonly RoutingTarget[];
}

function toPublicPolicy(record: RoutingPolicyRecord): PublicRoutingPolicy {
  return {
    id: record.id,
    projectId: record.projectId,
    version: record.version,
    name: record.name,
    enabled: record.enabled,
    targets: [...record.targets].sort((a, b) => a.priority - b.priority),
    maxFallbackAttempts: record.maxFallbackAttempts,
    requireCapabilities: {...record.requireCapabilities},
    isDefault: false,
    updatedAt: record.updatedAt.toISOString(),
  };
}

export class RoutingPolicyService {
  private readonly repo: RoutingPolicyRepository;
  private readonly projectService: ProjectService;
  private readonly auditLogs: AuditLogRepository;
  private readonly registry: ProviderRegistry;
  private readonly defaultTargets?: readonly RoutingTarget[];

  constructor(deps: RoutingPolicyServiceDependencies) {
    this.repo = deps.routingPolicyRepository;
    this.projectService = deps.projectService;
    this.auditLogs = deps.auditLogRepository;
    this.registry = deps.providerRegistry;
    this.defaultTargets = deps.defaultTargets;
  }

  async resolveEffectivePolicy(projectId: string): Promise<PublicRoutingPolicy> {
    const stored = await this.repo.findByProjectId(projectId);
    if (!stored) {
      return buildDefaultRoutingPolicy(projectId, this.defaultTargets);
    }
    return toPublicPolicy(stored);
  }

  async getPolicyForUser(userId: string, projectId: string): Promise<PublicRoutingPolicy> {
    await this.projectService.requireMembershipWithPermission(
      userId,
      projectId,
      ProjectPermission.ROUTING_READ,
    );

    return this.resolveEffectivePolicy(projectId);
  }

  async upsertPolicyForUser(
    userId: string,
    projectId: string,
    input: UpsertRoutingPolicyInput,
    ctx: RequestContext = {},
  ): Promise<PublicRoutingPolicy> {
    await this.projectService.requireMembershipWithPermission(
      userId,
      projectId,
      ProjectPermission.ROUTING_UPDATE,
    );

    const enabledTargets = input.targets.filter((target) => target.enabled);
    if (enabledTargets.length === 0) {
      throw new GatewayError(
        'Routing policy must include at least one enabled target',
        GatewayErrorCode.INVALID_REQUEST,
        400,
        true,
      );
    }

    const seenPairs = new Set<string>();
    for (const target of input.targets) {
      const pairKey = `${target.provider}:${target.model}`;
      if (seenPairs.has(pairKey)) {
        throw new GatewayError(
          `Duplicate routing target: ${pairKey}`,
          GatewayErrorCode.INVALID_REQUEST,
          400,
          true,
        );
      }
      seenPairs.add(pairKey);

      const provider = this.registry.get(target.provider);
      if (!provider) {
        throw new GatewayError(
          `Unknown or unregistered provider: ${target.provider}`,
          GatewayErrorCode.INVALID_REQUEST,
          400,
          true,
        );
      }

      if (!provider.supportsModel(target.model)) {
        throw new GatewayError(
          `Model ${target.model} is not supported by provider ${target.provider}`,
          GatewayErrorCode.INVALID_REQUEST,
          400,
          true,
        );
      }
    }

    const normalizedTargets = [...input.targets].sort((a, b) => a.priority - b.priority);
    const saved = await this.repo.upsertForProject(projectId, {
      name: input.name.trim(),
      enabled: input.enabled,
      targets: normalizedTargets,
      maxFallbackAttempts: input.maxFallbackAttempts,
      requireCapabilities: input.requireCapabilities,
    });

    await this.auditLogs.record({
      projectId,
      actorUserId: userId,
      action: 'routing_policy.updated',
      resourceType: 'routing_policy',
      resourceId: saved.id,
      requestId: ctx.requestId ?? null,
      ipAddress: ctx.ipAddress ?? null,
      metadata: {
        version: saved.version,
        enabled: saved.enabled,
        targetCount: saved.targets.length,
        targets: saved.targets.map((target) => `${target.provider}:${target.model}`),
      },
    });

    return toPublicPolicy(saved);
  }
}
