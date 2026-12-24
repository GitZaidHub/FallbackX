import {
  boolean,
  char,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const projectRoleEnum = pgEnum('project_role', [
  'owner',
  'admin',
  'member',
  'viewer',
]);

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: varchar('email', {length: 255}).notNull(),
    name: varchar('name', {length: 120}).notNull(),
    passwordHash: text('password_hash').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('users_email_unique_idx').on(table.email)],
);

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, {onDelete: 'restrict'}),
    name: varchar('name', {length: 120}).notNull(),
    slug: varchar('slug', {length: 80}).notNull(),
    description: varchar('description', {length: 500}),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('projects_owner_slug_unique_idx').on(table.ownerUserId, table.slug),
    index('projects_owner_user_id_idx').on(table.ownerUserId),
  ],
);

export const projectMembers = pgTable(
  'project_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, {onDelete: 'cascade'}),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, {onDelete: 'cascade'}),
    role: projectRoleEnum('role').notNull(),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('project_members_project_user_unique_idx').on(table.projectId, table.userId),
    index('project_members_user_id_idx').on(table.userId),
  ],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, {onDelete: 'cascade'}),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, {onDelete: 'restrict'}),
    name: varchar('name', {length: 120}).notNull(),
    keyPrefix: varchar('key_prefix', {length: 24}).notNull(),
    keyHash: char('key_hash', {length: 64}).notNull(),
    scopes: text('scopes').array().notNull(),
    expiresAt: timestamp('expires_at', {withTimezone: true}),
    revokedAt: timestamp('revoked_at', {withTimezone: true}),
    lastUsedAt: timestamp('last_used_at', {withTimezone: true}),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('api_keys_key_hash_unique_idx').on(table.keyHash),
    index('api_keys_project_revoked_idx').on(table.projectId, table.revokedAt),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id').references(() => projects.id, {onDelete: 'set null'}),
    actorUserId: uuid('actor_user_id').references(() => users.id, {onDelete: 'set null'}),
    actorApiKeyId: uuid('actor_api_key_id').references(() => apiKeys.id, {onDelete: 'set null'}),
    action: varchar('action', {length: 80}).notNull(),
    resourceType: varchar('resource_type', {length: 60}).notNull(),
    resourceId: varchar('resource_id', {length: 120}),
    requestId: varchar('request_id', {length: 128}),
    ipAddress: varchar('ip_address', {length: 64}),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (table) => [
    index('audit_logs_project_created_idx').on(table.projectId, table.createdAt),
    index('audit_logs_actor_user_created_idx').on(table.actorUserId, table.createdAt),
    index('audit_logs_action_idx').on(table.action),
  ],
);

export const routingPolicies = pgTable(
  'routing_policies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, {onDelete: 'cascade'}),
    version: integer('version').notNull().default(1),
    name: varchar('name', {length: 120}).notNull().default('default'),
    enabled: boolean('enabled').notNull().default(true),
    targets: jsonb('targets').$type<Array<{
      provider: string;
      model: string;
      priority: number;
      timeoutMs?: number;
      enabled: boolean;
    }>>().notNull(),
    maxFallbackAttempts: integer('max_fallback_attempts').notNull().default(3),
    requireCapabilities: jsonb('require_capabilities').$type<{
      streaming?: boolean;
      jsonMode?: boolean;
      systemPrompt?: boolean;
    }>().notNull().default({systemPrompt: true}),
    createdAt: timestamp('created_at', {withTimezone: true}).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', {withTimezone: true}).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('routing_policies_project_unique_idx').on(table.projectId)],
);
