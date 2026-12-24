-- FallbackX Phase 2 Migration: Authentication, Projects, API Keys, and Audit Logs
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

DO $$ BEGIN
  CREATE TYPE "public"."project_role" AS ENUM ('owner', 'admin', 'member', 'viewer');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email" varchar(255) NOT NULL,
  "name" varchar(120) NOT NULL,
  "password_hash" text NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "users_email_unique_idx" ON "users" USING btree ("email");

CREATE TABLE IF NOT EXISTS "projects" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "owner_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE restrict,
  "name" varchar(120) NOT NULL,
  "slug" varchar(80) NOT NULL,
  "description" varchar(500),
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "projects_owner_slug_unique_idx" ON "projects" USING btree ("owner_user_id", "slug");
CREATE INDEX IF NOT EXISTS "projects_owner_user_id_idx" ON "projects" USING btree ("owner_user_id");

CREATE TABLE IF NOT EXISTS "project_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "role" "public"."project_role" NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "project_members_project_user_unique_idx" ON "project_members" USING btree ("project_id", "user_id");
CREATE INDEX IF NOT EXISTS "project_members_user_id_idx" ON "project_members" USING btree ("user_id");

CREATE TABLE IF NOT EXISTS "api_keys" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "created_by_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE restrict,
  "name" varchar(120) NOT NULL,
  "key_prefix" varchar(24) NOT NULL,
  "key_hash" char(64) NOT NULL,
  "scopes" text[] NOT NULL,
  "expires_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  "last_used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "api_keys_key_hash_unique_idx" ON "api_keys" USING btree ("key_hash");
CREATE INDEX IF NOT EXISTS "api_keys_project_revoked_idx" ON "api_keys" USING btree ("project_id", "revoked_at");

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid REFERENCES "projects"("id") ON DELETE set null,
  "actor_user_id" uuid REFERENCES "users"("id") ON DELETE set null,
  "actor_api_key_id" uuid REFERENCES "api_keys"("id") ON DELETE set null,
  "action" varchar(80) NOT NULL,
  "resource_type" varchar(60) NOT NULL,
  "resource_id" varchar(120),
  "request_id" varchar(128),
  "ip_address" varchar(64),
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "audit_logs_project_created_idx" ON "audit_logs" USING btree ("project_id", "created_at");
CREATE INDEX IF NOT EXISTS "audit_logs_actor_user_created_idx" ON "audit_logs" USING btree ("actor_user_id", "created_at");
CREATE INDEX IF NOT EXISTS "audit_logs_action_idx" ON "audit_logs" USING btree ("action");
