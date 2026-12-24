import {desc, eq} from 'drizzle-orm';
import type {
  AuditLogRecord,
  AuditLogRepository,
  CreateAuditLogInput,
} from '@fallbackx/core';
import type {FallbackXDatabase} from '../drizzle';
import {auditLogs} from '../schema';

export class DrizzleAuditLogRepository implements AuditLogRepository {
  constructor(private readonly db: FallbackXDatabase) {}

  async record(input: CreateAuditLogInput): Promise<AuditLogRecord> {
    const [created] = await this.db
      .insert(auditLogs)
      .values({
        projectId: input.projectId ?? null,
        actorUserId: input.actorUserId ?? null,
        actorApiKeyId: input.actorApiKeyId ?? null,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId ?? null,
        requestId: input.requestId ?? null,
        ipAddress: input.ipAddress ?? null,
        metadata: input.metadata ?? {},
      })
      .returning();

    if (!created) {
      throw new Error('Failed to record audit log');
    }
    return created;
  }

  async listByProject(projectId: string, limit: number): Promise<AuditLogRecord[]> {
    return this.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.projectId, projectId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit);
  }
}
