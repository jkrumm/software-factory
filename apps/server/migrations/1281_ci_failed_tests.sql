-- Which tests a red CI run failed on, read by the ci-ledger loop from the logs of its failed jobs: `ci_runs` says that a run
-- was red, never on what, so nobody sees one test red on six branches. One row per test and job of an attempt; the prune of
-- a run takes its rows along.
CREATE TABLE factory.ci_failed_tests (
  repo        text NOT NULL,
  run_id      bigint NOT NULL,
  run_attempt integer NOT NULL,
  job         text NOT NULL,
  file        text NOT NULL,
  name        text NOT NULL,
  PRIMARY KEY (repo, run_id, run_attempt, job, file, name),
  FOREIGN KEY (repo, run_id, run_attempt) REFERENCES factory.ci_runs (repo, run_id, run_attempt) ON DELETE CASCADE
);

ALTER TABLE factory.ci_runs
  -- the mark that the logs were read: a run with it set is never read again
  ADD COLUMN tests_read_at timestamptz,
  -- why a log gave no answer (GitHub no longer has it, it names no test); null when every failed job was read and one named a test
  ADD COLUMN tests_unread  text;

-- nothing older than a week is fetched
UPDATE factory.ci_runs SET tests_read_at = now() WHERE finished_at < now() - interval '7 days';
