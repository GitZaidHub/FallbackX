import {and, desc, eq} from 'drizzle-orm';
import type {ApiKeyRecord, ApiKeyRepository, CreateApiKeyInput} from '@fallbackx/core';
import type {FallbackXDatabase} from '../drizzle';
import {apiKeys} from '../schema';

export class DrizzleApiKeyRepository implements ApiKeyRepository {
  constructor(private readonly db: FallbackXDatabase) {}

  async create(input: CreateApiKeyInput): Promise<ApiKeyRecord> {
    const [created] = await this.db
      .insert(apiKeys)
      .values({
        projectId: input.projectId,
        createdByUserId: input.createdByUserId,
        name: input.name,
        keyPrefix: input.keyPrefix,
        keyHash: input.keyHash,
        scopes: input.scopes,
        expiresAt: input.expiresAt,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create API key');
    }
    return created;
  }

  async findByIdInProject(keyId: string, projectId: string): Promise<ApiKeyRecord | null> {
    const rows = await this.db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.projectId, projectId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async findByHash(keyHash: string): Promise<ApiKeyRecord | null> {
    const rows = await this.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, keyHash))
      .limit(1);
    return rows[0] ?? null;
  }

  async listByProject(projectId: string): Promise<ApiKeyRecord[]> {
    return this.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.projectId, projectId))
      .orderBy(desc(apiKeys.createdAt));
  }

  async revoke(keyId: string, projectId: string, revokedAt: Date): Promise<ApiKeyRecord | null> {
    const [updated] = await this.db
      .update(apiKeys)
      .set({revokedAt})
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.projectId, projectId)))
      .returning();
    return updated ?? null;
  }

  async markUsed(keyId: string, usedAt: Date): Promise<void> {
    await this.db.update(apiKeys).set({lastUsedAt: usedAt}).where(eq(apiKeys.id, keyId));
  }
}
