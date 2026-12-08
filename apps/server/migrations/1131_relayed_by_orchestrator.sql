-- What the orchestrator records on the owner's word is his act, marked as relayed (Issue 5812): a verdict he alone could
-- give, a read mark and an Approve. Expand only: null for every act that was not relayed.
ALTER TABLE factory.verdicts ADD COLUMN relayed_by text;
ALTER TABLE factory.artifact_seen ADD COLUMN relayed_by text;
ALTER TABLE factory.errands ADD COLUMN approval_relayed_by text;
