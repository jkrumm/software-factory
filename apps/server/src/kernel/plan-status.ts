/** A plan's status as the fold of its `plan_events`, with `later` from its plan.md (`plan-later.ts`): the one rule of the slate and of the reads. */

export const PLAN_EVENT_KINDS = ['ranked', 'paused', 'resumed', 'shelved', 'closed'] as const
export type PlanEventKind = (typeof PLAN_EVENT_KINDS)[number]

/** What the events alone say of a plan. */
export type FoldedStatus = 'active' | 'paused' | 'shelved' | 'closed'

/** A plan's status on the slate: `later` is derived, never an event. */
export type PlanStatus = FoldedStatus | 'later'

export const STATUS_AFTER: Record<PlanEventKind, FoldedStatus | null> = {
  ranked: null,
  paused: 'paused',
  resumed: 'active',
  shelved: 'shelved',
  closed: 'closed',
}

/** The fold of a plan's events, oldest first; a plan with none is `active`. */
export const planStatus = (events: readonly { kind: PlanEventKind }[]): FoldedStatus =>
  events.reduce<FoldedStatus>((status, event) => STATUS_AFTER[event.kind] ?? status, 'active')
