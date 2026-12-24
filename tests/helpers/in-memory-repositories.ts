import crypto from 'node:crypto';
import {
  ProjectRole,
  type ApiKeyRecord,
  type ApiKeyRepository,
  type AuditLogRecord,
  type AuditLogRepository,
  type CreateApiKeyInput,
  type CreateAuditLogInput,
  type CreateProjectInput,
  type CreateUserInput,
  type ProjectMemberRecord,
  type ProjectRecord,
  type ProjectRepository,
  type ProjectWithMemberRole,
  type UpdateProjectInput,
  type UserRecord,
  type UserRepository,
} from '@fallbackx/core';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';

export class InMemoryUserRepository implements UserRepository {
  private readonly byId = new Map<string, UserRecord>();

  async findByEmail(email: string): Promise<UserRecord | null> {
    for (const user of this.byId.values()) {
      if (user.email === email) {
        return user;
      }
    }
    return null;
  }

  async findById(id: string): Promise<UserRecord | null> {
    return this.byId.get(id) ?? null;
  }

  async create(input: CreateUserInput): Promise<UserRecord> {
    const existing = await this.findByEmail(input.email);
    if (existing) {
      throw new GatewayError(
        'An account with this email already exists',
        GatewayErrorCode.CONFLICT,
        409,
        true,
      );
    }

    const now = new Date();
    const record: UserRecord = {
      id: crypto.randomUUID(),
      email: input.email,
      name: input.name,
      passwordHash: input.passwordHash,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    this.byId.set(record.id, record);
    return record;
  }
}

export class InMemoryProjectRepository implements ProjectRepository {
  private readonly projects = new Map<string, ProjectRecord>();
  private readonly members = new Map<string, ProjectMemberRecord>();

  async createWithOwner(input: CreateProjectInput): Promise<{
    project: ProjectRecord;
    membership: ProjectMemberRecord;
  }> {
    for (const project of this.projects.values()) {
      if (project.ownerUserId === input.ownerUserId && project.slug === input.slug) {
        throw new GatewayError(
          'A project with this slug already exists in your account',
          GatewayErrorCode.CONFLICT,
          409,
          true,
        );
      }
    }

    const now = new Date();
    const project: ProjectRecord = {
      id: crypto.randomUUID(),
      ownerUserId: input.ownerUserId,
      name: input.name,
      slug: input.slug,
      description: input.description,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    const membership: ProjectMemberRecord = {
      id: crypto.randomUUID(),
      projectId: project.id,
      userId: input.ownerUserId,
      role: ProjectRole.OWNER,
      createdAt: now,
    };

    this.projects.set(project.id, project);
    this.members.set(`${project.id}:${membership.userId}`, membership);
    return {project, membership};
  }

  addMember(projectId: string, userId: string, role: ProjectRole): void {
    this.members.set(`${projectId}:${userId}`, {
      id: crypto.randomUUID(),
      projectId,
      userId,
      role,
      createdAt: new Date(),
    });
  }

  async findById(id: string): Promise<ProjectRecord | null> {
    return this.projects.get(id) ?? null;
  }

  async findByIdForUser(
    projectId: string,
    userId: string,
  ): Promise<ProjectWithMemberRole | null> {
    const membership = this.members.get(`${projectId}:${userId}`);
    if (!membership) {
      return null;
    }
    const project = this.projects.get(projectId);
    if (!project) {
      return null;
    }
    return {project, role: membership.role};
  }

  async listForUser(userId: string): Promise<ProjectWithMemberRole[]> {
    const results: ProjectWithMemberRole[] = [];
    for (const membership of this.members.values()) {
      if (membership.userId !== userId) {
        continue;
      }
      const project = this.projects.get(membership.projectId);
      if (project) {
        results.push({project, role: membership.role});
      }
    }
    return results.sort((a, b) => b.project.createdAt.getTime() - a.project.createdAt.getTime());
  }

  async update(projectId: string, input: UpdateProjectInput): Promise<ProjectRecord | null> {
    const existing = this.projects.get(projectId);
    if (!existing) {
      return null;
    }
    const updated: ProjectRecord = {
      ...existing,
      ...(input.name !== undefined ? {name: input.name} : {}),
      ...(input.description !== undefined ? {description: input.description} : {}),
      ...(input.isActive !== undefined ? {isActive: input.isActive} : {}),
      updatedAt: new Date(),
    };
    this.projects.set(projectId, updated);
    return updated;
  }

  async delete(projectId: string): Promise<boolean> {
    if (!this.projects.has(projectId)) {
      return false;
    }
    this.projects.delete(projectId);
    for (const key of Array.from(this.members.keys())) {
      if (key.startsWith(`${projectId}:`)) {
        this.members.delete(key);
      }
    }
    return true;
  }
}

export class InMemoryApiKeyRepository implements ApiKeyRepository {
  private readonly byId = new Map<string, ApiKeyRecord>();

  async create(input: CreateApiKeyInput): Promise<ApiKeyRecord> {
    const record: ApiKeyRecord = {
      id: crypto.randomUUID(),
      projectId: input.projectId,
      createdByUserId: input.createdByUserId,
      name: input.name,
      keyPrefix: input.keyPrefix,
      keyHash: input.keyHash,
      scopes: [...input.scopes],
      expiresAt: input.expiresAt,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: new Date(),
    };
    this.byId.set(record.id, record);
    return record;
  }

  async findByIdInProject(keyId: string, projectId: string): Promise<ApiKeyRecord | null> {
    const record = this.byId.get(keyId);
    if (!record || record.projectId !== projectId) {
      return null;
    }
    return record;
  }

  async findByHash(keyHash: string): Promise<ApiKeyRecord | null> {
    for (const record of this.byId.values()) {
      if (record.keyHash === keyHash) {
        return record;
      }
    }
    return null;
  }

  async listByProject(projectId: string): Promise<ApiKeyRecord[]> {
    return Array.from(this.byId.values())
      .filter((record) => record.projectId === projectId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async revoke(keyId: string, projectId: string, revokedAt: Date): Promise<ApiKeyRecord | null> {
    const existing = await this.findByIdInProject(keyId, projectId);
    if (!existing) {
      return null;
    }
    const updated: ApiKeyRecord = {...existing, revokedAt};
    this.byId.set(keyId, updated);
    return updated;
  }

  async markUsed(keyId: string, usedAt: Date): Promise<void> {
    const existing = this.byId.get(keyId);
    if (existing) {
      this.byId.set(keyId, {...existing, lastUsedAt: usedAt});
    }
  }

  /** Test helper to simulate an already-expired API key in storage. */
  forceExpiresAt(keyId: string, expiresAt: Date): void {
    const existing = this.byId.get(keyId);
    if (existing) {
      this.byId.set(keyId, {...existing, expiresAt});
    }
  }
}

export class InMemoryAuditLogRepository implements AuditLogRepository {
  public readonly entries: AuditLogRecord[] = [];

  async record(input: CreateAuditLogInput): Promise<AuditLogRecord> {
    const entry: AuditLogRecord = {
      id: crypto.randomUUID(),
      projectId: input.projectId ?? null,
      actorUserId: input.actorUserId ?? null,
      actorApiKeyId: input.actorApiKeyId ?? null,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      requestId: input.requestId ?? null,
      ipAddress: input.ipAddress ?? null,
      metadata: input.metadata ?? {},
      createdAt: new Date(),
    };
    this.entries.push(entry);
    return entry;
  }

  async listByProject(projectId: string, limit: number): Promise<AuditLogRecord[]> {
    return this.entries
      .filter((entry) => entry.projectId === projectId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }
}
