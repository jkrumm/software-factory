-- What each job of a run was called and how long it ran, so the page of a project's CI draws a line per job (`read
-- ci-products`): `job_spans` holds the times alone, `slowest_job` one name. A list of {"name", "minutes"}, one per job
-- that ran; null until the run's jobs are read.
ALTER TABLE factory.ci_runs ADD COLUMN jobs jsonb;

-- the runs of the seven days the page draws are read once more, by the ledger's next passes
UPDATE factory.ci_runs SET jobs_read_at = NULL WHERE job_count > 0 AND finished_at > now() - interval '7 days';
