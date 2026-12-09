-- Hermes acts with the owner's rights as `owner:hermes`, told apart from the owner and the orchestrator in the record (row hw-ses-hermes-actor).
-- factory.issue_events keeps its actor list as a CHECK (the guarded log, `vocab.test.ts`), so the list is re-added with the
-- new word. A rollback across this migration is safe until Hermes has acted once: a release without the word cannot read the
-- history of an Issue with such an event (`z.enum(ACTORS)`), so a revert after that keeps the word in ACTORS and takes out
-- Hermes's routes alone.
ALTER TABLE factory.issue_events DROP CONSTRAINT issue_events_actor_check;
ALTER TABLE factory.issue_events
  ADD CONSTRAINT issue_events_actor_check
  CHECK (actor IN ('owner', 'orchestrator', 'owner:hermes', 'lead', 'factory', 'steward', 'judge', 'plan-steward', 'team:queue-manager', 'team:basalt-maintainer', 'team:production-analyst') OR actor ~ '^plan:[0-9a-zA-Z]+$');
