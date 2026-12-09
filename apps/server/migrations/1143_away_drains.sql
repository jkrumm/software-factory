-- Away drains (row pg-away-drains): a drain or a lift the away record caused is one line of factory.away_log, and the line names
-- the projects. `projects` is empty for a set and an end. Expand only: no existing row changes.
ALTER TABLE factory.away_log ADD COLUMN projects jsonb NOT NULL DEFAULT '[]'::jsonb;
