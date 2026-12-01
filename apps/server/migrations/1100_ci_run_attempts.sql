-- The CI ledger keeps every attempt of a run. Expand only.

-- A rerun was stored over the run it reran, so a failed run that went green read green. A run is now kept once per attempt:
-- this key is the one `recordCiRuns` upserts on once the primary key (repo, run_id) is gone. Until then the primary key
-- refuses a second row for a run and the store overwrites that row, as before (`improve-store.ts`).
ALTER TABLE factory.ci_runs ADD CONSTRAINT ci_runs_by_attempt UNIQUE (repo, run_id, run_attempt);
