-- A red off the mini on a full disk was the host's fault (a placement fault since), never the step's disagreement: the
-- ones already stored bench nothing and count for no mini-only hold. `disagreement` stays, so each is still readable.
-- As the CLI reads it: the output's own lines, never a test's name (`tests[].name`, a runner's result line).
UPDATE factory.step_costs SET disagreed = false, placement_fault = true
WHERE disagreed AND concat_ws(E'\n', disagreement->>'firstError', disagreement->>'tail')
  ~ '(?in)^(?!\s*\((pass|fail|skip|todo)\)|\s*[✓✗↓»]).*(ENOSPC|no space left on device|EDQUOT)';
