-- Whether a successful run of a release or deploy workflow released anything: false for a dry run that published no GitHub
-- release and for a deploy whose deploy steps were all skipped. Null: not judged, and counted as a release.
ALTER TABLE factory.ci_runs ADD COLUMN released boolean;

-- the deploy runs of the two weeks the landing page compares are read once more: a run's jobs say whether it deployed
UPDATE factory.ci_runs SET jobs_read_at = NULL
  WHERE workflow_file ~ '(^|-)deploy(-|\.)' AND conclusion = 'success' AND finished_at > now() - interval '14 days';
