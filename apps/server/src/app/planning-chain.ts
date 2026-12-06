import {
  type IssueKind,
  type IssueSize,
  LEAD_ACTIVE_ISSUE_STATES,
  OPEN_ISSUE_STATES,
  UNSTARTED_ISSUE_STATES,
} from '@software-factory/contract'
import { cycleThrough, type Edge, type EdgeSource } from '../domains/planning/chain.ts'
import type { Actor, CollabActor, OwnerActor } from '../kernel/events.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { type Key, key } from '../kernel/keys.ts'
import { err, ok, type Result, type PortError } from '../kernel/result.ts'
import { type IssueWriteError, recordIn } from './issues.ts'
import type { PlanningDeps, PlanningError, PlanningStores } from './planning-deps.ts'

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

/** The chain as it stands: the stored edges, and the dependency waits of leads (an Issue waits for others to close). */
async function chainOf({ planning, reads }: PlanningStores): Promise<Edge[]> {
  const waits = await reads.dependencyWaits()
  return [
    ...(await planning.edges()),
    ...waits.flatMap((wait) => wait.after.map((after) => ({ issue: wait.issue, after, satisfied: false }))),
  ]
}

/**
 * Adds the edges `issue -> after`: each blocker must exist and be open, and none may close a cycle through the open
 * edges or the leads' dependency waits. Refuses the whole set otherwise (nothing is stored).
 */
export async function addEdges(
  stores: PlanningStores,
  deps: PlanningDeps,
  issue: IssueId,
  after: readonly IssueId[],
  provenance: { actor: Actor; source?: EdgeSource | undefined; inferredBy?: string | undefined },
): Promise<Result<number, PlanningError>> {
  if (after.length === 0) return ok(0)
  const states = await stores.reads.statesOf([issue, ...after])
  if (!states.has(issue)) return err({ kind: 'unknown_issue', issue })
  const edges = await chainOf(stores)
  let added = 0
  for (const blocker of new Set(after)) {
    const state = states.get(blocker)
    if (!state) return err({ kind: 'unknown_issue', issue: blocker })
    if (state === 'closed') return err({ kind: 'issue_closed', issue: blocker })
    const path = cycleThrough(edges, issue, blocker)
    if (path) return err({ kind: 'cycle', path: [issue, ...path] })
    edges.push({ issue, after: blocker, satisfied: false })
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
    /** who inferred the edges and why, kept on each edge and named in the queue order; absent when they were stated */
    inferredBy?: string | undefined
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
            inferredBy: input.inferredBy,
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
    inferredBy?: string | undefined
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
      actor: input.actor ?? (input.inferredBy ? 'factory' : 'owner'),
      source: input.inferredBy ? undefined : 'verb',
      inferredBy: input.inferredBy,
    })
    return edges.ok ? ok({ edges: edges.value }) : edges
  })
}

const UNAFTER_STATES: readonly string[] = OPEN_ISSUE_STATES

/**
 * Removes the stored edges `issue -> after` (from `plan after`, `issue new --after` or a settle). Refuses the whole set (nothing is removed) when one is not a stored,
 * unsatisfied edge: a lead's own `deferred` wait is its event, not an edge. The removal is noted on the Issue, by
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
      const held = stored.some((edge) => edge.issue === input.issue && edge.after === after && !edge.satisfied)
      if (!held) return err<PlanningError>({ kind: 'unknown_edge', issue: input.issue, after })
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

/**
 * Takes back one edge the factory added (`inferredBy` set: never one the owner or a filer stated, which is refused as
 * `unknown_edge` here). What the edge carried and the reason go to `queue_edge_removals` when the edge is dropped, and the
 * Issue notes the removal and its reason. Only a queued Issue's edge is taken back.
 */
export async function removeInferredEdge(
  deps: PlanningDeps,
  input: { issue: IssueId; after: IssueId; kind: 'disjoint' | 'owner_wait'; reason: string },
): Promise<Result<{ removed: boolean }, PlanningError | PortError>> {
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const open = (await stores.reads.open()).find((row) => row.id === input.issue)
    if (open?.state !== 'queued') {
      return err<PlanningError>({
        kind: 'wrong_state',
        issue: input.issue,
        detail: `Issue ${issueNumber(input.issue)} is ${open?.state ?? 'not open'}: only a queued Issue's edge is taken back`,
      })
    }
    const stored = (await stores.planning.edges()).find(
      (edge) => edge.issue === input.issue && edge.after === input.after && !edge.satisfied,
    )
    if (!stored?.inferredBy) return err<PlanningError>({ kind: 'unknown_edge', issue: input.issue, after: input.after })
    const at = deps.clock.now()
    const removed = await stores.planning.logEdgeRemoval({ ...input, at })
    if (!removed) return err<PlanningError>({ kind: 'unknown_edge', issue: input.issue, after: input.after })
    const noted = await recordIn(stores.work, deps, {
      issueId: input.issue,
      key: key('unafter', deps.ids.next('unafter')),
      event: {
        kind: 'noted',
        payload: {
          text: `the planning pass took back the edge after Issue ${issueNumber(input.after)} (${stored.inferredBy}): ${input.reason}`,
        },
        actor: 'factory',
      },
    })
    if (!noted.ok) return err(lift(noted.error))
    return ok({ removed })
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
 * The owner's `prio` of an Issue: higher runs first within its class, and nothing but this verb, a plan row's `prio` at filing and the plan steward (only raising an Issue no lead has started, never above the head it frees from) sets it. The newest by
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
