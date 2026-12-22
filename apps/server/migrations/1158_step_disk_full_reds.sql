-- A red off the mini on a full disk was the host's fault (a placement fault since), never the step's disagreement: the
-- ones already stored bench nothing and count for no mini-only hold. `disagreement` stays, so each is still readable.
UPDATE factory.step_costs SET disagreed = false, placement_fault = true
WHERE disagreed AND disagreement::text ~* '\mENOSPC\M|no space left on device|\mEDQUOT\M';
