-- An alert waits out its route's grace before it files, and a repeat on an open Issue writes a note at most once an hour.
-- Every route has a grace, ten minutes unless set; 0 files at once. The project's own heal rule overrides it.
-- (The runner holds the migration advisory lock around this file.)

ALTER TABLE factory.intake_door_routes
  ADD COLUMN grace_ms integer NOT NULL DEFAULT 600000 CHECK (grace_ms BETWEEN 0 AND 86400000);

-- When the last repeat note of a subject was written; the count of repeats is `repeats`.
ALTER TABLE factory.intake_subjects ADD COLUMN noted_at timestamptz;
