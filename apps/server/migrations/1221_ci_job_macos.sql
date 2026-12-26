-- A job span now says when its job ran on a hosted macOS runner (a third element, 'macos'): macOS jobs have a limit of
-- their own. The runs of the longest throughput window are read once more, by the ledger's next passes; a run keeps its
-- spans until then.
UPDATE factory.ci_runs SET jobs_read_at = NULL
  WHERE job_count > 0 AND finished_at > now() - interval '14 days' AND NOT coalesce(self_hosted, false);
