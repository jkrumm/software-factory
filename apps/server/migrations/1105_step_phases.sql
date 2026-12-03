-- Where the time of a run off the mini went (issue 4652): `StepPhases` in the contract. NULL: the mini, or a CLI that sent none.
ALTER TABLE factory.step_costs ADD COLUMN phases jsonb;
