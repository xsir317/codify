ALTER TABLE agent_sessions ADD COLUMN provider_session text UNIQUE;
--> statement-breakpoint
CREATE TABLE opencode_nodes (
  project_id text PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  version text NOT NULL,
  seen_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX threads_opencode_pending ON threads (project_id, updated_at)
  WHERE data->'agent'->'bound'->>'engine' = 'opencode' AND data->'agent'->>'active' IS NOT NULL;
