CREATE TABLE project_context (
  project_id text PRIMARY KEY REFERENCES projects(id),
  version integer NOT NULL,
  profile jsonb NOT NULL,
  metrics jsonb NOT NULL,
  author text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE metric_events (
  project_id text NOT NULL REFERENCES projects(id),
  event_id uuid NOT NULL,
  digest text NOT NULL,
  actor_id text NOT NULL,
  data jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id, event_id)
);
--> statement-breakpoint
CREATE TABLE context_snapshots (
  id uuid PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id),
  review_id uuid NOT NULL UNIQUE,
  data jsonb NOT NULL
);
