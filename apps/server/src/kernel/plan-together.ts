import type { IssueId } from './ids.ts'

/**
 * A plan with `release: together` in its plan.md is tested in full once and released once, after its last row has landed.
 * Here is what it still has to land in one repo. The batch, the release, the plan's own edges, the Watch and the overdue
 * figures all read this one answer. A plan that is paused, closed or later is not among them, so each of those rules
 * falls back to the repo's own.
 */
export interface PlanInRepo {
  /** `project/folder` */
  plan: string
  /** the project its rows build */
  repo: string
  /** the repo batches its full runs or releases on a timer; without either there is nothing to wait for together */
  covered: boolean
  /** its rows here, without those that measure a build */
  rows: number
  /** the rows still to land */
  left: number
  /** every Issue of these rows */
  issues: ReadonlySet<IssueId>
  /** the open Issues of these whose change has landed, with when it was shipped */
  landed: ReadonlyMap<IssueId, Date>
  /** how many of `landed` no full run has judged yet */
  untested: number
  /** those of `landed` that wait for nothing together: an urgent change, or one shipped while the plan was paused */
  ahead: ReadonlySet<IssueId>
}

/** The longest a change waits untested, or a release unsent, for the rest of its plan. */
export const TOGETHER_HOLD_MS = 24 * 3_600_000

export const heldTooLong = (since: Date, now: Date): boolean => now.getTime() - since.getTime() >= TOGETHER_HOLD_MS

/**
 * When the change of `after` landed, where that opens the next step: both Issues are rows of one such plan, whose close
 * comes only after its one full run, so the next row does not wait for it. Null: the edge waits for the close.
 */
export function landedFor(plans: readonly PlanInRepo[], edge: { issue: IssueId; after: IssueId }): Date | null {
  const from = plans.find((plan) => plan.covered && plan.landed.has(edge.after))
  if (!from) return null
  const same = plans.some((plan) => plan.plan === from.plan && plan.issues.has(edge.issue))
  return same ? (from.landed.get(edge.after) ?? null) : null
}

/** What a plan waits for, in one line; null where it waits for nothing together, or nothing is left to wait for. */
export function togetherLine(plan: Pick<PlanInRepo, 'rows' | 'left' | 'landed' | 'covered'>): string | null {
  if (!plan.covered || (plan.left === 0 && plan.landed.size === 0)) return null
  const landed = `${plan.rows - plan.left} of ${plan.rows} landed`
  return plan.left > 0
    ? `${landed}; all tests and one release after the last`
    : `${landed}; all tests, then one release`
}
