-- Whether a successful run of a release or deploy workflow released anything: false for a dry run that published no GitHub
-- release and for a deploy whose deploy steps were all skipped. Null: not judged, and counted as a release.
ALTER TABLE factory.ci_runs ADD COLUMN released boolean;
