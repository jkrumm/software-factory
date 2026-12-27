-- The index on a test's results starts with the commit: the rows of one run then land on neighbouring pages. The old one
-- started with repo, suite and name, so each run touched pages all over it, and Postgres logs a page whole on its first
-- change after a checkpoint: a fifth of the write-ahead log. The one query that reads it (`read/throughput.ts`, `per_run`)
-- compares all four columns by equality, so their order is free.
-- On the live database the index was built with CREATE INDEX CONCURRENTLY before this file merged, so the first statement
-- does nothing there: built here, it would run in the deploy's dry check and again at the start.
CREATE INDEX IF NOT EXISTS test_results_commit
  ON factory.test_results (vcs_ref_head_revision, repo, test_suite_name, test_case_name);
DROP INDEX factory.test_results_case;
