-- What the worktree sweep saw of a tree only unlanded commits keep: unchanged, it is skipped (app/leads-sweep.ts).
ALTER TABLE factory.lead_finalizations ADD COLUMN worktree_look text;

-- The host-local day of the last finished drift read (app/loops/basalt-drift.ts): a restart does not read it again.
CREATE TABLE factory.basalt_drift_day (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  day text    NOT NULL
);
