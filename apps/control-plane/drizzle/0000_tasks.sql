CREATE TABLE projects (
  id text PRIMARY KEY,
  data jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE role_bindings (
  project_id text NOT NULL REFERENCES projects (id),
  actor_id text NOT NULL,
  data jsonb NOT NULL,
  PRIMARY KEY (project_id, actor_id)
);
--> statement-breakpoint
CREATE TABLE tasks (
  id uuid PRIMARY KEY,
  project_id text NOT NULL,
  actor_id text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL,
  version integer NOT NULL,
  FOREIGN KEY (project_id, actor_id) REFERENCES role_bindings (project_id, actor_id)
);
--> statement-breakpoint
CREATE INDEX tasks_queue_idx ON tasks (project_id, status, created_at);
--> statement-breakpoint
CREATE TABLE task_revisions (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES tasks (id),
  ordinal integer NOT NULL,
  data jsonb NOT NULL,
  UNIQUE (task_id, ordinal),
  UNIQUE (task_id, id)
);
--> statement-breakpoint
CREATE TABLE task_attempts (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES tasks (id),
  revision_id uuid NOT NULL,
  ordinal integer NOT NULL,
  active boolean NOT NULL,
  data jsonb NOT NULL,
  UNIQUE (task_id, ordinal),
  FOREIGN KEY (task_id, revision_id) REFERENCES task_revisions (task_id, id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX tasks_one_active_idx ON task_attempts (task_id) WHERE active;
--> statement-breakpoint
CREATE TABLE task_events (
  task_id uuid NOT NULL REFERENCES tasks (id),
  seq integer NOT NULL,
  data jsonb NOT NULL,
  PRIMARY KEY (task_id, seq)
);
