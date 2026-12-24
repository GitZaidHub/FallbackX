import type {
  ApiKeyRecord,
  AuditLogRecord,
  ProjectMemberRecord,
  ProjectRecord,
  ProjectRole,
  UserRecord,
} from './types';

export interface CreateUserInput {
  email: string;
  name: string;
  passwordHash: string;
}

export interface UserRepository {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  create(input: CreateUserInput): Promise<UserRecord>;
}

export interface CreateProjectInput {
  ownerUserId: string;
  name: string;
  slug: string;
  description: string | null;
}

export interface UpdateProjectInput {
  name?: string;
  description?: string | null;
  isActive?: boolean;
}

export interface ProjectWithMemberRole {
  project: ProjectRecord;
  role: ProjectRole;
}

export interface ProjectRepository {
  createWithOwner(input: CreateProjectInput): Promise<{
    project: ProjectRecord;
    membership: ProjectMemberRecord;
  }>;
  findById(id: string): Promise<ProjectRecord | null>;
  findByIdForUser(projectId: string, userId: string): Promise<ProjectWithMemberRole | null>;
  listForUser(userId: string): Promise<ProjectWithMemberRole[]>;
  update(projectId: string, input: UpdateProjectInput): Promise<ProjectRecord | null>;
  delete(projectId: string): Promise<boolean>;
}

export interface CreateApiKeyInput {
  projectId: string;
  createdByUserId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: string[];
  expiresAt: Date | null;
}

export interface ApiKeyRepository {
  create(input: CreateApiKeyInput): Promise<ApiKeyRecord>;
  findByIdInProject(keyId: string, projectId: string): Promise<ApiKeyRecord | null>;
  findByHash(keyHash: string): Promise<ApiKeyRecord | null>;
  listByProject(projectId: string): Promise<ApiKeyRecord[]>;
  revoke(keyId: string, projectId: string, revokedAt: Date): Promise<ApiKeyRecord | null>;
  markUsed(keyId: string, usedAt: Date): Promise<void>;
}

export interface CreateAuditLogInput {
  projectId?: string | null;
  actorUserId?: string | null;
  actorApiKeyId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  requestId?: string | null;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditLogRepository {
  record(input: CreateAuditLogInput): Promise<AuditLogRecord>;
  listByProject(projectId: string, limit: number): Promise<AuditLogRecord[]>;
}
