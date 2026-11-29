-- When each job of a run ran, so the hosted jobs running at once are counted from the jobs themselves. Counting a run's
-- jobs from its first start to its end counted the jobs still waiting for a runner as running: it read a peak of 165
-- hosted jobs where the account's limit is a few dozen.
-- `job_spans` is a list of [started, completed] pairs (ISO times), one per job that ran.
ALTER TABLE factory.ci_runs ADD COLUMN job_spans jsonb;

-- the runs read before this column existed are read once more, by the ledger's next passes
UPDATE factory.ci_runs SET jobs_read_at = NULL WHERE job_count > 0;
