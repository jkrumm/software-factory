-- Four reads that scanned their table. (The runner holds the migration advisory lock around this file, in one
-- transaction, so no CONCURRENTLY.)

-- The capacity reads filter on `at` alone; every older index leads with `name`.
CREATE INDEX step_costs_at ON factory.step_costs (at);

-- `/health`'s queueMovedAt: the newest applied event of a few kinds. Ordered by time alone, so the first match ends the
-- scan; an index led by `kind` still reads every event of those kinds.
CREATE INDEX issue_events_applied_at ON factory.issue_events (at) WHERE result = 'applied';

CREATE INDEX capacity_readings_read_at ON factory.capacity_readings (read_at);

-- every admission pass deletes the closed intervals past their keeping
CREATE INDEX queue_intervals_to_at ON factory.queue_intervals (to_at);

-- Expand: the group of a monitor's last alert while it has no route, so the alert filed once it has one carries the
-- subject its recovery names.
ALTER TABLE factory.intake_door_unrouted ADD COLUMN last_group text;
