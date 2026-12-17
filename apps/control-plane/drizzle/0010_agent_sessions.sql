-- Existing conversations have no synthetic engine history. Bind on first use.
CREATE TABLE agent_sessions (
  binding_id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  native_id uuid NOT NULL UNIQUE,
  read_scope text NOT NULL,
  last_used_at timestamptz NOT NULL,
  ended_at timestamptz,
  end_reason text CHECK (end_reason IN ('expired','lost','closed','replaced')),
  cleaned_at timestamptz,
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CHECK (cleaned_at IS NULL OR ended_at IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX agent_sessions_current ON agent_sessions(thread_id)
 WHERE end_reason IS DISTINCT FROM 'replaced';
--> statement-breakpoint
CREATE INDEX agent_sessions_due ON agent_sessions(last_used_at) WHERE cleaned_at IS NULL;
--> statement-breakpoint
-- Intentionally independent: the mock may lose native state without deleting the binding.
CREATE TABLE mock_agent_sessions (
  id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  binding_id uuid NOT NULL UNIQUE,
  turns integer NOT NULL CHECK (turns > 0),
  last_message_id uuid NOT NULL
);
