-- Plan row ov-next-place: what is built next, stored once, before every rank. An entry is one Issue the owner or an agent put
-- first; it ends when the Issue starts, closes or is held by a pause, or is undone. Each entry is also one change to the
-- machine of kind order (factory.machine_changes): it has no figure, and ends with ended_at. Expand only.

CREATE TABLE factory.queue_next (
  issue_id text PRIMARY KEY,
  at timestamptz NOT NULL,
  -- who put it there: owner, orchestrator, agent or a member
  by text NOT NULL,
  why text NOT NULL,
  -- true when the factory put it there itself
  auto boolean NOT NULL DEFAULT false,
  ended_at timestamptz,
  -- started, undone, closed or held; null while open
  ended_how text
);

ALTER TABLE factory.machine_changes
  ADD COLUMN kind text NOT NULL DEFAULT 'tuning',
  ADD COLUMN ended_at timestamptz;
