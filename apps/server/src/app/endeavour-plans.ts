import type { EndeavourPlan } from '../read/endeavours.ts'
import type { ProjectState } from './planning-views.ts'

/**
 * The plans the endeavours view reads: each project's rows as the planning use case derived their state, with the row's
 * title (a row that only adopts an Issue has none: its key stands in) and the time that releases it, where a time does.
 */
export function endeavourPlans(states: readonly ProjectState[]): EndeavourPlan[] {
  return states.flatMap(({ project, plan }) => {
    if (!plan) return []
    const titles = new Map((project.plan?.rows ?? []).map((row) => [row.key, row.title ?? row.key]))
    return [
      {
        project: plan.project,
        rows: plan.rows.map((row) => ({
          key: row.key,
          title: titles.get(row.key) ?? row.key,
          state: row.state,
          issue: row.issue,
          reason: row.reason,
          releaseAt: row.releaseAt ?? null,
        })),
      },
    ]
  })
}
