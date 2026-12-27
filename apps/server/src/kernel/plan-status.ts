import { ORDERED_PAUSE } from './events.ts'

/** A plan's status as the fold of its `plan_events`, with `later` from its plan.md (`plan-later.ts`): the one rule of the slate and of the reads. */

export const PLAN_EVENT_KINDS = ['ranked', 'paused', 'resumed', 'shelved', 'closed'] as const
export type PlanEventKind = (typeof PLAN_EVENT_KINDS)[number]

/** What the events alone say of a plan. */
export type FoldedStatus = 'active' | 'paused' | 'closed'

/** A plan's status on the slate: `later` is derived, never an event. */
export type PlanStatus = FoldedStatus | 'later'

export const STATUS_AFTER: Record<PlanEventKind, FoldedStatus | null> = {
  ranked: null,
  paused: 'paused',
  resumed: 'active',
  // stored by the slate before a plan was made later: such a plan reads paused
  shelved: 'paused',
  closed: 'closed',
}

/** The fold of a plan's events, oldest first; a plan with none is `active`. */
export const planStatus = (events: readonly { kind: PlanEventKind }[]): FoldedStatus =>
  events.reduce<FoldedStatus>((status, event) => STATUS_AFTER[event.kind] ?? status, 'active')

/** The owner's own principals: what they pause is his hold. */
const HIS_ACTORS: readonly string[] = ['owner', 'orchestrator', 'owner:hermes']

/**
 * The pause of a plan that is the owner's: set by him or his delegate, or by a chat's agent on a message of
 * his. Null when the plan has none, or the hold is an agent's own. `events` are one plan's, oldest first.
 */
export function hisHold<E extends { kind: PlanEventKind; actor: string; reason: string | null }>(
  events: readonly E[],
): E | null {
  const set = events.findLast((event) => STATUS_AFTER[event.kind] !== null)
  if (!set || STATUS_AFTER[set.kind] !== 'paused') return null
  return HIS_ACTORS.includes(set.actor) || ORDERED_PAUSE.test(set.reason ?? '') ? set : null
}
