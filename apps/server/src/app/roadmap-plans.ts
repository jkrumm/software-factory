import type { RoadmapPlan } from '../read/roadmap.ts'
import type { ProjectState } from './planning-views.ts'

/**
 * The plans the roadmap reads: each project's rows as the planning use case derived their state, with how each done
 * row's Issue closed and the project each row files in. The one seam the plan-storage change re-points.
 */
export function roadmapPlans(states: readonly ProjectState[]): RoadmapPlan[] {
  return states.flatMap(({ plan }) =>
    plan
      ? [
          {
            project: plan.project,
            pruned: plan.pruned,
            rows: plan.rows.map((row) => ({
              key: row.key,
              state: row.state,
              issue: row.issue,
              reason: row.reason,
              outcome: row.outcome,
              target: row.target,
            })),
          },
        ]
      : [],
  )
}
