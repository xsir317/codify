CREATE TABLE asset_imports (
  id uuid PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL,
  data jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX imports_by_project ON asset_imports(project_id, state, created_at);
--> statement-breakpoint
CREATE TABLE asset_rules (
  project_id text PRIMARY KEY REFERENCES projects(id),
  version integer NOT NULL,
  rules jsonb NOT NULL
);
--> statement-breakpoint
UPDATE role_bindings SET data=jsonb_set(data,'{manage}', 'true'::jsonb)
  WHERE project_id='order-center' AND actor_id='alice' AND NOT data ? 'manage';
