-- A planning commit amends and reseats the Issue its row filed as `plan:<commit>` (row ch-file-amend-delete). The list stays
-- as it is and the one open shape stands beside it (`vocab.test.ts`). A rollback across this migration is safe until a row
-- file of a filed, unstarted Issue was edited: a release without the shape cannot read that Issue's history, so a revert
-- after that keeps `isPlanActor` in the work store and takes out the sync's change alone.
ALTER TABLE factory.issue_events DROP CONSTRAINT issue_events_actor_check;
ALTER TABLE factory.issue_events
  ADD CONSTRAINT issue_events_actor_check
  CHECK (actor IN ('owner', 'orchestrator', 'lead', 'factory', 'steward', 'judge', 'plan-steward', 'team:queue-manager', 'team:basalt-maintainer', 'team:production-analyst') OR actor ~ '^plan:[0-9a-zA-Z]+$');
