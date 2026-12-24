-- FallbackX Phase 5 Migration: Per-Project Routing Policies
CREATE TABLE IF NOT EXISTS "routing_policies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "version" integer DEFAULT 1 NOT NULL,
  "name" varchar(120) DEFAULT 'default' NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "targets" jsonb NOT NULL,
  "max_fallback_attempts" integer DEFAULT 3 NOT NULL,
  "require_capabilities" jsonb DEFAULT '{"systemPrompt":true}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "routing_policies_project_unique_idx"
  ON "routing_policies" USING btree ("project_id");
