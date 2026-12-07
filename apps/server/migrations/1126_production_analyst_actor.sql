-- The telemetry review files into a product's upkeep plan as `team:production-analyst` (row ag-tr-file-upkeep).
-- factory.issue_events keeps its actor list as a CHECK (the guarded log, `vocab.test.ts`), so the list is re-added with the
-- new word. A rollback across this migration is safe: an older release writes none of them.
ALTER TABLE factory.issue_events DROP CONSTRAINT issue_events_actor_check;
ALTER TABLE factory.issue_events
  ADD CONSTRAINT issue_events_actor_check
  CHECK (actor IN ('owner', 'orchestrator', 'lead', 'factory', 'steward', 'judge', 'plan-steward', 'team:queue-manager', 'team:basalt-maintainer', 'team:production-analyst'));
