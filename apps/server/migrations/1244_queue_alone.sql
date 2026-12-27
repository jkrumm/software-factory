-- The stretches a queued Issue was held by one admission rule alone (lifting it would have admitted it), one row per kind as
-- `queue_intervals` keeps them. The throughput loop's queue-minutes read only these: `queue_intervals` keeps the first
-- refusing rule, and a wait for memory that the lead aim would have held anyway is no time lost to memory. A table of its
-- own, so the second rule that comes and goes (the lead pace, every two minutes) splits no interval. Kept 400 days.
-- Expand only.
CREATE TABLE factory.queue_alone (
  id       bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  issue_id text        NOT NULL REFERENCES factory.issues (id),
  project  text        NOT NULL,
  kind     text        NOT NULL,
  message  text        NOT NULL,
  from_at  timestamptz NOT NULL,
  to_at    timestamptz
);
CREATE UNIQUE INDEX queue_alone_open ON factory.queue_alone (issue_id) WHERE to_at IS NULL;
CREATE INDEX queue_alone_by_time ON factory.queue_alone (from_at);
