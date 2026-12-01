-- The plan steward (loop `plan-steward`, plan row ren-plan-steward-replan) has a principal of its own: the note it leaves on an Issue
-- whose edge it removed or whose priority it raised carries the actor `plan-steward`. factory.issue_events keeps its actor list as a
-- CHECK (the guarded log, `vocab.test.ts`), so the list is re-added with the new word. A rollback across this migration is safe: an
-- older release writes none of its own.
ALTER TABLE factory.issue_events DROP CONSTRAINT issue_events_actor_check;
ALTER TABLE factory.issue_events
  ADD CONSTRAINT issue_events_actor_check
  CHECK (actor IN ('owner', 'orchestrator', 'lead', 'factory', 'steward', 'judge', 'plan-steward'));
