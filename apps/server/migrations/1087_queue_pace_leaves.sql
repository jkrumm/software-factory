-- The queue state `pace` leaves (one lead at a time in a project is `leads: 1`): a stored one runs, and the table takes
-- `run` and `drain` only.

UPDATE factory.capacity_queue_states SET state = 'run' WHERE state = 'pace';

ALTER TABLE factory.capacity_queue_states
  DROP CONSTRAINT capacity_queue_states_state_check,
  ADD CONSTRAINT capacity_queue_states_state_check CHECK (state IN ('run', 'drain'));
