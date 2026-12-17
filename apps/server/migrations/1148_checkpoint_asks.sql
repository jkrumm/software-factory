-- The asks put to the owner on his phone (Iris): one row per ask, its key the page's key plus the digest of the form it was
-- written for, so an amended Decision is another ask. Facts are stored: his answer is stored when Iris reports it, then
-- recorded in the factory (applied_at), then reported back (reported_at); a restart resumes whichever step is missing.
CREATE TABLE factory.checkpoint_asks (
  key text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('decision', 'review', 'gate')),
  checkpoint text NOT NULL,
  form text NOT NULL,
  issue_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('open', 'answered', 'withdrawn', 'lapsed', 'refused')),
  iris_id text,
  -- what each option id stands for in the factory's words
  readings jsonb NOT NULL,
  placed_at timestamptz NOT NULL,
  closed_at timestamptz,
  answer jsonb,
  applied_at timestamptz,
  applied text,
  reported_at timestamptz
);

CREATE INDEX checkpoint_asks_by_checkpoint ON factory.checkpoint_asks (checkpoint, placed_at);
CREATE INDEX checkpoint_asks_unsettled ON factory.checkpoint_asks (placed_at)
  WHERE state = 'open' OR (state = 'answered' AND (applied_at IS NULL OR reported_at IS NULL));
