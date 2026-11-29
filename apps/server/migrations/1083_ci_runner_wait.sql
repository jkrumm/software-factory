-- How long a run's jobs waited for a runner, and what they cost: read once per run from the jobs API by the CI ledger.
-- Expand only; every column is null until the run's jobs are read, and stay null where the read was refused.
-- `jobs_read_at` is the mark that the read happened (a run with it set is never read again).
ALTER TABLE factory.ci_runs
  ADD COLUMN jobs_read_at         timestamptz,
  -- jobs that ran (a skipped job, or one cancelled before a runner took it, is not counted)
  ADD COLUMN job_count            integer,
  -- the minutes of those jobs, started to completed, in sum
  ADD COLUMN job_minutes          double precision,
  ADD COLUMN first_job_started_at timestamptz,
  -- the longest wait of one job from created to started
  ADD COLUMN runner_wait_seconds  double precision,
  -- a job ran on a self-hosted runner: the run is outside GitHub's hosted limit
  ADD COLUMN self_hosted          boolean,
  -- the only job that ran is the stand-in `proven` (master's run resting on the head's green run)
  ADD COLUMN stood_in             boolean;
