-- The agent of a chat files and steers work under its own actor, `thread:<number>` (row tk-thread-rights). The list stays as
-- it is and a second open shape stands beside `plan:<commit>` (`vocab.test.ts`). A rollback across this migration is safe
-- until the agent of a chat has acted on an Issue once: a release without the shape cannot read that Issue's history, so a
-- revert after that keeps `isThreadActor` in the work store and takes out the routes' rows alone.
ALTER TABLE factory.issue_events DROP CONSTRAINT issue_events_actor_check;
ALTER TABLE factory.issue_events
  ADD CONSTRAINT issue_events_actor_check
  CHECK (actor IN ('owner', 'orchestrator', 'owner:hermes', 'lead', 'factory', 'steward', 'judge', 'plan-steward', 'team:queue-manager', 'team:basalt-maintainer', 'team:production-analyst') OR actor ~ '^plan:[0-9a-zA-Z]+$' OR actor ~ '^thread:[0-9]+$');
