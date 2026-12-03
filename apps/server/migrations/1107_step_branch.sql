-- The branch a step ran on (issue 4643): a maintenance branch's gate (a frozen `v1` with its own Makefile and stack) is not
-- the default branch's, and a step recorded only its commit. NULL: a CLI that sent none, or a detached HEAD.
ALTER TABLE factory.step_costs ADD COLUMN branch text;
