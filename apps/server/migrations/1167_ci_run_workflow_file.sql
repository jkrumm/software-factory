-- The workflow file a run ran (`ci.yml`), beside its display name: the merge price judges a project's CI by the file its
-- project.yaml names, and a run's name does not carry it. Expand only: nothing reads it but the merge price.

ALTER TABLE factory.ci_runs ADD COLUMN workflow_file text;
