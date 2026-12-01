-- The contract step of Issue 4020 (docs/decisions.md NL62): the learned lead cost left with release 0469303, so nothing
-- reads or writes its relearn points. A rollback to a release before that one is no longer possible.
DROP TABLE factory.lead_relearn;
