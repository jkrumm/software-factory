-- How many queued Issues each admission rule holds, sampled: the admission pass (app/capacity-admit.ts `recordSample`)
-- writes one set when the newest is five minutes old. `first_count` counts the Issues whose first reason is the kind
-- (the one `queue_intervals` keeps), `any_count` every Issue the kind holds. Besides the rows per kind and project there
-- are rows with an empty `project`: `total` (every Issue a capacity rule holds, 0 included) and `quiet` (a quiet window
-- is set). Kept 30 days.
CREATE TABLE factory.wait_samples (
  at          timestamptz NOT NULL,
  kind        text        NOT NULL,
  project     text        NOT NULL,
  first_count integer     NOT NULL,
  any_count   integer     NOT NULL,
  PRIMARY KEY (at, kind, project)
);
