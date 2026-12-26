-- A job span now says when its job ran on a hosted macOS runner (a third element, 'macos'): macOS jobs have a limit of
-- their own. The runs of the longest throughput window are read once more, by the ledger's next passes; a run keeps its
-- spans until then.
-- Only a run's newest attempt is read again (`ciRunsWithoutJobs`), so only that row is unmarked.
UPDATE factory.ci_runs r SET jobs_read_at = NULL
  WHERE job_count > 0 AND finished_at > now() - interval '14 days' AND NOT coalesce(self_hosted, false)
    AND NOT EXISTS (SELECT 1 FROM factory.ci_runs later
      WHERE later.repo = r.repo AND later.run_id = r.run_id AND later.run_attempt > r.run_attempt);
