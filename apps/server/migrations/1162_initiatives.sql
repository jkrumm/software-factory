-- The initiative files (docs/roadmap/<slug>.md) as the sync last read them, one row each. Expand only: nothing reads it
-- yet. name to plans stay null until a file has parsed once.
CREATE TABLE factory.initiatives (
  id text PRIMARY KEY,
  project text NOT NULL,
  slug text NOT NULL,
  name text,
  outcome text,
  "window" jsonb,
  plans text[],
  blob text NOT NULL,
  commit text NOT NULL,
  parse_error text,
  synced_at timestamptz NOT NULL,
  UNIQUE (project, slug)
);
