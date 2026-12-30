-- Issue 12406: factory.test_results held a row for every passed test, 99.4 % of its rows and most of the shared database, and
-- nothing reads a pass as a row. A run's passes are now one list of case ids (`test_passes`). Every other result (fail, flaky,
-- skip, and any executed more than once) stays a full row, in `test_notable`. `test_results` gets no new row: its rows leave
-- by the 14 day prune, which then truncates it (`adapters/postgres/test-results.ts`). Nothing is copied. The number of a
-- run's results is `step_costs.test_results` (migration 1175).

-- The identity of a test as one short key: suite and name together can be longer than an index entry may be.
CREATE FUNCTION factory.test_case_key(repo text, file text, suite text, name text) RETURNS uuid
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN md5(coalesce(repo, '') || chr(31) || coalesce(file, '') || chr(31) || suite || chr(31) || name)::uuid;

-- `last_seen` is the day (UTC) of the newest run that passed the case: written at most once a day, so the prune finds the
-- cases no list names without opening a list.
CREATE TABLE factory.test_cases (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key             uuid NOT NULL UNIQUE,
  repo            text,
  test_case_file  text,
  test_suite_name text NOT NULL,
  test_case_name  text NOT NULL,
  last_seen       date NOT NULL
);

-- One row per run with a test that passed at its first try: the ids of those cases, each once.
CREATE TABLE factory.test_passes (
  step_cost_id          bigint PRIMARY KEY REFERENCES factory.step_costs (id) ON DELETE CASCADE,
  at                    timestamptz NOT NULL,
  vcs_ref_head_revision text,
  dirty                 boolean,
  passed                integer[] NOT NULL
);
CREATE INDEX test_passes_at ON factory.test_passes (at);
CREATE INDEX test_passes_commit ON factory.test_passes (vcs_ref_head_revision);

CREATE TABLE factory.test_notable (
  id                      bigint GENERATED ALWAYS AS IDENTITY,
  step_cost_id            bigint      NOT NULL REFERENCES factory.step_costs (id) ON DELETE CASCADE,
  at                      timestamptz NOT NULL,
  repo                    text,
  vcs_ref_head_revision   text,
  dirty                   boolean,
  test_suite_name         text        NOT NULL,
  test_case_name          text        NOT NULL,
  test_case_result_status text        NOT NULL,
  duration_ms             integer     NOT NULL,
  test_case_file          text,
  attempts                integer     NOT NULL DEFAULT 1
);
CREATE INDEX test_notable_at ON factory.test_notable (at);
CREATE INDEX test_notable_step_cost ON factory.test_notable (step_cost_id);
CREATE INDEX test_notable_commit
  ON factory.test_notable (vcs_ref_head_revision, repo, test_suite_name, test_case_name);
CREATE INDEX test_notable_hit ON factory.test_notable (at)
  WHERE test_case_result_status IN ('fail', 'flaky') OR attempts > 1;

-- The results stored as rows, old and new. A run has its rows in one of the two tables, so `id` orders them within a run.
-- A pass at the first try is here only when it was stored before this migration.
CREATE VIEW factory.test_result_rows AS
  SELECT id, step_cost_id, at, repo, vcs_ref_head_revision, dirty, test_suite_name, test_case_name,
    test_case_result_status, duration_ms, test_case_file, attempts
  FROM factory.test_results
  UNION ALL
  SELECT id, step_cost_id, at, repo, vcs_ref_head_revision, dirty, test_suite_name, test_case_name,
    test_case_result_status, duration_ms, test_case_file, attempts
  FROM factory.test_notable;
