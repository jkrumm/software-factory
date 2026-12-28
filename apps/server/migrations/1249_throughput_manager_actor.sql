-- The Throughput Manager is a member of the team and acts as `team:throughput-manager` (row thr-member). The list is re-added
-- with the new word; the two open shapes stay. A rollback across this migration is safe until the member has acted on an Issue
-- once: a release without the word cannot read that Issue's history, so a revert after that keeps the word in ACTORS and takes
-- out the rest.
ALTER TABLE factory.issue_events DROP CONSTRAINT issue_events_actor_check;
ALTER TABLE factory.issue_events
  ADD CONSTRAINT issue_events_actor_check
  CHECK (actor IN ('owner', 'orchestrator', 'owner:hermes', 'lead', 'factory', 'steward', 'judge', 'plan-steward', 'team:queue-manager', 'team:basalt-maintainer', 'team:production-analyst', 'team:throughput-manager') OR actor ~ '^plan:[0-9a-zA-Z]+$' OR actor ~ '^thread:[0-9]+$');
