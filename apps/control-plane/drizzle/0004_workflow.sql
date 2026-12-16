ALTER TABLE tasks ADD COLUMN workflow jsonb NOT NULL DEFAULT '{}'::jsonb;
