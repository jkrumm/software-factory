import {
  EDGE_KINDS,
  type IssueKind,
  type IssueSize,
  LEAD_ACTIVE_ISSUE_STATES,
  OPEN_ISSUE_STATES,
  PLAN_SHIPPED_OUTCOMES,
  UNSTARTED_ISSUE_STATES,
} from '@software-factory/contract'
import { replay } from '../domains/work/machine.ts'
import { cycleThrough, type Edge, type EdgeKind, type EdgeSource, holds } from '../domains/planning/chain.ts'
import { releaseRef } from '../domains/planning/gates.ts'
import type { IssueEvent } from '../domains/work/events.ts'
import type { Actor, CollabActor, OwnerActor } from '../kernel/events.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { type Key, key } from '../kernel/keys.ts'
import { err, ok, type Result, type PortError } from '../kernel/result.ts'
import { cancelIn } from './issue-owner.ts'
import { type EventInput, type IssueWriteError, type Recorded, recordIn, type WriteDeps } from './issues.ts'
import type { PlanningDeps, PlanningError, PlanningStores } from './planning-deps.ts'
import type { DependencyWait } from '../domains/planning/ports.ts'

/** What `recordDeferral` writes through. */
export type DeferStores = Pick<PlanningStores, 'work' | 'planning' | 'reads' | 'capacity'>

/** Who removes an edge or sets a priority: the owner, his delegate, or the plan steward loop (which only frees and only raises). */
export type RemovingActor = CollabActor | 'plan-steward'

const lift = (error: IssueWriteError): PlanningError => {
  switch (error.kind) {
    case 'unknown_issue':
      return { kind: 'unknown_issue', issue: error.issueId }
    case 'version_conflict':
      return { kind: 'version_conflict', issue: error.issueId }
    default:
      return { kind: 'refused', detail: error.detail }
  }
}

/** The chain as it stands: one table holds every edge, a lead's own `defer` included. */
const chainOf = ({ planning }: Pick<PlanningStores, 'planning'>): Promise<Edge[]> => planning.edges()

/**
 * Records a `deferred` event and, for one that waits on Issues or gates, writes them in the same transaction: an
 * `after` edge per Issue (source `defer`, its actor the one who deferred) and a gate per `<kind>:<ref>` on the Issue
 * itself. A released edge and a stored gate are opened again; an open edge somebody stated stays theirs. A closed Issue is a fine blocker (the next pass releases it); an unknown
 * one, a cycle or a release range nothing can read refuses the whole call.
 */
export async function recordDeferral(
  stores: DeferStores,
  deps: WriteDeps,
  input: EventInput & { event: IssueEvent<'deferred'> },
): Promise<Result<Recorded, IssueWriteError>> {
  // as every writer of an edge: two at once must not both pass the cycle check
  await stores.capacity.lock()
  const recorded = await recordIn(stores.work, deps, input)
  const { payload, actor } = input.event
  if (!recorded.ok || recorded.value.result !== 'applied' || !('after' in payload)) return recorded
  const issue = input.issueId
  const at = deps.clock.now()
  const blockers = [...new Set(payload.after)]
  const states = await stores.reads.statesOf(blockers)
  const edges = await chainOf(stores)
  for (const after of blockers) {
    if (!states.has(after)) return err({ kind: 'unknown_issue', issueId: after })
    const path = states.get(after) === 'closed' ? undefined : cycleThrough(edges, issue, after)
    if (path) {
      const names = [issue, ...path].map((id) => `Issue ${issueNumber(id)}`).join(' -> ')
      return err({ kind: 'filing_refused', detail: `that wait would never end, it closes a cycle: ${names}` })
    }
    await stores.planning.addEdge({ issue, after, key: '', at, source: 'defer', actor, rearm: true })
  }
  for (const gate of new Set(payload.gates ?? [])) {
    const split = gate.indexOf(':')
    const kind = gate.slice(0, split)
    const ref = gate.slice(split + 1)
    if (kind !== 'pr' && !(kind === 'release' && releaseRef(ref))) {
      return err({ kind: 'filing_refused', detail: `${gate} is not a gate: release:<package>@<range> or pr:<url>` })
    }
    await stores.planning.saveGate({
      issue,
      kind,
      ref,
      defaultAnswer: null,
      due: null,
      source: 'defer',
      createdAt: at,
      rearm: true,
    })
  }
  return recorded
}

/**
 * Adds the edges `issue -> after` of one kind (`after` unless said): each target must exist; one an `after` or `needs` edge
 * waits for must also be open and close no cycle through the open edges (the leads' dependency waits are among them) (`follows` and
 * `supersedes` hold nothing, so a closed target is the usual one). Refuses the whole set otherwise (the caller's
 * transaction rolls back).
 */
export async function addEdges(
  stores: PlanningStores,
  deps: PlanningDeps,
  issue: IssueId,
  after: readonly IssueId[],
  provenance: {
    actor: Actor
    source?: EdgeSource | undefined
    kind?: EdgeKind | undefined
    days?: number | undefined
    reason?: string | undefined
  },
): Promise<Result<number, PlanningError>> {
  if (after.length === 0) return ok(0)
  const states = await stores.reads.statesOf([issue, ...after])
  if (!states.has(issue)) return err({ kind: 'unknown_issue', issue })
  const edges = await chainOf(stores)
  const holding = holds({ kind: provenance.kind })
  let added = 0
  for (const blocker of new Set(after)) {
    const state = states.get(blocker)
    if (!state) return err({ kind: 'unknown_issue', issue: blocker })
    if (holding) {
      if (state === 'closed') return err({ kind: 'issue_closed', issue: blocker })
      const path = cycleThrough(edges, issue, blocker)
      if (path) return err({ kind: 'cycle', path: [issue, ...path] })
      edges.push({ issue, after: blocker, satisfied: false })
    } else if (blocker === issue) {
      return err({ kind: 'refused', detail: `Issue ${issueNumber(issue)} takes no edge to itself` })
    }
    if (await stores.planning.addEdge({ issue, after: blocker, key: '', at: deps.clock.now(), ...provenance })) added++
  }
  return ok(added)
}

export interface Settled {
  /** `settled`: the Issue is queued now; `replayed`: it was settled before; `ignored`: it was not settling */
  result: 'settled' | 'replayed' | 'ignored'
  edges: number
  state: string
}

/**
 * Records `settled` on a `settling` Issue once its edges are known: the Issues it must wait for (none is a known
 * answer too). The edges and the event are one transaction, so an Issue is never queued half-chained, and a repeat of
 * the call settles nothing twice.
 */
export async function settleIssue(
  deps: PlanningDeps,
  input: {
    issue: IssueId
    after: readonly IssueId[]
    kind?: IssueKind | undefined
    size?: IssueSize | undefined
    actor?: OwnerActor | undefined
  },
): Promise<Result<Settled, PlanningError | PortError>> {
  const settledPayload = {
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.size ? { size: input.size } : {}),
  }
  return deps.uow.run(async (stores) => {
    // The cycle check reads the open edges and then writes one: two verbs at once must not both pass it.
    await stores.capacity.lock()
    const states = await stores.reads.statesOf([input.issue])
    if (!states.has(input.issue)) return err<PlanningError>({ kind: 'unknown_issue', issue: input.issue })
    // A repeat of a settle is a replay: it adds no edge and judges no blocker again (one may have closed meanwhile).
    const before = await stores.work.eventByKey(key('settled', input.issue))
    if (before) {
      const replayed = await recordIn(stores.work, deps, {
        issueId: input.issue,
        key: key('settled', input.issue),
        event: { kind: 'settled', payload: settledPayload, actor: 'factory' },
      })
      if (!replayed.ok) return err(lift(replayed.error))
      return ok<Settled>({ result: 'replayed', edges: 0, state: replayed.value.issue.state })
    }
    // Edges belong to an Issue still settling: on any other one the event is ignored and nothing is chained
    // (`addAfter` is the verb for a queued Issue).
    const open = (await stores.reads.open()).find((row) => row.id === input.issue)
    const edges =
      open?.state === 'settling'
        ? await addEdges(stores, deps, input.issue, input.after, {
            actor: input.actor ?? 'factory',
            source: input.actor ? 'verb' : undefined,
          })
        : ok(0)
    if (!edges.ok) return edges
    const recorded = await recordIn(stores.work, deps, {
      issueId: input.issue,
      key: key('settled', input.issue),
      event: { kind: 'settled', payload: settledPayload, actor: 'factory' },
    })
    if (!recorded.ok) return err(lift(recorded.error))
    const result =
      recorded.value.result === 'applied' ? 'settled' : recorded.value.result === 'replayed' ? 'replayed' : 'ignored'
    return ok<Settled>({ result, edges: edges.value, state: recorded.value.issue.state })
  })
}

/**
 * Adds edges to an Issue that is settling or queued: a later `after`, from the owner or triage (whose snapshot
 * may be stale, so an Issue admitted meanwhile is refused). `running: true`, which only the owner's route and a Replan pass, also
 * takes a working or watching Issue: the edge is what lets the steward see a claim deadlock (it holds the repo's claim
 * while it is after an Issue that waits for one).
 */
export async function addAfter(
  deps: PlanningDeps,
  input: {
    issue: IssueId
    after: readonly IssueId[]
    running?: boolean
    actor?: CollabActor
  },
): Promise<Result<{ edges: number }, PlanningError | PortError>> {
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const open = (await stores.reads.open()).find((row) => row.id === input.issue)
    if (!open) {
      const states = await stores.reads.statesOf([input.issue])
      return err<PlanningError>(
        states.has(input.issue)
          ? { kind: 'issue_closed', issue: input.issue }
          : { kind: 'unknown_issue', issue: input.issue },
      )
    }
    const takes: readonly string[] = input.running
      ? [...UNSTARTED_ISSUE_STATES, ...LEAD_ACTIVE_ISSUE_STATES]
      : UNSTARTED_ISSUE_STATES
    if (!takes.includes(open.state)) {
      return err<PlanningError>({
        kind: 'wrong_state',
        issue: input.issue,
        detail: `Issue ${issueNumber(input.issue)} is ${open.state}: only a settling or queued Issue takes an edge${input.running ? ', or a working or watching one from the owner' : ' (a working lead defers with its own verb)'}`,
      })
    }
    const edges = await addEdges(stores, deps, input.issue, input.after, {
      actor: input.actor ?? 'owner',
      source: 'verb',
    })
    return edges.ok ? ok({ edges: edges.value }) : edges
  })
}

const UNAFTER_STATES: readonly string[] = OPEN_ISSUE_STATES

/**
 * Removes the stored edges `issue -> after` (from `plan after`, `issue new --after` or a settle). Refuses the whole set (nothing is removed) when one is not a stored,
 * unsatisfied edge. A lead's own `defer` edge is one of them: without it the lead is woken by the next pass. The removal is noted on the Issue, by
 * `actor` (the owner unless a caller says otherwise).
 */
export async function removeAfter(
  deps: PlanningDeps,
  input: {
    issue: IssueId
    after: readonly IssueId[]
    actor?: RemovingActor | undefined
    /** what the note on the Issue adds to the removal: the plan steward quotes its proof here */
    why?: string | undefined
  },
): Promise<Result<{ removed: number }, PlanningError | PortError>> {
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const open = (await stores.reads.open()).find((row) => row.id === input.issue)
    if (!open) {
      const states = await stores.reads.statesOf([input.issue])
      return err<PlanningError>(
        states.has(input.issue)
          ? { kind: 'issue_closed', issue: input.issue }
          : { kind: 'unknown_issue', issue: input.issue },
      )
    }
    if (!UNAFTER_STATES.includes(open.state)) {
      return err<PlanningError>({
        kind: 'wrong_state',
        issue: input.issue,
        detail: `Issue ${issueNumber(input.issue)} is ${open.state}: only an open Issue has edges to remove`,
      })
    }
    const stored = await stores.planning.edges()
    const targets = [...new Set(input.after)]
    for (const after of targets) {
      // `removeEdge` takes an `after` edge alone, which is stored without a `kind`; the other kinds are `unlink`'s.
      const held = stored.some(
        (edge) => edge.issue === input.issue && edge.after === after && !edge.satisfied && !edge.kind,
      )
      if (held) continue
      // Of the other kinds only `needs` makes it wait, so only that one is worth pointing at.
      const waits = stored.some(
        (edge) => edge.issue === input.issue && edge.after === after && !edge.satisfied && edge.kind === 'needs',
      )
      if (!waits) return err<PlanningError>({ kind: 'unknown_edge', issue: input.issue, after })
      const [from, to] = [issueNumber(input.issue), issueNumber(after)]
      return err<PlanningError>({
        kind: 'refused',
        detail: `Issue ${from} has a needs edge to Issue ${to}, no after edge: factory issue unlink ${from} --needs ${to}`,
      })
    }
    const actor = input.actor ?? 'owner'
    const at = deps.clock.now()
    let removed = 0
    for (const after of targets) {
      if (await stores.planning.removeEdge({ issue: input.issue, after, at, actor, reason: input.why })) removed++
    }
    const names = targets.map((after) => `Issue ${issueNumber(after)}`).join(', ')
    const noted = await recordIn(stores.work, deps, {
      issueId: input.issue,
      key: key('unafter', deps.ids.next('unafter')),
      event: {
        kind: 'noted',
        payload: { text: `${actor} removed stored after edge(s): ${names}${input.why ? `\n${input.why}` : ''}` },
        actor,
      },
    })
    if (!noted.ok) return err(lift(noted.error))
    return ok({ removed })
  })
}

/** The targets of `issue link` and `issue unlink`, by edge kind. */
export type EdgeTargets = Partial<Record<EdgeKind, readonly IssueId[]>>

/** The open Issue `issue` when no lead has started it, which is when `link` and `unlink` change its edges. */
async function unstartedIn(stores: PlanningStores, issue: IssueId): Promise<Result<void, PlanningError>> {
  const open = (await stores.reads.open()).find((row) => row.id === issue)
  if (!open) {
    const states = await stores.reads.statesOf([issue])
    return err(states.has(issue) ? { kind: 'issue_closed', issue } : { kind: 'unknown_issue', issue })
  }
  if ((UNSTARTED_ISSUE_STATES as readonly string[]).includes(open.state)) return ok(undefined)
  return err({
    kind: 'wrong_state',
    issue,
    detail: `Issue ${issueNumber(issue)} is ${open.state}: only a settling or queued Issue takes an edge change (a working lead defers with its own verb)`,
  })
}

/** The note an Issue gets when a verb takes an edge from it or moves one. */
const noteEdges = (
  stores: PlanningStores,
  deps: PlanningDeps,
  issue: IssueId,
  actor: CollabActor | 'factory',
  text: string,
) =>
  recordIn(stores.work, deps, {
    issueId: issue,
    key: key('unafter', deps.ids.next('unafter')),
    event: { kind: 'noted', payload: { text }, actor },
  })

/**
 * Adds edges of any kind to a settling or queued Issue, and relaxes its `needs` edge on `relax` into `after`. One
 * transaction: a refused target changes nothing.
 */
export async function linkIssue(
  deps: PlanningDeps,
  input: {
    issue: IssueId
    targets: EdgeTargets
    relax?: IssueId | undefined
    days?: number | undefined
    reason?: string | undefined
    actor: CollabActor
  },
): Promise<Result<{ added: number; relaxed: number }, PlanningError | PortError>> {
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const takes = await unstartedIn(stores, input.issue)
    if (!takes.ok) return takes
    let relaxed = 0
    if (input.relax) {
      const done = await stores.planning.relaxEdge({
        issue: input.issue,
        after: input.relax,
        at: deps.clock.now(),
        actor: input.actor,
        reason: input.reason,
      })
      if (!done) {
        return err<PlanningError>({ kind: 'unknown_edge', issue: input.issue, after: input.relax, edge: 'needs' })
      }
      relaxed++
    }
    let added = 0
    for (const kind of EDGE_KINDS) {
      const edges = await addEdges(stores, deps, input.issue, input.targets[kind] ?? [], {
        actor: input.actor,
        source: 'verb',
        kind,
        days: holds({ kind }) ? input.days : undefined,
        reason: input.reason,
      })
      if (!edges.ok) return edges
      added += edges.value
    }
    return ok({ added, relaxed })
  })
}

/** Removes open edges of any kind from a settling or queued Issue; an edge it does not have refuses the whole set. */
export async function unlinkIssue(
  deps: PlanningDeps,
  input: { issue: IssueId; targets: EdgeTargets; reason?: string | undefined; actor: CollabActor },
): Promise<Result<{ removed: number }, PlanningError | PortError>> {
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const takes = await unstartedIn(stores, input.issue)
    if (!takes.ok) return takes
    const at = deps.clock.now()
    const names: string[] = []
    for (const kind of EDGE_KINDS) {
      for (const after of new Set(input.targets[kind])) {
        const removed = await stores.planning.removeEdge({
          issue: input.issue,
          after,
          kind,
          at,
          actor: input.actor,
          reason: input.reason,
        })
        if (!removed) return err<PlanningError>({ kind: 'unknown_edge', issue: input.issue, after, edge: kind })
        names.push(`${kind} Issue ${issueNumber(after)}`)
      }
    }
    const noted = await noteEdges(
      stores,
      deps,
      input.issue,
      input.actor,
      `the ${input.actor} removed the edge${names.length === 1 ? '' : 's'} ${names.join(', ')}${input.reason ? `: ${input.reason}` : ''}`,
    )
    if (!noted.ok) return err(lift(noted.error))
    return ok({ removed: names.length })
  })
}

export interface SupersedeInput {
  issue: IssueId
  by: IssueId
  reason?: string | undefined
  actor: CollabActor | 'factory'
}

/**
 * The dependency waits a supersede of `issue` moves: those that name it, and those an earlier replacement of it already
 * took (a split: they wait for every replacement).
 */
async function waitsOn(stores: PlanningStores, edges: readonly Edge[], issue: IssueId): Promise<DependencyWait[]> {
  const earlier = edges.filter((e) => e.kind === 'supersedes' && e.after === issue).map((e) => e.issue)
  const found: DependencyWait[] = []
  for (const wait of await stores.reads.dependencyWaits()) {
    if (wait.after.includes(issue)) found.push(wait)
    else if (wait.after.some((id) => earlier.includes(id))) {
      const history = (await stores.work.history(wait.issue)) ?? []
      const took = history.some(
        (e) => e.kind === 'deferred' && (e.payload as { replaced?: { from: string } }).replaced?.from === issue,
      )
      if (took) found.push(wait)
    }
  }
  return found
}

/**
 * Moves each dependency wait off `issue` to `by`, with its edge, so no lead is woken to defer again. A wait that cannot
 * move (`by`'s own, or one that would close a cycle) keeps its edge, ends with that close and hears of `by`.
 */
async function moveWaits(
  stores: PlanningStores,
  deps: PlanningDeps,
  waits: readonly DependencyWait[],
  input: { issue: IssueId; by: IssueId; actor: SupersedeInput['actor']; reason: string },
): Promise<Result<number, PlanningError>> {
  const { issue, by, actor, reason } = input
  const at = deps.clock.now()
  const byClosed = (await stores.reads.statesOf([by])).get(by) === 'closed'
  let moved = 0
  for (const wait of waits) {
    const dependent = wait.issue
    const history = await stores.work.history(dependent)
    if (!history) continue
    if (dependent === by || (!byClosed && cycleThrough(await chainOf(stores), dependent, by))) {
      const told = await noteEdges(
        stores,
        deps,
        dependent,
        actor,
        `Issue ${issueNumber(issue)}, which this Issue waits for, is superseded by Issue ${issueNumber(by)}: ${reason}`,
      )
      if (!told.ok) return err(lift(told.error))
      continue
    }
    // a wait's own edge stays its own (it goes with the wait), one somebody stated stays theirs
    const stated = (await stores.planning.edgeEvents(dependent)).findLast(
      (e) => e.target === issue && e.kind === 'after' && e.op === 'added',
    )
    await stores.planning.removeEdge({ issue: dependent, after: issue, kind: 'after', at, actor, reason })
    const recorded = await recordIn(stores.work, deps, {
      issueId: dependent,
      key: key('deferred', 'superseded', dependent, issue, by),
      event: {
        kind: 'deferred',
        payload: {
          attempt: replay(dependent, history).attempt,
          after: [...new Set([...wait.after.filter((id) => id !== issue), by])],
          ...(wait.gates.length > 0 ? { gates: wait.gates } : {}),
          reason,
          replaced: { from: issue, by },
        },
        actor: 'factory',
      },
    })
    if (!recorded.ok) return err(lift(recorded.error))
    await stores.planning.addEdge({
      issue: dependent,
      after: by,
      key: '',
      at,
      source: stated?.source ?? 'defer',
      actor,
      reason,
      rearm: true,
    })
    moved++
  }
  return ok(moved)
}

/**
 * Inside a transaction that holds the capacity lock: a lead's dependency wait on `issue` moves to `by` (`moveWaits`),
 * the open `after` and `needs` edges of open Issues on the closed
 * `issue` (only those of `kinds`, when given) move to `by`, and `by supersedes issue` is written. The planning pass releases a moved edge as it releases any
 * other, so a `needs` edge goes once `by` shipped. An error must roll the transaction back.
 */
export async function supersedeIn(
  stores: PlanningStores,
  deps: PlanningDeps,
  input: SupersedeInput & { kinds?: readonly EdgeKind[] | undefined },
): Promise<Result<{ moved: number }, PlanningError>> {
  const { issue, by, actor } = input
  const states = await stores.reads.statesOf([issue, by])
  for (const id of [issue, by]) if (!states.has(id)) return err({ kind: 'unknown_issue', issue: id })
  if (issue === by) {
    return err({ kind: 'refused', detail: `Issue ${issueNumber(issue)} cannot supersede itself` })
  }
  if (states.get(issue) !== 'closed') {
    return err({
      kind: 'wrong_state',
      issue,
      detail: `Issue ${issueNumber(issue)} is open: supersede takes a closed Issue. For an open duplicate: factory issue cancel ${issueNumber(issue)} --by ${issueNumber(by)}`,
    })
  }
  const open = new Set((await stores.reads.open()).map((row) => row.id))
  // A dependency wait and its edge move together (`moveWaits`), so the edge is none of the others'.
  const edges = await stores.planning.edges()
  const waits = await waitsOn(stores, edges, issue)
  const waiting = waits.map((w) => w.issue)
  const dependents = edges.filter(
    (edge) =>
      edge.after === issue &&
      !edge.satisfied &&
      holds(edge) &&
      open.has(edge.issue) &&
      !(waiting.includes(edge.issue) && !edge.kind) &&
      (input.kinds?.includes(edge.kind ?? 'after') ?? true),
  )
  const reason = input.reason ?? `Issue ${issueNumber(issue)} is superseded by Issue ${issueNumber(by)}`
  const at = deps.clock.now()
  // All removals first: the cycle check must not walk an edge that is about to leave.
  for (const edge of dependents) {
    await stores.planning.removeEdge({ issue: edge.issue, after: issue, kind: edge.kind ?? 'after', at, actor, reason })
  }
  const movedWaits = await moveWaits(stores, deps, waits, { issue, by, actor, reason })
  if (!movedWaits.ok) return movedWaits
  const chain = await chainOf(stores)
  let moved = movedWaits.value
  for (const edge of dependents) {
    // `by`'s own wait for what it replaces is dropped, never turned into a wait for itself.
    if (edge.issue === by) continue
    if (states.get(by) !== 'closed') {
      const path = cycleThrough(chain, edge.issue, by)
      if (path) return err({ kind: 'cycle', path: [edge.issue, ...path] })
    }
    chain.push({ issue: edge.issue, after: by, satisfied: false })
    const added = await stores.planning.addEdge({
      issue: edge.issue,
      after: by,
      key: '',
      at,
      kind: edge.kind ?? 'after',
      days: edge.days ?? null,
      source: 'verb',
      inferredBy: edge.inferredBy,
      actor,
      reason,
    })
    // The dependent had that edge to `by` already: the old one is gone and nothing moved.
    if (!added) continue
    const noted = await noteEdges(
      stores,
      deps,
      edge.issue,
      actor,
      `the ${actor} moved the edge ${edge.kind ?? 'after'} Issue ${issueNumber(issue)} to Issue ${issueNumber(by)}: ${reason}`,
    )
    if (!noted.ok) return err(lift(noted.error))
    moved++
  }
  await stores.planning.addEdge({
    issue: by,
    after: issue,
    key: '',
    at,
    kind: 'supersedes',
    source: 'verb',
    actor,
    reason,
  })
  return ok({ moved })
}

export function supersedeIssue(
  deps: PlanningDeps,
  input: SupersedeInput,
): Promise<Result<{ moved: number }, PlanningError | PortError>> {
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    return supersedeIn(stores, deps, input)
  })
}

/** The cancel of `cancel --by` went through, but the supersede refused: nothing of the two is stored. */
export interface SupersedeRefused {
  kind: 'supersede_refused'
  error: PlanningError
}

/** `issue cancel --by`: the owner's cancel of an open duplicate and the supersede by the Issue that keeps the work, as one. */
export function cancelBy(
  deps: PlanningDeps,
  input: Parameters<typeof cancelIn>[2] & { by: IssueId },
): Promise<Result<Recorded, IssueWriteError | SupersedeRefused | PortError>> {
  return deps.uow.run<Recorded, IssueWriteError | SupersedeRefused>(async (stores) => {
    await stores.capacity.lock()
    const cancelled = await cancelIn(stores.work, deps, input)
    // A closed Issue refuses the cancel: its dependents are `supersede`'s to move.
    if (!cancelled.ok || cancelled.value.event.result === 'refused') return cancelled
    const superseded = await supersedeIn(stores, deps, {
      issue: input.issueId,
      by: input.by,
      reason: input.reason.slice(0, 500),
      actor: input.actor,
    })
    return superseded.ok ? cancelled : err({ kind: 'supersede_refused', error: superseded.error })
  })
}

export interface Cascade {
  cancelled: IssueId[]
  /** a lead had started these: they are left, and what waits behind them with them */
  refused: { issue: IssueId; state: string }[]
}

/**
 * `issue cancel --cascade`: cancels the head (one closed without shipping stays as it is) and, in the same transaction,
 * every Issue that needs it, transitively, that no lead has started, each with the reason `cascade of <head>`. The walk
 * goes on through an Issue that closed without shipping and stops at a started or a shipped one. A repeat of the call
 * lists what the first one cancelled.
 */
export function cancelCascade(
  deps: PlanningDeps,
  input: Omit<Parameters<typeof cancelIn>[2], 'shippedElsewhere' | 'call'> & { call?: string | undefined },
): Promise<Result<Recorded & { cascade?: Cascade }, IssueWriteError | PortError>> {
  const call = input.call ?? deps.ids.next('call')
  const head = input.issueId
  return deps.uow.run<Recorded & { cascade?: Cascade }, IssueWriteError>(async (stores) => {
    await stores.capacity.lock()
    const history = await stores.work.history(head)
    if (!history) return err({ kind: 'unknown_issue', issueId: head })
    const wasClosed = replay(head, history).state === 'closed'
    if (wasClosed) {
      const closure = (await stores.reads.closuresOf([head])).get(head)
      if (closure && PLAN_SHIPPED_OUTCOMES.includes(closure.outcome)) {
        return err({
          kind: 'filing_refused',
          detail: `Issue ${issueNumber(head)} closed ${closure.outcome}: it shipped, so nothing behind it is cancelled`,
        })
      }
    }
    const recorded = await cancelIn(stores.work, deps, { ...input, call })
    if (!recorded.ok) return recorded
    if (!wasClosed && recorded.value.event.result === 'refused') return recorded

    const edges = await stores.planning.edges()
    const cascade: Cascade = { cancelled: [], refused: [] }
    const seen = new Set<IssueId>([head])
    const walk = [head]
    for (let at = walk.shift(); at; at = walk.shift()) {
      for (const edge of edges) {
        if (edge.after !== at || edge.kind !== 'needs' || edge.satisfied || seen.has(edge.issue)) continue
        const id = edge.issue
        seen.add(id)
        const events = await stores.work.history(id)
        if (!events) continue
        const dependent = replay(id, events)
        const eventKey = key('cancelled', id, 'cascade', head, call)
        if (dependent.state === 'closed') {
          if (await stores.work.eventByKey(eventKey)) cascade.cancelled.push(id)
          const closure = (await stores.reads.closuresOf([id])).get(id)
          if (closure && !PLAN_SHIPPED_OUTCOMES.includes(closure.outcome)) walk.push(id)
          continue
        }
        if (!(UNSTARTED_ISSUE_STATES as readonly string[]).includes(dependent.state) || dependent.attempt > 0) {
          cascade.refused.push({ issue: id, state: dependent.state })
          continue
        }
        const cancelled = await recordIn(stores.work, deps, {
          issueId: id,
          key: eventKey,
          event: {
            kind: 'cancelled',
            payload: { reason: `cascade of ${head}`, ...(input.filer ? { filer: input.filer } : {}) },
            actor: input.actor,
          },
        })
        if (!cancelled.ok) return cancelled
        cascade.cancelled.push(id)
        walk.push(id)
      }
    }
    if (!wasClosed || recorded.value.result === 'replayed') return ok({ ...recorded.value, cascade })
    // The head was closed before this call: its own cancel changed nothing, which is no refusal of the cascade.
    const detail = `Issue ${issueNumber(head)} was closed already: only what needs it is cancelled`
    return ok({ ...recorded.value, result: 'ignored', event: { ...recorded.value.event, detail }, cascade })
  })
}

export interface PrioInput {
  issue: IssueId
  value: number
  /** a repeated key records nothing again */
  key: Key
  /** who set it, recorded as free text: the owner (the default), the orchestrator, a member or the plan steward */
  actor?: RemovingActor | undefined
}

/**
 * The owner's `prio` of an Issue: higher runs first within its plan rank, and nothing but this verb, a plan row's `prio` at filing and the plan steward (only raising an Issue no lead has started, never above the head it frees from) sets it. The newest by
 * time wins; the same key again is a replay.
 */
export async function setPrio(
  deps: PlanningDeps,
  input: PrioInput,
): Promise<Result<{ recorded: boolean }, PlanningError | PortError>> {
  return deps.uow.run(async ({ planning, reads }) => {
    const states = await reads.statesOf([input.issue])
    const state = states.get(input.issue)
    if (!state) return err<PlanningError>({ kind: 'unknown_issue', issue: input.issue })
    if (state === 'closed') return err<PlanningError>({ kind: 'issue_closed', issue: input.issue })
    const recorded = await planning.recordPrio({
      key: input.key,
      issue: input.issue,
      value: input.value,
      actor: input.actor ?? 'owner',
      at: deps.clock.now(),
    })
    return ok({ recorded })
  })
}
