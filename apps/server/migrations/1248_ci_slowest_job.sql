-- Which job of a run took longest, for `read ci`: the ledger read the jobs' minutes but not their names. Expand only; both
-- are null until the run's jobs are read.
ALTER TABLE factory.ci_runs
  ADD COLUMN slowest_job         text,
  ADD COLUMN slowest_job_minutes double precision;

-- the runs of the last days are read once more by the ledger's next passes, so the first windows asked for name their jobs
UPDATE factory.ci_runs SET jobs_read_at = NULL WHERE job_count > 0 AND finished_at > now() - interval '4 days';
