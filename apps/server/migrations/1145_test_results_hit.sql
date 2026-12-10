-- Issue 6400: the throughput read finds the flaky (test, commit) pairs from the failed and retried results alone. They
-- are a few thousand of millions of rows, and without this index each of its two queries scanned the whole table.
CREATE INDEX test_results_hit ON factory.test_results (at)
  WHERE test_case_result_status IN ('fail', 'flaky') OR attempts > 1;
