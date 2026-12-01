-- A run on the mini that followed a command which could not start on the step host (a path or script that is not there):
-- a fault of the placement, not a step that disagrees, so `disagreed` stays unset and nothing is benched.
ALTER TABLE factory.step_costs ADD COLUMN placement_fault boolean;
