import {eq, sql} from 'drizzle-orm';
import type {
  RoutingPolicyRecord,
  RoutingPolicyRepository,
  RoutingTarget,
  UpsertRoutingPolicyInput,
} from '@fallbackx/core';
import type {FallbackXDatabase} from '../drizzle';
import {routingPolicies} from '../schema';

function mapRow(row: typeof routingPolicies.$inferSelect): RoutingPolicyRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    version: row.version,
    name: row.name,
    enabled: row.enabled,
    targets: row.targets as RoutingTarget[],
    maxFallbackAttempts: row.maxFallbackAttempts,
    requireCapabilities: row.requireCapabilities,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class DrizzleRoutingPolicyRepository implements RoutingPolicyRepository {
  constructor(private readonly db: FallbackXDatabase) {}

  async findByProjectId(projectId: string): Promise<RoutingPolicyRecord | null> {
    const rows = await this.db
      .select()
      .from(routingPolicies)
      .where(eq(routingPolicies.projectId, projectId))
      .limit(1);

    const row = rows[0];
    return row ? mapRow(row) : null;
  }

  async upsertForProject(
    projectId: string,
    input: UpsertRoutingPolicyInput,
  ): Promise<RoutingPolicyRecord> {
    const now = new Date();
    const [saved] = await this.db
      .insert(routingPolicies)
      .values({
        projectId,
        version: 1,
        name: input.name,
        enabled: input.enabled,
        targets: input.targets,
        maxFallbackAttempts: input.maxFallbackAttempts,
        requireCapabilities: input.requireCapabilities,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: routingPolicies.projectId,
        set: {
          version: sql`${routingPolicies.version} + 1`,
          name: input.name,
          enabled: input.enabled,
          targets: input.targets,
          maxFallbackAttempts: input.maxFallbackAttempts,
          requireCapabilities: input.requireCapabilities,
          updatedAt: now,
        },
      })
      .returning();

    if (!saved) {
      throw new Error('Failed to persist routing policy');
    }

    return mapRow(saved);
  }
}
