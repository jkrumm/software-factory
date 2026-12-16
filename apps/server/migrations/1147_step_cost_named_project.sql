-- A `make -C <other repo>` step run from one project's checkout was counted under that project (`dotfiles make check`
-- as basalt-server's peak): move those rows, their test results and slot waits to the project the step's name names,
-- by the rule of `namedProjectOf` (a directory name two projects share, or one of the caller's own, stays). The caller's commit, branch and dirty leave
-- the moved rows; `cwd` is kept.
WITH named AS (
  SELECT regexp_replace(repo, '^.*/', '') AS word, min(repo) AS repo
  FROM factory.planning_projects GROUP BY 1 HAVING count(*) = 1
), moved AS (
  UPDATE factory.step_costs c SET repo = named.repo, vcs_ref_head_revision = NULL, dirty = NULL, branch = NULL
  FROM named, factory.planning_projects held
  WHERE held.repo = c.repo
    AND named.word = substring(c.name from '^(\S+) (?:make \S+|static)(?: quick)?$')
    AND named.word <> regexp_replace(held.repo, '^.*/', '')
    AND NOT coalesce(named.word = ANY (string_to_array(substr(c.cwd, length(held.repo) + 1), '/')), false)
  RETURNING c.id, c.repo
)
UPDATE factory.test_results t SET repo = moved.repo, vcs_ref_head_revision = NULL, dirty = NULL FROM moved WHERE t.step_cost_id = moved.id;

WITH named AS (
  SELECT regexp_replace(repo, '^.*/', '') AS word, min(repo) AS repo
  FROM factory.planning_projects GROUP BY 1 HAVING count(*) = 1
)
UPDATE factory.slot_waits w SET repo = named.repo
FROM named, factory.planning_projects held
WHERE held.repo = w.repo
  AND named.word = substring(w.name from '^(\S+) (?:make \S+|static)(?: quick)?$')
  AND named.word <> regexp_replace(held.repo, '^.*/', '')
  AND NOT coalesce(named.word = ANY (string_to_array(substr(w.cwd, length(held.repo) + 1), '/')), false);
