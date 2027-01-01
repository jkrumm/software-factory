-- Issue 14354 (plan row ld-cause): what a red batch run was about. Expand only (rollback: drop the table).

-- One row per red full run of a batch repo. The loop `batch` runs the failed test files again on the same commit and on the
-- changes since the last green run, then writes the verdict; every reader of the red takes it from here.
CREATE TABLE factory.batch_verdicts (
  repo       text        NOT NULL,
  -- the repository on GitHub, owner/name: what the readers know
  slug       text        NOT NULL,
  sha        text        NOT NULL,
  branch     text        NOT NULL,
  -- the commit of the last green full run, and whether the oldest change below follows one
  base       text,
  base_green boolean     NOT NULL,
  -- the landed changes after the base up to sha, oldest first
  changes    jsonb       NOT NULL,
  -- the test files to run again, and 'static' for the static checks
  targets    jsonb       NOT NULL,
  red_jobs   jsonb       NOT NULL,
  -- red jobs that name no test and are not the static checks: nothing runs them again, so the run is never flaky
  unchecked  jsonb       NOT NULL,
  -- when a run was asked for, by the commit it tests: a repeated pass starts none twice
  asked      jsonb       NOT NULL DEFAULT '{}',
  opened_at  timestamptz NOT NULL,
  verdict    text,
  words      text        NOT NULL DEFAULT '',
  decided_at timestamptz,
  PRIMARY KEY (repo, sha)
);
CREATE INDEX batch_verdicts_by_slug ON factory.batch_verdicts (slug, sha);
