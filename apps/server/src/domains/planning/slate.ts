import type { PlanEvent, PlanEventKind } from './plan-tables.ts'

export type PlanStatus = 'active' | 'paused' | 'shelved' | 'closed'

const STATUS_AFTER: Record<PlanEventKind, PlanStatus | null> = {
  ranked: null,
  paused: 'paused',
  resumed: 'active',
  shelved: 'shelved',
  closed: 'closed',
}

/** A plan's status is the fold of its events, oldest first; a plan with none is `active`. */
export const planStatus = (events: readonly Pick<PlanEvent, 'kind'>[]): PlanStatus =>
  events.reduce<PlanStatus>((status, event) => STATUS_AFTER[event.kind] ?? status, 'active')
