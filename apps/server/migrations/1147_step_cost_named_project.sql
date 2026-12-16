-- A `make -C <other repo>` step run from one project's checkout was counted under that project (`dotfiles make check`
-- as basalt-server's peak): move those rows, and their test results, to the project the step's name names. `cwd` is kept.
WITH moved AS (
  UPDATE factory.step_costs c SET repo = named.repo
  FROM factory.planning_projects named, factory.planning_projects held
  WHERE regexp_replace(rtrim(named.repo, '/'), '^.*/', '') = substring(c.name from '^(\S+) (?:make \S+|static)(?: quick)?$')
    AND held.repo = c.repo AND named.repo <> c.repo
  RETURNING c.id, c.repo
)
UPDATE factory.test_results t SET repo = moved.repo FROM moved WHERE t.step_cost_id = moved.id;
