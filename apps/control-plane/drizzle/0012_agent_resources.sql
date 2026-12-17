CREATE TABLE agent_settings (
  project_id text PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  data jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE agent_files (
  id uuid PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  actor_id text NOT NULL,
  role_version integer NOT NULL,
  thread_id uuid REFERENCES threads(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  data jsonb NOT NULL,
  content text NOT NULL
);
--> statement-breakpoint
CREATE INDEX agent_files_thread ON agent_files(thread_id);
--> statement-breakpoint
CREATE INDEX agent_files_staged ON agent_files(created_at) WHERE thread_id IS NULL;
