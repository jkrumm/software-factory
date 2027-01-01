import {
  type IssueSize,
  type OpenIssueState,
  type WaitTime,
  waitTimeWords,
  lowerFirst,
  whenWords,
} from '@software-factory/contract'
import { type IssueId, issueNumber } from '../../kernel/ids.ts'
import { type Edge, holds, openBlockers } from './chain.ts'
import { defaultsAt, type GateKind, isOpen, type OpenGate, nextCheck } from './gates.ts'
import { gateRef } from '../../kernel/gate-ref.ts'
import { effectiveRanks, type PlanHold, UPKEEP_RANK } from './slate.ts'

/** The bands of the queue, first to last. */
const FIX_OR_LANDING = 0
const NEXT = 1
const HIS_ORDER = 2
const PLAIN = 3
const HELD = 4

/** The Issue kind that stops the line: an incident is a fix and is urgent. */
const FIX_KIND = 'incident'

/** Whether an Issue is admitted without waiting for one of its repo's places: an incident. */
export const isUrgent = (issue: { kind: string; loop?: string | null | undefined }): boolean => issue.kind === FIX_KIND

/** The Issue kinds that repair something: one a loop filed (a failed drill, a red line) is never put behind for it. */
const REPAIR_KINDS: readonly string[] = [FIX_KIND, 'bug']

/** How long a loop's Issue queues behind the others of its project and prio; from then on it sorts like any other. */
const LOOP_BEHIND_MS = 24 * 3_600_000

/** What an Issue waits for that has no Issue yet, and why it has none. */
export interface PendingWait {
  target: string
  reason: string | null
  /** the target is a row of a later plan, which files nothing until it is promoted: the plan's name */
  later?: string | undefined
  /** that plan as `<project>/<plan>` */
  laterPlan?: string | undefined
}

/** An Issue that is not closed, as the queue sees it. */
export interface OpenIssue {
  id: IssueId
  /** the project it belongs to; null while its repo names no project the factory knows */
  project: string | null
  kind: string
  state: OpenIssueState
  /** why it waits, when it does */
  waitReason: string | null
  /** a lead of an earlier attempt is still being finalized */
  finalizing: boolean
  /** its landing was handed over (`handed_over`): the change is built and waits only to land */
  landing?: boolean | undefined
  /** an incident an alert filed whose every alert is up again, none down and no reopening since: it holds no other Issue */
  recovered?: boolean | undefined
  /** dated work (`issue new --not-before`): no candidate before this instant; absent or null: undated */
  notBefore?: Date | null | undefined
  /** its gates, passed or not (`planning_gates`): an open one keeps it out, and the latest pass counts as the day it began to wait for capacity; absent: none */
  gates?: readonly OpenGate[] | undefined
  /** triage's size; absent or null when it judged none (read as medium) */
  size?: IssueSize | null | undefined
  /** since when it has been in this state: a queued Issue's age in the queue; absent or null counts no ageing */
  since?: Date | null | undefined
  /** the loop whose finding filed it; absent or null: no loop's */
  loop?: string | null | undefined
  /** filed on the owner's order: by a chat's agent on a message of his, or by him through Hermes */
  ordered?: boolean | undefined
  /** the plan it is in, as `plans.id`; absent: none */
  plan?: string | undefined
  /** its plan is paused or later: no candidate until the owner resumes or promotes it; absent: none of those */
  planHold?: PlanHold | undefined
  /** what its row file waits for that has no Issue yet (`PendingEdge`): each holds it, with why; absent: none */
  pending?: readonly PendingWait[] | undefined
}

/** Why a queued Issue is not a candidate this round, in the words of the chain. */
export type ChainReason =
  | {
      kind: 'chain'
      message: string
      waitsFor: IssueId[]
      cause?: WaitTime
      /** the repo of the blocker `cause` names, so its title can be withheld; never sent to a client */
      blockerRepo?: string | null
      /** a blocker closed without shipping: only a mend moves it */
      broken?: boolean
      /** waits for a row of a later plan: that plan */
      later?: string
      /** the first row or Issue it waits for that is not filed yet */
      target?: string
    }
  | { kind: 'line'; message: string; line: IssueId }
  /** the owner paused its plan (`factory plan resume` ends it), or its plan.md says it is later */
  | {
      kind: 'plan_paused' | 'plan_later'
      message: string
      /** the plan */
      ref: string
      /** who set the hold, and since when (ISO) */
      by: string
      since: string
    }
  | { kind: 'finalizing'; message: string }
  /** `opensAt`: the clock ends this one, nobody acts */
  /** `gate` and `ref`: an owner gate open beside the date, which only his answer ends */
  | { kind: 'date'; message: string; opensAt: Date; cause?: WaitTime; gate?: GateKind; ref?: string }
  /** a gate outside the chain is open (`gate` and `ref` name the first); `opensAt` is when it may end next, null for one only an answer ends */
  | { kind: 'gate'; message: string; gate: GateKind; ref: string; opensAt: Date | null; cause: WaitTime }
  | { kind: 'unknown_project'; message: string }

export interface Ordered {
  issue: OpenIssue
  prio: number
  /** the owner's priority of its project; 0 when none */
  projectPrio: number
  /** the plan rank it is ordered by (`effectiveRanks`; `UPKEEP_RANK` once it gave way for `YIELD_MS`) */
  planRank: number
  /** true when the project priorities put this Issue in another place, ahead or behind, than it would have with every project at 0 */
  byProjectPrio: boolean
  /** set when its repo's merge line put it later than it would stand: the landings waiting there */
  lineWaiting?: number
  /** set when `queue next` put it, or what waits for it, before every plan rank: the entry's place, 0 the oldest */
  next: number | null
  /** set when the chain keeps this Issue out of the candidates */
  reason: ChainReason | null
  /** for an Issue its `after` edges hold: what would keep it out with those edges gone (null: nothing of the chain's) */
  withoutEdges: ChainReason | null
}

const isFix = (issue: OpenIssue): boolean => issue.kind === FIX_KIND

/** An order of the owner that goes before every plan rank: a plan step he ordered keeps its plan's rank. */
export const isHisOrder = (issue: OpenIssue): boolean => issue.ordered === true && issue.plan === undefined

/** The gates of an Issue the pass has not yet found passed. */
const openGates = (issue: OpenIssue): OpenGate[] => (issue.gates ?? []).filter(isOpen)

/** The date that still keeps the Issue out, or null. With no clock to read, a date keeps it out. */
const heldUntil = (issue: OpenIssue, now: Date | undefined): Date | null =>
  issue.notBefore && (!now || issue.notBefore.getTime() > now.getTime()) ? issue.notBefore : null

/**
 * The projects whose line is stopped: while a project has an incident Issue queued or working that nothing blocks,
 * production there is red, and only fixes are admitted. A recovered incident (`recovered`), a waiting and a watching one
 * stop nothing (an owner decision never freezes a repo), and a lead already running is never touched.
 */
export function stoppedProjects(open: readonly OpenIssue[], edges: readonly Edge[], now?: Date): Map<string, IssueId> {
  const stopped = new Map<string, IssueId>()
  for (const issue of open) {
    if (!isFix(issue) || issue.project === null || issue.recovered) continue
    if (issue.state !== 'queued' && issue.state !== 'working') continue
    if (issue.finalizing || openBlockers(edges, issue.id).length > 0 || (issue.pending?.length ?? 0) > 0) continue
    if (issue.state === 'queued' && (issue.planHold || heldUntil(issue, now) || openGates(issue).length > 0)) continue
    if (!stopped.has(issue.project)) stopped.set(issue.project, issue.id)
  }
  return stopped
}

/**
 * How long a queued Issue of a plan ranked behind upkeep gives way to it. From then on it takes upkeep's place among
 * the ranks, so its age counts against the upkeep filed after it: upkeep never dries up, and without this end a third
 * plan would wait for as long as anyone files anything. The plans ranked above upkeep stay ahead.
 */
const YIELD_MS = 3 * 3_600_000

/** What finishes sooner starts first: the rank of a size, an unsized Issue read as medium. */
const SIZE_RANK: Record<IssueSize, number> = { small: 0, medium: 1, large: 2 }
const UNSIZED_RANK = SIZE_RANK.medium

/** From this many landings waiting in a repo's merge line a new lead there adds little: its repo goes after an equal one. */
const CROWDED_LINE = 2

/** A queued Issue moves up one size rank for every this long it has waited, so a large one is not starved (12 hours at most). */
const AGEING_STEP_MS = 6 * 3_600_000

/** The most steps behind that count for a step's pull, so one hub does not stand in front for ever. */
const BEHIND_MAX = 8

/** How long a queued Issue has waited for capacity; 0 with no clock or no `since` to count from. */
function waitedMs(issue: OpenIssue, now: Date | undefined): number {
  if (!now || !issue.since) return 0
  // a dated Issue waits for capacity only from its date on, a gated one from the gate that passed last
  const passedAt = Math.max(0, ...(issue.gates ?? []).map((gate) => gate.passedAt?.getTime() ?? 0))
  const waiting = Math.max(issue.since.getTime(), issue.notBefore?.getTime() ?? 0, passedAt)
  return Math.max(0, now.getTime() - waiting)
}

/**
 * The throughput key of a queued Issue: its size rank less one for each `AGEING_STEP_MS` it has waited, never below
 * zero (the rank of a small one). Lower runs first.
 */
function throughputKey(issue: OpenIssue, now: Date | undefined): number {
  const rank = issue.size ? SIZE_RANK[issue.size] : UNSIZED_RANK
  return Math.max(0, rank - Math.floor(waitedMs(issue, now) / AGEING_STEP_MS))
}

/** What draws a step of a plan forward among that plan's: the steps behind it, and one for each `AGEING_STEP_MS` it has waited. */
function pull(issue: OpenIssue, behind: ReadonlyMap<IssueId, number>, now: Date | undefined): number {
  return Math.min(behind.get(issue.id) ?? 0, BEHIND_MAX) + Math.floor(waitedMs(issue, now) / AGEING_STEP_MS)
}

/** 1 for a loop's Issue that still stands behind the others (not a repair, queued under `LOOP_BEHIND_MS`), else 0. */
function loopBehind(issue: OpenIssue, now: Date | undefined): number {
  if (!issue.loop || REPAIR_KINDS.includes(issue.kind)) return 0
  return waitedMs(issue, now) < LOOP_BEHIND_MS ? 1 : 0
}

/**
 * The queued Issues in the order they are looked at, first rule first: the fix of a stopped line (an incident) and a
 * handed-over landing (built, waits only to land), then
 * dependencies (an Issue with an open blocker or a date still ahead is no candidate: it follows the others, carrying its reason), then
 * `queue next`, then his orders (`isHisOrder`: by `prio`, then the older first), then the
 * effective plan rank (`effectiveRanks`: its plan's, or that of what waits on it; a rank behind upkeep lasts `YIELD_MS`), then the
 * owner's `prio` (higher first, never overridden), then the owner's priority of its project (higher first), then, for a plain candidate
 * (no fix, landing, `queue next` or order of his), the repo whose merge line is free before one with `CROWDED_LINE` or more landings waiting,
 * then age (the lower Issue number). Each Issue carries the chain's
 * reason when it is not a candidate.
 *
 * Within one rank, project and prio a loop's Issue stands behind the others (`loopBehind`: an order, nothing is held), and
 * otherwise the order is for throughput: what finishes sooner first (`throughputKey`, with
 * ageing), then the lower Issue number.
 * Then the places that the steps of one plan hold in such a group are exchanged among themselves (`behind`): the one the
 * others wait for first (`pull`, the higher first), within the loop rule and before the size. An Issue of no plan or of
 * another plan keeps its place, and pull is never compared across plans, or new steps would starve upkeep. A fix and a
 * landing keep theirs.
 * An Issue of `next` (`queue next`, oldest first), and whatever open Issue of its chain must close before it, stands
 * right after the fixes and landings and before every plan rank; that passes nothing else that holds it.
 * Only the places of one project's Issues of one rank and prio are exchanged among themselves: the plan rank, the owner's
 * prio, the chain and the interleaving of projects stay as the first rules made them.
 */
export function orderQueue(input: {
  open: readonly OpenIssue[]
  edges: readonly Edge[]
  prio: ReadonlyMap<IssueId, number>
  /** the owner's priority per project name; a project not in it counts 0 */
  projectPrio?: ReadonlyMap<string, number> | undefined
  /** the slate rank per plan id (1 is first); a plan not in it ranks as upkeep */
  planRank?: ReadonlyMap<string, number> | undefined
  now?: Date | undefined
  /** the paused projects: their incidents never start, so no line of theirs stops and holds the security fix */
  paused?: ReadonlySet<string> | undefined
  /** the open entries of `queue next`, oldest first */
  next?: readonly IssueId[] | undefined
  /** the steps of its plan that wait behind each Issue (`stepsBehind`); absent: the order looks at none */
  behind?: ReadonlyMap<IssueId, number> | undefined
  /** per project name: the landings waiting in its merge line; absent (no look at it, or unread): the order ignores it */
  lineWaiting?: ReadonlyMap<string, number> | undefined
}): Ordered[] {
  const nextPlaces = placesOfNext(input.next ?? [], input.edges)
  const stopped = stoppedProjects(input.open, input.edges, input.now)
  for (const project of input.paused ?? []) stopped.delete(project)
  const ranks = effectiveRanks(input.open, input.edges, input.planRank ?? new Map())
  const rankOfPlan = (issue: OpenIssue): number => {
    const own = ranks.get(issue.id) ?? UPKEEP_RANK
    return waitedMs(issue, input.now) >= YIELD_MS ? Math.min(own, UPKEEP_RANK) : own
  }
  const rows = input.open
    .filter((issue) => issue.state === 'queued')
    .map((issue): Ordered => ({
      issue,
      prio: input.prio.get(issue.id) ?? 0,
      projectPrio: issue.project === null ? 0 : (input.projectPrio?.get(issue.project) ?? 0),
      byProjectPrio: false,
      planRank: rankOfPlan(issue),
      next: nextPlaces.get(issue.id) ?? null,
      reason: reasonOf(issue, input.edges, stopped, input.now),
      withoutEdges: reasonOf(issue, [], stopped, input.now),
    }))
  const rank = (row: Ordered): number => {
    if (row.reason !== null) return HELD
    if (isFix(row.issue) || row.issue.landing) return FIX_OR_LANDING
    if (row.next !== null) return NEXT
    return isHisOrder(row.issue) ? HIS_ORDER : PLAIN
  }
  /**
   * The order within the two bands that ask no plan rank: `queue next` the older entry first, his orders the higher
   * `prio` and then the older Issue first. Any other pair: 0.
   */
  const byEntry = (a: Ordered, b: Ordered): number => {
    const band = rank(a)
    if (band !== rank(b) || (band !== NEXT && band !== HIS_ORDER)) return 0
    const first = band === NEXT ? (a.next as number) - (b.next as number) : b.prio - a.prio
    return first || issueNumber(a.issue.id) - issueNumber(b.issue.id)
  }
  const sooner = (a: Ordered, b: Ordered): number =>
    loopBehind(a.issue, input.now) - loopBehind(b.issue, input.now) ||
    throughputKey(a.issue, input.now) - throughputKey(b.issue, input.now) ||
    issueNumber(a.issue.id) - issueNumber(b.issue.id)

  /** Gives the places that each plan's steps hold among `places` to those steps again, the one the others wait for first. */
  const exchangePlanSteps = (placed: Ordered[], places: readonly number[]): void => {
    const behind = input.behind
    if (!behind) return
    const ofPlan = Map.groupBy(
      places.filter((at) => (placed[at] as Ordered).issue.plan !== undefined),
      (at) => (placed[at] as Ordered).issue.plan,
    )
    for (const held of ofPlan.values()) {
      const members = held
        .map((at) => placed[at] as Ordered)
        .sort(
          (a, b) =>
            loopBehind(a.issue, input.now) - loopBehind(b.issue, input.now) ||
            pull(b.issue, behind, input.now) - pull(a.issue, behind, input.now) ||
            sooner(a, b),
        )
      held.forEach((at, i) => {
        placed[at] = members[i] as Ordered
      })
    }
  }

  /** The landings waiting in the row's repo, for a plain candidate whose line is crowded; else 0. */
  const crowdedBy = (row: Ordered): number => {
    const waiting = row.issue.project === null ? 0 : (input.lineWaiting?.get(row.issue.project) ?? 0)
    return rank(row) === PLAIN && waiting >= CROWDED_LINE ? waiting : 0
  }

  /**
   * The order the rules give, the project priority counted as `projectPrioOf` says and a crowded line as `crowded` says
   * (yes or no: how long the line is orders nothing).
   */
  const place = (projectPrioOf: (row: Ordered) => number, crowded: (row: Ordered) => boolean): Ordered[] => {
    const sorted = [...rows].sort(
      (a, b) =>
        rank(a) - rank(b) ||
        byEntry(a, b) ||
        a.planRank - b.planRank ||
        b.prio - a.prio ||
        projectPrioOf(b) - projectPrioOf(a) ||
        Number(crowded(a)) - Number(crowded(b)) ||
        issueNumber(a.issue.id) - issueNumber(b.issue.id),
    )
    const groups = new Map<string, number[]>()
    sorted.forEach((row, at) => {
      // the order of `queue next` and of his orders is set: no size and no pull changes it
      if (row.reason !== null || rank(row) === NEXT || rank(row) === HIS_ORDER) return
      const groupKey = `${rank(row)}|${row.planRank}|${row.prio}|${row.issue.project ?? ''}`
      groups.set(groupKey, [...(groups.get(groupKey) ?? []), at])
    })
    const placed = [...sorted]
    for (const places of groups.values()) {
      const members = places.map((at) => sorted[at] as Ordered).sort(sooner)
      places.forEach((at, i) => {
        placed[at] = members[i] as Ordered
      })
      // a fix and a landing keep their places
      if (rank(members[0] as Ordered) !== FIX_OR_LANDING) exchangePlanSteps(placed, places)
    }
    return placed
  }

  const ownPrio = (row: Ordered): number => row.projectPrio
  const isCrowded = (row: Ordered): boolean => crowdedBy(row) > 0
  const placed = place(ownPrio, isCrowded)
  // The project priority decided a place when a row stands elsewhere than it would with every project at priority 0.
  const without = new Map(place(() => 0, isCrowded).map((row, at) => [row.issue.id, at]))
  const freeLines = new Map(place(ownPrio, () => false).map((row, at) => [row.issue.id, at]))
  placed.forEach((row, at) => {
    row.byProjectPrio = without.get(row.issue.id) !== at
    if (at > (freeLines.get(row.issue.id) as number) && isCrowded(row)) row.lineWaiting = crowdedBy(row)
  })
  return placed
}

/** Each `queue next` entry's place, shared by the open blockers of its chain; the oldest entry that needs one wins. */
function placesOfNext(next: readonly IssueId[], edges: readonly Edge[]): Map<IssueId, number> {
  const places = new Map<IssueId, number>()
  next.forEach((entry, at) => {
    const walk = [entry]
    for (let issue = walk.pop(); issue !== undefined; issue = walk.pop()) {
      if (places.has(issue)) continue
      places.set(issue, at)
      walk.push(...openBlockers(edges, issue))
    }
  })
  return places
}

/** What an Issue's pending edges say: the row or Issue each waits for, and why it has no Issue yet. */
const pendingWords = (issue: OpenIssue): string[] =>
  (issue.pending ?? []).map((p) => {
    const later = p.later === undefined ? '' : ` (${p.later} is later: promote it)`
    return `waits for ${p.target} to be filed${p.reason ? ` (${p.reason})` : ''}${later}`
  })

/** The open gates of an Issue as fields. */
function gateCause(gates: readonly OpenGate[], now: Date | undefined): WaitTime {
  return {
    kind: 'gates',
    gates: gates.map((gate) => {
      // an owner gate's question is a repo's own words: the reason names the gate's id, never the words
      if (gate.kind === 'owner') {
        const at = defaultsAt(gate)
        return {
          name: `owner's answer to ${gateRef(gate.id ?? 0)}`,
          at: at?.toISOString() ?? null,
          ends: at ? ('default' as const) : ('answer' as const),
        }
      }
      // only an owner gate has none, and it returned above
      const next = nextCheck(gate, now ?? new Date(0)) as Date
      // a date gate's reference is the time itself, which `at` already says
      return {
        name: gate.kind === 'date' ? 'date gate' : `${gate.kind} gate ${gate.ref}`,
        at: next.toISOString(),
        ends: 'check' as const,
      }
    }),
  }
}

/** What a date still ahead and the open gates say, for a wait that is not theirs alone. */
function dateAndGateWords(issue: OpenIssue, now: Date | undefined): string[] {
  const until = heldUntil(issue, now)
  const gates = openGates(issue)
  return [
    ...(until ? [`the date set for it is ${whenWords(until, { now })}`] : []),
    ...(gates.length > 0 ? [lowerFirst(waitTimeWords(gateCause(gates, now), { now }))] : []),
  ]
}

function reasonOf(
  issue: OpenIssue,
  edges: readonly Edge[],
  stopped: ReadonlyMap<string, IssueId>,
  now: Date | undefined,
): ChainReason | null {
  const held = issue.planHold
  if (held) {
    const hold = { ref: held.plan, by: held.by, since: held.since.toISOString() }
    if (held.status === 'paused') return { kind: 'plan_paused', message: `plan ${held.plan} is paused`, ...hold }
    return { kind: 'plan_later', message: `plan ${held.plan} is later: promote it`, ...hold }
  }
  const blockers = openBlockers(edges, issue.id)
  if (blockers.length > 0) {
    const mine = edges.filter((e) => e.issue === issue.id && !e.satisfied && holds(e))
    // A broken edge is named first: its blocker closed without shipping, and only a person's mend moves it.
    const broken = mine.filter((e) => e.heldAt)
    if (broken.length > 0) {
      const what = broken
        .map((e) => `Issue ${issueNumber(e.after)} ${e.brokenBy ?? 'closed without shipping'}`)
        .join(' | ')
      return {
        kind: 'chain',
        message: `broken: ${what}; mend with factory issue supersede, link --relax, refile or cancel --cascade`,
        waitsFor: blockers,
        broken: true,
      }
    }
    // An edge nobody stated says who inferred it and why, so the wait can be judged at a glance.
    const inferredBy = new Map(mine.filter((e) => e.inferredBy).map((e) => [e.after, e.inferredBy]))
    const timed = mine.filter((e) => e.releaseAt)
    const plain = blockers.filter((b) => !timed.some((e) => e.after === b))
    // the hold that ends last is the one that says when it starts
    const latest = timed.toSorted((a, b) => (b.releaseAt as Date).getTime() - (a.releaseAt as Date).getTime())[0]
    const hold: WaitTime | undefined = latest && {
      kind: 'hold',
      issue: latest.after,
      title: latest.blocker?.title ?? null,
      short: latest.blocker?.short ?? null,
      live: latest.blocker?.live ?? false,
      days: latest.days as number,
      endsAt: (latest.releaseAt as Date).toISOString(),
    }
    // beside another wait, a date or a gate included, the hold's end is no start time
    const also = dateAndGateWords(issue, now)
    const others = plain.length > 0 || pendingWords(issue).length > 0 || also.length > 0
    const held =
      latest &&
      hold &&
      (others
        ? `its hold after Issue ${issueNumber(latest.after)} ends ${whenWords(hold.endsAt, { now })}`
        : waitTimeWords({ ...hold, title: null, short: null }, { now }))
    const parts = [
      ...(plain.length > 0
        ? [
            `waits for ${plain
              .map((b) => `Issue ${issueNumber(b)}${inferredBy.has(b) ? ` (inferred by ${inferredBy.get(b)})` : ''}`)
              .join(', ')} to close`,
          ]
        : []),
      // the sentence names the blocker by number: its title goes in the fields alone, which a read can withhold
      ...(held ? [held] : []),
      ...pendingWords(issue),
      ...(hold ? also : []),
    ]
    // fields only where the hold is the whole wait: the client's sentence would leave the rest out
    const alone = hold && !others
    return {
      kind: 'chain',
      message: parts.join('; '),
      waitsFor: blockers,
      ...(alone ? { cause: hold, blockerRepo: latest?.blocker?.repo ?? null } : {}),
    }
  }
  const [pending] = issue.pending ?? []
  if (pending) {
    const later = (issue.pending ?? []).find((p) => p.later !== undefined)?.laterPlan
    return {
      kind: 'chain',
      message: pendingWords(issue).join('; '),
      waitsFor: [],
      target: pending.target,
      ...(later === undefined ? {} : { later }),
    }
  }
  const until = heldUntil(issue, now)
  // a date beside an open gate is no start time either
  if (until && openGates(issue).length > 0) {
    const his = openGates(issue).find((gate) => gate.kind === 'owner')
    return {
      kind: 'date',
      message: dateAndGateWords(issue, now).join('; '),
      opensAt: until,
      ...(his ? { gate: his.kind, ref: gateRef(his.id ?? 0) } : {}),
    }
  }
  if (until) {
    const cause: WaitTime = { kind: 'date', endsAt: until.toISOString() }
    return { kind: 'date', message: waitTimeWords(cause, { now }), opensAt: until, cause }
  }
  const gates = openGates(issue)
  if (gates.length > 0) {
    const cause = gateCause(gates, now)
    // an owner gate names the reason: only his answer ends it, whatever else is open
    const [first = gates[0] as OpenGate] = gates.filter((gate) => gate.kind === 'owner')
    const words = waitTimeWords(cause, { now })
    return {
      kind: 'gate',
      message: lowerFirst(words),
      gate: first.kind,
      ref: first.kind === 'owner' ? gateRef(first.id ?? 0) : first.ref,
      opensAt: nextCheck(first, now ?? new Date(0)),
      cause,
    }
  }
  if (issue.project === null) {
    return { kind: 'unknown_project', message: 'its repo is no project the factory has read yet' }
  }
  if (issue.finalizing) {
    return { kind: 'finalizing', message: 'the previous attempt is still being finalized' }
  }
  const line = stopped.get(issue.project)
  if (line && !isFix(issue)) {
    return {
      kind: 'line',
      line,
      message: `production of ${issue.project} is red (Issue ${issueNumber(line)}): only fixes run`,
    }
  }
  return null
}
