-- Only fixed summary codes and internal references. Never store tool output here.
CREATE TABLE environment_reports (
  project_id text NOT NULL,
  environment_version integer NOT NULL,
  issue text NOT NULL CHECK (issue IN ('guide','invalid','unavailable')),
  thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  seen_at timestamptz NOT NULL DEFAULT now(),
  disposition text NOT NULL DEFAULT 'open' CHECK (disposition IN ('open','resolved','dismissed')),
  actor text,
  handled_at timestamptz,
  PRIMARY KEY(project_id,environment_version,issue,thread_id)
);
