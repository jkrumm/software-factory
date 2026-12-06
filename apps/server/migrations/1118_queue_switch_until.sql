-- When a drain ends: the date its setter gave. Null: no end, only a `run` ends it. A drain whose `until` has passed
-- holds nothing (the read says so; no row is written). Expand only: no existing row changes.

ALTER TABLE factory.capacity_queue_states
  ADD COLUMN until timestamptz;
