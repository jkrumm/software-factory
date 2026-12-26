-- An Errand the agent of a chat closed or turned back stores `closed_by = thread:<number>` (row tk-thread-asks). The
-- column has no check (1099), so nothing widens and no row changes: the comment carries the form. A release before this
-- row reads `closed_by` as a closed list: it cannot read an Errand such a close wrote, nor a CLI before it the reply. A
-- revert after the first one keeps the form in the errand store and the contract and takes out the routes' rows alone.
COMMENT ON COLUMN factory.errands.closed_by IS 'who closed it: owner, orchestrator, owner:hermes, lead, check, judge, loop, request, team:<name> or thread:<number>';
