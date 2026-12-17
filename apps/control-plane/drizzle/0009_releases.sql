-- Only the control plane can use this local sample adapter. Append-only
-- effects are separate from what the controller has been able to confirm.
CREATE TABLE mock_releases (
  seq bigserial PRIMARY KEY,
  id uuid NOT NULL UNIQUE,
  project_id text NOT NULL REFERENCES projects(id),
  mode text NOT NULL CHECK (mode IN ('activity','brand')),
  thread_id uuid NOT NULL REFERENCES threads(id),
  binding text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('SUCCEEDED','FAILED','UNKNOWN')),
  created_at timestamptz NOT NULL DEFAULT now(),
  data jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX mock_release_history ON mock_releases(thread_id,seq);
--> statement-breakpoint
CREATE TABLE mock_effects (
  delivery_id uuid PRIMARY KEY REFERENCES mock_releases(id),
  project_id text NOT NULL REFERENCES projects(id),
  mode text NOT NULL CHECK (mode IN ('activity','brand')),
  target text NOT NULL CHECK (target IN ('test','live')),
  generation integer NOT NULL CHECK (generation > 0),
  applied_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(project_id,mode,target,generation)
);
--> statement-breakpoint
CREATE TABLE brand_checkpoints (
  seq bigserial PRIMARY KEY,
  id uuid NOT NULL UNIQUE,
  project_id text NOT NULL REFERENCES projects(id),
  thread_id uuid NOT NULL REFERENCES threads(id),
  deployment_id uuid NOT NULL REFERENCES mock_effects(delivery_id),
  binding text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('PENDING','PASS','REVISE')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  data jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX brand_checkpoint_history ON brand_checkpoints(thread_id,seq);
