-- What the host loop last saw of each step host, so "nothing for 12 hours" survives a restart (health line `step-host`), and
-- how many connections waited on the capacity lock in a minute sample (health line `capacity-lock`).
CREATE TABLE factory.step_host_state (
  host       text        PRIMARY KEY,
  -- since when the host has given no slot; NULL: it gives one now
  idle_since timestamptz,
  -- the words of its last answer on why
  reasons    jsonb       NOT NULL DEFAULT '[]',
  answered   boolean     NOT NULL,
  at         timestamptz NOT NULL
);
ALTER TABLE factory.host_samples ADD COLUMN capacity_lock_waiters integer;
