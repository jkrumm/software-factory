-- Retry attempts of a test (JUnit's flakyFailure, flakyError, rerunFailure, rerunError): `flaky` is a result that passed
-- after a failed attempt of the same run, `attempts` how often the run executed it, `test_case_file` the part of the test's
-- identity (file, suite, name) the suite does not carry. Rows written before keep NULL file and one attempt.
ALTER TABLE factory.test_results ADD COLUMN test_case_file text;
ALTER TABLE factory.test_results ADD COLUMN attempts integer NOT NULL DEFAULT 1;
ALTER TABLE factory.test_results DROP CONSTRAINT test_results_test_case_result_status_check;
ALTER TABLE factory.test_results ADD CONSTRAINT test_results_test_case_result_status_check
  CHECK (test_case_result_status IN ('pass', 'fail', 'skip', 'flaky'));
