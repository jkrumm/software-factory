-- Who set a scope's queue state, and why. Null: set before this was recorded, or the row exists for a priority alone;
-- a null reason beside a setter is a switch set with none given.

ALTER TABLE factory.capacity_queue_states
  ADD COLUMN set_by text CHECK (set_by IN ('owner', 'orchestrator')),
  ADD COLUMN reason text CHECK (char_length(reason) <= 500);
