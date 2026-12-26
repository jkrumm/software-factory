import type { SQL } from 'bun'

/**
 * Each Issue's plan (`<project>/<plan>`, null: none) as a subquery `issue_plan (issue_id, state, plan)`: the one set on
 * the Issue, else on the row it was filed from, else that row's plan in its folder.
 */
export const issuePlanRows = (tx: SQL) => tx`(
  SELECT i.id AS issue_id, i.state, coalesce(i.plan, f.plan, r.project || '/' || r.plan) AS plan
  FROM factory.issues i
  LEFT JOIN factory.planning_filed_rows f ON f.issue_id = i.id
  LEFT JOIN factory.plan_rows r ON r.project = f.project AND r.key = f.row_key AND r.plan <> ''
) AS issue_plan`
