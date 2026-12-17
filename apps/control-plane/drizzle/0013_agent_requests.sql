-- A pending scope decision may reserve a binding without submitting a message.
ALTER TABLE mock_agent_sessions DROP CONSTRAINT mock_agent_sessions_turns_check,
  ALTER COLUMN last_message_id DROP NOT NULL,
  ADD CONSTRAINT mock_agent_sessions_turns_check
  CHECK ((turns = 0 AND last_message_id IS NULL) OR (turns > 0 AND last_message_id IS NOT NULL));
--> statement-breakpoint
ALTER TABLE agent_sessions ADD COLUMN engine text NOT NULL DEFAULT 'mock-opencode';
--> statement-breakpoint
CREATE TABLE agent_requests (
  id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  message_id uuid NOT NULL,
  selection jsonb NOT NULL,
  UNIQUE(thread_id, message_id)
);
--> statement-breakpoint
CREATE INDEX threads_agent_due ON threads(project_id, ((data->'agent'->>'due')::bigint))
  WHERE data->'agent'->>'due' IS NOT NULL;
