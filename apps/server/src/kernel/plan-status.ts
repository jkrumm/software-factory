/** A plan's status as the fold of its `plan_events`: the one rule of the slate and of the reads. */

export const PLAN_EVENT_KINDS = ['ranked', 'paused', 'resumed', 'shelved', 'closed'] as const
export type PlanEventKind = (typeof PLAN_EVENT_KINDS)[number]

export type PlanStatus = 'active' | 'paused' | 'shelved' | 'closed'

export const STATUS_AFTER: Record<PlanEventKind, PlanStatus | null> = {
  ranked: null,
  paused: 'paused',
  resumed: 'active',
  shelved: 'shelved',
  closed: 'closed',
}

/** A plan's status is the fold of its events, oldest first; a plan with none is `active`. */
export const planStatus = (events: readonly { kind: PlanEventKind }[]): PlanStatus =>
  events.reduce<PlanStatus>((status, event) => STATUS_AFTER[event.kind] ?? status, 'active')
