-- Issue 14299 (plan row ld-batch-run): all tests run on the default branch once for about ten changes. Expand only (rollback:
-- drop the column and the table).

-- The commit a run tested. A started run is filed by GitHub under the branch's tip (head_sha) and tests the commit its title
-- names. Null: stored by a server from before this column, read as head_sha.
ALTER TABLE factory.ci_runs ADD COLUMN tested_sha text;
UPDATE factory.ci_runs SET tested_sha = head_sha;

-- The batch runs the loop `batch` asked GitHub for: the key (batch:<repo>:<sha>) is claimed before the call, so a repeated
-- pass starts no second run of a commit.
CREATE TABLE factory.batch_runs (
  key        text        PRIMARY KEY,
  repo       text        NOT NULL,
  sha        text        NOT NULL,
  -- why now: 'changes' (enough of them), 'age' (the oldest one waited long enough) or 'repair' (one landed)
  reason     text        NOT NULL,
  asked_at   timestamptz NOT NULL,
  -- GitHub took the request; null while it is out, or after it failed (`problem`)
  started_at timestamptz,
  problem    text
);
CREATE INDEX batch_runs_by_repo ON factory.batch_runs (repo, asked_at);
