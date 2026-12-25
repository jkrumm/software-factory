-- Plan row dk-rule-ask: what the owner answered "from now on" holds. A word of kind `answer` is scoped to a project and a
-- Decision class; one of kind `hands` ("do it yourself") to one need and one matter. Expand only. A Decision settled under a
-- word has `settled_by = 'permission'`, which a release before this one cannot read: its Decision reads fail on such a row.

CREATE TABLE factory.permissions (
  id text PRIMARY KEY,
  kind text NOT NULL,
  project text NOT NULL,
  -- kind answer: the Decision's class
  class text,
  -- kind hands: what the Errand needed, and the one thing, `--about` words or match key it was about
  need text,
  matter text,
  question text NOT NULL,
  words text NOT NULL,
  -- the Decision or Errand he answered
  source_id text NOT NULL UNIQUE,
  given_at timestamptz NOT NULL,
  -- who gave it
  filer text NOT NULL,
  withdrawn_at timestamptz,
  withdrawn_filer text
);

CREATE INDEX permissions_standing ON factory.permissions (project, kind) WHERE withdrawn_at IS NULL;
