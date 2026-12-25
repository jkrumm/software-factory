-- Issue 10786: the throughput read counted the rows of test_results, millions a week, and ran into its statement timeout.
-- Each run now carries the number of results stored with it. A result has the `at` and `repo` of its run, so the sum over
-- the runs of a window is the count of its results.
ALTER TABLE factory.step_costs ADD COLUMN test_results integer NOT NULL DEFAULT 0;
UPDATE factory.step_costs s SET test_results = r.n
FROM (SELECT step_cost_id, count(*) AS n FROM factory.test_results GROUP BY step_cost_id) r
WHERE s.id = r.step_cost_id;

-- No query and no foreign key uses this key; its index took 350 MB. The id column stays.
ALTER TABLE factory.test_results DROP CONSTRAINT test_results_pkey;
