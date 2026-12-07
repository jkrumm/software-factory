-- The telemetry review files into a product's upkeep plan as `team:production-analyst` (row ag-tr-file-upkeep).
-- factory.issue_events keeps its actor list as a CHECK (the guarded log, `vocab.test.ts`), so the list is re-added with the
-- new word. A rollback across this
-- migration is safe until the loop has filed once: a release without the word cannot read the history of an Issue filed with it
-- (`z.enum(ACTORS)`), so a revert after that keeps the word in ACTORS and takes out the loop's change alone.
ALTER TABLE factory.issue_events DROP CONSTRAINT issue_events_actor_check;
ALTER TABLE factory.issue_events
  ADD CONSTRAINT issue_events_actor_check
  CHECK (actor IN ('owner', 'orchestrator', 'lead', 'factory', 'steward', 'judge', 'plan-steward', 'team:queue-manager', 'team:basalt-maintainer', 'team:production-analyst'));
