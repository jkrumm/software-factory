-- Where the time of a closed change went (plan row `ov-ship-lost`): one row per Issue with the seconds of each span kind, made
-- exclusive, and the seconds lost per cause. The host loop writes it; the throughput loop reads seven days of it. Expand only.

CREATE TABLE factory.way_time (
  issue_id  text        PRIMARY KEY,
  project   text        NOT NULL,
  closed_at timestamptz NOT NULL,
  seconds   jsonb       NOT NULL,
  lost      jsonb       NOT NULL
);
CREATE INDEX way_time_closed_at ON factory.way_time (closed_at);
