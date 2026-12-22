-- A red off the mini on a full disk was the host's fault (a placement fault since), never the step's disagreement: the
-- ones already stored bench nothing and count for no mini-only hold. `disagreement` stays, so each is still readable.
-- As the CLI reads it: the output's lines without their colour codes, never a test's name (`tests[].name`, a runner's
-- result line). Only what the row kept can be judged (`firstError` and `tail`), not the whole output of that run.
UPDATE factory.step_costs SET disagreed = false, placement_fault = true
WHERE disagreed AND regexp_replace(
    concat_ws(E'\n', disagreement->>'firstError', disagreement->>'tail'), E'\x1b\\[[0-9;]*[A-Za-z]', '', 'g'
  ) ~ '(?in)^(?!\s*\((pass|fail|skip|todo)\)|\s*[✓✗✘✖×↓»]).*(ENOSPC|no space left on device|EDQUOT)';
