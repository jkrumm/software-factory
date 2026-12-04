-- The CI ledger keeps one row per attempt of a run: the key is (repo, run_id, run_attempt).
-- The key over (repo, run_id) is dropped, so a rerun is stored beside the attempt it reran instead of over it. The unique
-- key 1100 added becomes the primary key. Rows that exist already have one attempt each, so none can clash.
ALTER TABLE factory.ci_runs DROP CONSTRAINT ci_runs_pkey;
ALTER TABLE factory.ci_runs DROP CONSTRAINT ci_runs_by_attempt;
ALTER TABLE factory.ci_runs ADD PRIMARY KEY (repo, run_id, run_attempt);
