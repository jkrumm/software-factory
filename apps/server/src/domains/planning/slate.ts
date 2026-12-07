import type { IssueId } from '../../kernel/ids.ts'
import { type Edge, holds } from './chain.ts'
import type { PlanEvent, PlanEventKind } from './plan-tables.ts'

/**
 * The slate: every plan's status and the one rank order across all repos, both the fold of `plan_events`, oldest first.
 * Neither is a field of a plan or of its `plan.md`.
 */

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

/** One `ranked` event: `plan` stands directly above `above`, or last among the ranked ones when null. */
export interface Placement {
  plan: string
  above: string | null
}

const placed = (order: readonly string[], { plan, above }: Placement): string[] => {
  const rest = order.filter((other) => other !== plan)
  const at = above === null ? -1 : rest.indexOf(above)
  rest.splice(at < 0 ? rest.length : at, 0, plan)
  return rest
}

/** The ranked plans, first first; a shelved, closed or removed one keeps its place here and gets no number (`slateOf`). */
export const rankOrder = (events: readonly Pick<PlanEvent, 'kind' | 'plan' | 'above'>[]): string[] =>
  events.reduce<string[]>((order, event) => (event.kind === 'ranked' ? placed(order, event) : order), [])

export type RankTarget = { kind: 'top' } | { kind: 'above' | 'below'; other: string }

/**
 * The `ranked` events that put `plan` where `to` says, none when it stands there already. A plan named as the other side
 * and not ranked yet is ranked last first, so "above" and "below" mean next to it.
 */
export function placements(order: readonly string[], plan: string, to: RankTarget): Placement[] {
  const anchored: Placement[] = to.kind !== 'top' && !order.includes(to.other) ? [{ plan: to.other, above: null }] : []
  const from = anchored.reduce(placed, [...order])
  const rest = from.filter((other) => other !== plan)
  const above =
    to.kind === 'top' ? (rest[0] ?? null) : to.kind === 'above' ? to.other : (rest[rest.indexOf(to.other) + 1] ?? null)
  const next = placed(from, { plan, above })
  const unchanged = next.length === order.length && next.every((id, i) => id === order[i])
  return unchanged ? [] : [...anchored, { plan, above }]
}

export interface SlateEntry {
  plan: string
  status: PlanStatus
  /** 1 is first; null: never ranked, or shelved or closed and so out of the count */
  rank: number | null
}

/** The given plans as one slate: the ranked ones in rank order, then the rest by name, unranked. */
export function slateOf(
  plans: readonly string[],
  events: readonly Pick<PlanEvent, 'kind' | 'plan' | 'above'>[],
): SlateEntry[] {
  const status = new Map(plans.map((plan) => [plan, planStatus(events.filter((event) => event.plan === plan))]))
  const counted = (plan: string) => status.get(plan) === 'active' || status.get(plan) === 'paused'
  const ranked = rankOrder(events).filter(counted)
  const rest = plans.filter((plan) => !ranked.includes(plan)).sort()
  return [...ranked, ...rest].map((plan) => {
    const at = ranked.indexOf(plan)
    return { plan, status: status.get(plan) ?? 'active', rank: at < 0 ? null : at + 1 }
  })
}

/** What keeps a queued Issue of a plan out of the candidates. A closed plan holds nothing: its started Issues run on. */
export interface PlanHold {
  plan: string
  status: Extract<PlanStatus, 'paused' | 'shelved'>
  /** who paused or shelved it, and when: the plan event that set the status */
  by: string
  since: Date
}

/** The hold of each Issue whose plan is paused or shelved. */
export function planHolds<Id>(
  planOf: ReadonlyMap<Id, string>,
  events: readonly Pick<PlanEvent, 'kind' | 'plan' | 'actor' | 'at'>[],
): Map<Id, PlanHold> {
  const holds = new Map<Id, PlanHold>()
  for (const [issue, plan] of planOf) {
    const own = events.filter((event) => event.plan === plan)
    const status = planStatus(own)
    // the newest event that set a status: `ranked` sets none
    const set = own.findLast((event) => STATUS_AFTER[event.kind] !== null)
    if (set && (status === 'paused' || status === 'shelved')) {
      holds.set(issue, { plan, status, by: set.actor, since: set.at })
    }
  }
  return holds
}

/** Where an Issue of no ranked plan stands among the plan ranks: after the second plan, before the third. */
export const UPKEEP_RANK = 2.5

/**
 * The effective rank of every given open Issue (lower runs first): the best of its plan's rank and the effective rank of
 * each open Issue that waits on it through an unsatisfied `after` or `needs` edge, however many hops away. An Issue with
 * no rank of its own is upkeep. An Issue its paused or shelved plan holds hands on nothing of its own, only the better
 * rank something waiting on it gave it. Derived on every look, never stored.
 */
export function effectiveRanks(
  open: readonly { id: IssueId; plan?: string | undefined; planHold?: PlanHold | undefined }[],
  edges: readonly Edge[],
  planRank: ReadonlyMap<string, number>,
): Map<IssueId, number> {
  const own = (issue: (typeof open)[number]): number =>
    (issue.plan ? planRank.get(issue.plan) : undefined) ?? UPKEEP_RANK
  // a held one starts with no rank, so it hands on only what a waiter gives it
  const ranks = new Map(open.map((issue) => [issue.id, issue.planHold ? Infinity : own(issue)]))
  const waitsFor = new Map<IssueId, IssueId[]>()
  for (const edge of edges) {
    if (edge.satisfied || !holds(edge)) continue
    waitsFor.set(edge.issue, [...(waitsFor.get(edge.issue) ?? []), edge.after])
  }
  // every step lowers a rank, so a cycle ends too
  const pending = open.filter((issue) => !issue.planHold).map((issue) => issue.id)
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    const rank = ranks.get(at) as number
    for (const blocker of waitsFor.get(at) ?? []) {
      const current = ranks.get(blocker)
      if (current === undefined || current <= rank) continue
      ranks.set(blocker, rank)
      pending.push(blocker)
    }
  }
  for (const issue of open) if (ranks.get(issue.id) === Infinity) ranks.set(issue.id, own(issue))
  return ranks
}
