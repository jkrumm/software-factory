-- The members of the teams have an actor each: `team:queue-manager` and `team:basalt-maintainer` (row tm-actors). Their acts
-- are neither the owner's nor the orchestrator's, so the owner-act counts do not read them. factory.issue_events keeps its actor
-- list as a CHECK (the guarded log, `vocab.test.ts`), so the list is re-added with the new words. A rollback across this
-- migration is safe: an older release writes none of them.
ALTER TABLE factory.issue_events DROP CONSTRAINT issue_events_actor_check;
ALTER TABLE factory.issue_events
  ADD CONSTRAINT issue_events_actor_check
  CHECK (actor IN ('owner', 'orchestrator', 'lead', 'factory', 'steward', 'judge', 'plan-steward', 'team:queue-manager', 'team:basalt-maintainer'));
