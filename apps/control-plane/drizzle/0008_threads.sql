CREATE TABLE threads (
  id uuid PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id),
  actor_id text NOT NULL,
  first_message uuid NOT NULL,
  updated_at timestamptz NOT NULL,
  data jsonb NOT NULL,
  UNIQUE(project_id, actor_id, first_message)
);
--> statement-breakpoint
CREATE INDEX threads_recent ON threads(project_id, actor_id, updated_at DESC);
--> statement-breakpoint
-- Old task ids, signatures, decisions and receipts are preserved. A terminal run
-- does not establish that a person closed a conversation.
INSERT INTO threads(id,project_id,actor_id,first_message,updated_at,data)
 SELECT t.id,t.project_id,t.actor_id,t.id,t.created_at,
 jsonb_build_object('status','OPEN','project','pr','turns',jsonb_build_array(
 jsonb_build_object('clientMessageId',t.id,'runId',t.id,'at',t.created_at,'text',r.data->'request'->>'instruction')))
 FROM tasks t JOIN task_revisions r ON t.id=r.task_id AND r.ordinal=0
 WHERE NOT (t.workflow ? 'chat')
 ON CONFLICT DO NOTHING;
