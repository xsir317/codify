CREATE TABLE role_changes (
  project_id text NOT NULL,
  actor_id text NOT NULL,
  version integer NOT NULL,
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  page_dev boolean NOT NULL,
  FOREIGN KEY (project_id, actor_id) REFERENCES role_bindings(project_id, actor_id),
  PRIMARY KEY (project_id,actor_id,version)
);
