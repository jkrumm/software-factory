-- A lead may close an Errand its own Issue raised or joined, as not needed and with a note (ren-lead-routes-open). It is
-- recorded as the lead's: `closed_by` gains `lead`, so no owner count includes it. Expand only: no row changes.
-- (The runner holds the migration advisory lock around this file.)

ALTER TABLE factory.errands DROP CONSTRAINT errands_closed_by_check;
ALTER TABLE factory.errands
  ADD CONSTRAINT errands_closed_by_check
  CHECK (closed_by IN ('owner', 'orchestrator', 'lead', 'check', 'judge', 'loop', 'request'));
