import { isDeepStrictEqual } from 'node:util'
import { notBeforeMs, UNSTARTED_ISSUE_STATES } from '@software-factory/contract'
import { type Gate, type PlanRowFile, type RowEdge, rowEdges } from '@software-factory/contract/plan-folder'
import { cycleThrough, type EdgeSource, holds, missingIssueTarget } from '../domains/planning/chain.ts'
import type { PlanRowRecord } from '../domains/planning/plan-tables.ts'
import { fullRef } from '../domains/planning/plan.ts'
import type { StoredProject } from '../domains/planning/sync.ts'
import { replay } from '../domains/work/machine.ts'
import { planActor } from '../kernel/events.ts'
import { type IssueId, issueId, issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { nameFrom } from '../kernel/name.ts'
import { factsChangeHead } from '../kernel/row-facts.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { factsOf, sheetText } from '../kernel/sheet.ts'
import { amendFromPlan } from './issue-amend.ts'
import { type PlanView, planViews, rowIssues } from './planning-row-states.ts'
import { servedPlans, splitsOf } from './served-plans.ts'
import { recordIn } from './issues.ts'
import type { PlanningStores } from './planning-deps.ts'
import { resolveSeat } from './seat.ts'
import type { SyncDeps } from './planning-sync.ts'

/**
 * What a planning commit does to the Issues its rows were filed as: an edited row file amends its Issue while no lead has
 * started it, a deleted one cancels it, and only the edge lines that changed write edge events, so a verb's later word on
 * an edge stays. Run inside the transaction that stores the new blobs: the difference exists only there.
 */

/** One row file a sync saw change; `next` is null when the file is gone. */
export interface RowChange {
  project: StoredProject
  /** the commit the folder was read at */
  commit: string
  previous: PlanRowRecord
  next: PlanRowRecord | null
}

/** One wait a row states: `ref` is a key, `project:key` or `'#<n>'`. */
export type RowWait = RowEdge

/** What a ref names now: an Issue, or a pending target with why it has none. */
type Resolved = { issue: IssueId } | { pending: string; reason: string }

interface At {
  issue: IssueId
  source: EdgeSource
  actor: string
  at: Date
}

/** `#<n>`, or the row `ref` names among `rows` (every row of every plan by `project:key`, null: no Issue yet). */
async function resolver(
  stores: Pick<PlanningStores, 'reads'>,
  project: StoredProject,
  rows: ReadonlyMap<string, IssueId | null>,
  refs: readonly string[],
): Promise<(ref: string) => Resolved> {
  const numbers = refs.flatMap((ref) => (ref.startsWith('#') ? [issueId(Number(ref.slice(1)))] : []))
  const states = await stores.reads.statesOf(numbers)
  return (ref) => {
    if (ref.startsWith('#')) {
      const n = Number(ref.slice(1))
      return states.has(issueId(n))
        ? { issue: issueId(n) }
        : { pending: missingIssueTarget(n), reason: `Issue ${n} does not exist` }
    }
    const full = fullRef(project, ref)
    const id = rows.get(full)
    if (id) return { issue: id }
    return { pending: full, reason: rows.has(full) ? `row ${full} has no Issue yet` : `no plan names row ${full}` }
  }
}

/** Holds `issue` for one wait: an edge, or a pending edge while its target has no Issue. The warning when it would close a cycle. */
async function addWait(
  stores: Pick<PlanningStores, 'planning'>,
  on: At,
  wait: Pick<RowEdge, 'kind' | 'days'>,
  to: Resolved,
  reason: string,
): Promise<string | null> {
  const { issue, source, actor, at } = on
  const { kind, days } = wait
  if (!('issue' in to)) {
    const pending = { issue, target: to.pending, kind, days, source, reason: to.reason }
    await stores.planning.recordPendingEdge({ ...pending, op: 'added', actor, at })
    return null
  }
  if (holds({ kind })) {
    const path = cycleThrough(await stores.planning.edges(), issue, to.issue)
    if (path) {
      const names = [issue, ...path].map((id) => `Issue ${issueNumber(id)}`).join(' -> ')
      return `${reason}: the edge would close a cycle: ${names}`
    }
  }
  await stores.planning.addEdge({ issue, after: to.issue, key: '', at, kind, days, source, actor, reason })
  return null
}

/** Takes one wait back, pending or stored; a `needs` edge a verb relaxed to `after` goes with the line that wrote it. */
async function removeWait(
  stores: Pick<PlanningStores, 'planning'>,
  on: At,
  wait: Pick<RowEdge, 'kind' | 'days'>,
  target: { issue: IssueId | null; pending: string },
  reason: string,
): Promise<void> {
  const { issue, source, actor, at } = on
  const { kind, days } = wait
  const pending = { issue, target: target.pending, kind, days, source, reason }
  await stores.planning.recordPendingEdge({ ...pending, op: 'removed', actor, at })
  const after = target.issue
  if (after === null) return
  const edge = { issue, after, at, actor, reason, source }
  if (await stores.planning.removeEdge({ ...edge, kind })) return
  if (kind !== 'needs') return
  const history = await stores.planning.edgeEvents(issue)
  const last = history.findLast((e) => e.target === after && e.kind === 'needs')
  if (last?.op === 'relaxed') await stores.planning.removeEdge({ ...edge, kind: 'after' })
}

/** What an owner gate written after its date gets: the sweep's one day, so he is asked before the default is taken. */
const LATE_GATE_MS = 24 * 60 * 60_000

const dueFrom = (due: Date | null, at: Date): Date | null =>
  due && due.getTime() <= at.getTime() ? new Date(at.getTime() + LATE_GATE_MS) : due

const gateRow = (gate: Gate) => {
  const base = { defaultAnswer: null, due: null }
  if ('date' in gate) return { ...base, kind: 'date' as const, ref: gate.date }
  if ('release' in gate) return { ...base, kind: 'release' as const, ref: gate.release }
  if ('pr' in gate) return { ...base, kind: 'pr' as const, ref: gate.pr }
  const due = gate.by === undefined ? null : new Date(notBeforeMs(gate.by))
  const { owner: ref, default: defaultAnswer = null, answers } = gate
  return { kind: 'owner' as const, ref, defaultAnswer, due, answers }
}

/**
 * The waits and gates a row file states, written on its Issue: each `after`, `needs`, `follows` and `supersedes` as an
 * edge to the Issue its target names, or, where the target has no Issue yet (a row not filed, a row nobody names, an Issue
 * number that names none), as a pending edge that holds the Issue until it resolves (fail closed); each gate as a gate
 * row. Every write is keyed by its edge or gate, so a replay writes nothing twice. Returns what could not be written.
 */
export async function writeRowWaits(
  stores: Pick<PlanningStores, 'planning' | 'reads'>,
  input: At & {
    project: StoredProject
    waits: readonly RowWait[]
    gates: readonly Gate[]
    rows: ReadonlyMap<string, IssueId | null>
  },
): Promise<string[]> {
  const { project, waits, gates, rows, ...on } = input
  const resolve = await resolver(
    stores,
    project,
    rows,
    waits.map((w) => w.ref),
  )
  const warnings: string[] = []
  for (const wait of waits) {
    const warning = await addWait(stores, on, wait, resolve(wait.ref), `plan row ${wait.ref}`)
    if (warning) warnings.push(warning)
  }
  for (const gate of gates) {
    const row = gateRow(gate)
    await stores.planning.saveGate({
      ...row,
      due: dueFrom(row.due, on.at),
      issue: on.issue,
      source: on.source,
      createdAt: on.at,
    })
  }
  return warnings
}

type Head = Partial<PlanRowFile>
const headOf = (row: PlanRowRecord): Head => row.head ?? {}
const factsIn = (row: PlanRowRecord) => (row.facts ?? {}) as Record<string, unknown>

/** A row's waits with each ref written one way, so `x` and `project:x` are one line. */
const waitsIn = (project: StoredProject, row: PlanRowRecord): RowWait[] =>
  rowEdges(headOf(row)).map((w) => ({ ...w, ref: w.ref.startsWith('#') ? w.ref : fullRef(project, w.ref) }))

/** The entries of `from` that `other` does not hold. */
const missing = <T>(from: readonly T[], other: readonly T[]): T[] =>
  from.filter((one) => !other.some((two) => isDeepStrictEqual(one, two)))

interface Edit {
  /** the row's new `name:`; null: unchanged */
  name: string | null
  title: string | null
  seat: boolean
  facts: { name: string; value: string }[]
  /** the names of facts the file dropped */
  dropped: string[]
  removed: RowWait[]
  added: RowWait[]
  gatesRemoved: Gate[]
  gatesAdded: Gate[]
  /** the gate the file gave the Issue; undefined when it gave none */
  checkpoint: 'gate' | undefined
  /** the file took the gate off: named, never carried over, the Issue keeps the gate it was filed with */
  checkpointLowered: boolean
}

/** A row's checkpoint as its Issue carries it: `gate`, or none (a `spec` row is read as none). */
const gateOf = (head: Head): 'gate' | null => (head.checkpoint === 'gate' ? 'gate' : null)

/** What the file says differently now. Only a changed line is a change: an untouched one never speaks again. */
function editOf(project: StoredProject, previous: PlanRowRecord, next: PlanRowRecord): Edit {
  const before = headOf(previous)
  const after = headOf(next)
  const old = factsIn(previous)
  const now = factsIn(next)
  const changed = Object.keys(now).filter((name) => !isDeepStrictEqual(old[name], now[name]))
  const was = waitsIn(project, previous)
  const is = waitsIn(project, next)
  return {
    title: before.title === after.title ? null : (after.title ?? next.key),
    // a removed `name:` leaves the Issue the name it has
    name: before.name === after.name || !after.name ? null : nameFrom(after.name, project.name) || null,
    seat: !isDeepStrictEqual(before.seat, after.seat),
    facts: factsOf(Object.fromEntries(changed.map((name) => [name, now[name]]))),
    dropped: Object.keys(old).filter((name) => !(name in now)),
    removed: missing(was, is),
    added: missing(is, was),
    gatesRemoved: missing(before.gates ?? [], after.gates ?? []),
    gatesAdded: missing(after.gates ?? [], before.gates ?? []),
    checkpoint: gateOf(before) === null && gateOf(after) === 'gate' ? 'gate' : undefined,
    checkpointLowered: gateOf(before) === 'gate' && gateOf(after) === null,
  }
}

/** Every row of every plan with its Issue, as the pass reads it, and every filed row, the ones whose file is gone too. */
async function rowsNow(stores: PlanningStores, at: Date) {
  const named = rowIssues(await planViews(stores, at))
  const filed = await stores.planning.filedRows()
  const folder = await stores.planning.planRows()
  const projects = await stores.planning.projects()
  return { named, filed, splits: splitsOf(projects, folder, await servedPlans(stores.planning)) }
}

type Now = Awaited<ReturnType<typeof rowsNow>>

/** The Issue of a filed row while it is open, and whether no lead has started it yet. */
async function openIssue(stores: PlanningStores, issue: IssueId | undefined) {
  if (!issue) return null
  const history = await stores.work.history(issue)
  if (!history) return null
  const replayed = replay(issue, history)
  const { state, attempt } = replayed
  if (state === 'closed') return null
  const unstarted = attempt === 0 && (UNSTARTED_ISSUE_STATES as readonly string[]).includes(state)
  return { issue, unstarted, gated: replayed.checkpoint === 'gate' }
}

/**
 * Gives the Issue of a filed row the gate its row file already carries, while no lead has started it. A row stored with
 * `checkpoint: gate` before `edited` carried it is never a change again, so this reads the rows as they stand. Keyed by
 * the commit that stored the gate, as `edited` keys it, so a replayed pass records nothing twice.
 */
export async function reconcileGates(
  stores: PlanningStores,
  deps: SyncDeps,
  views: readonly PlanView[],
): Promise<Result<void, PortError>> {
  for (const view of views) {
    for (const status of view.rows) {
      const served = view.written.find((w) => w.row.key === status.key)
      if (served?.row.checkpoint !== 'gate' || served.plan === null || served.error !== null) continue
      const open = await openIssue(stores, status.issue ?? undefined)
      if (!open?.unstarted || open.gated) continue
      const stored = await stores.planning.planRows(view.project, served.plan)
      const commit = stored.find((r) => r.key === status.key)?.commit ?? 'unknown'
      const amended = await amendFromPlan(stores.work, deps, {
        issueId: open.issue,
        key: key('plan', view.project, status.key, 'checkpoint', commit),
        actor: planActor(commit),
        reason: `plan row ${status.key} changed in ${commit}`,
        set: [],
        checkpoint: 'gate',
      })
      if (!amended.ok) return err(portError('refused', JSON.stringify(amended.error)))
    }
  }
  return ok(undefined)
}

/** What one change adds once every change of the sync has taken its waits back: a swapped pair is no cycle. */
type Later = () => Promise<string[]>

interface Outcome {
  warnings: string[]
  later?: Later
}

/** A write that did not land (another writer, a role table that cannot be read) fails the sync: the next one sees it again. */
const retry = (what: string, error: unknown) => err(portError('timeout', `${what}: ${JSON.stringify(error)}`))

async function edited(
  stores: PlanningStores,
  deps: SyncDeps,
  change: RowChange & { next: PlanRowRecord },
  now: Now,
): Promise<Result<Outcome, PortError>> {
  const { project, commit, previous, next } = change
  const ref = `${project.name}:${next.key}`
  const open = await openIssue(stores, now.filed.get(ref))
  if (!open) return ok({ warnings: [] })
  const edit = editOf(project, previous, next)
  const waits = edit.removed.length + edit.added.length + edit.gatesRemoved.length + edit.gatesAdded.length
  const actor = planActor(commit)
  // a name holds nothing back, so it reaches a started Issue too
  if (edit.name !== null) {
    const named = await recordIn(stores.work, deps, {
      issueId: open.issue,
      key: key('plan', project.name, next.key, 'named', commit),
      event: { kind: 'named', payload: { name: edit.name }, actor },
    })
    if (!named.ok) return retry(`${ref}: name`, named.error)
  }
  if (!open.unstarted) {
    // the changed facts reach a started lead as a note (`resendFacts`)
    const ignored = [
      ...(waits > 0 ? ['waits'] : []),
      ...(edit.seat ? ['seat'] : []),
      ...(edit.checkpoint !== undefined || edit.checkpointLowered ? ['checkpoint'] : []),
    ]
    return ok({
      warnings:
        ignored.length > 0
          ? [`${ref}: its lead has started, so the changed ${ignored.join(' and ')} of ${open.issue} are ignored`]
          : [],
    })
  }
  const warnings: string[] = []
  const reason = `plan row ${next.key} changed in ${commit}`
  if (edit.checkpointLowered && open.gated) {
    warnings.push(
      `${ref}: the gate was taken off in ${commit}, not carried over: ${open.issue} keeps the gate it was filed with`,
    )
  }
  if (edit.title !== null || edit.facts.length > 0 || edit.dropped.length > 0 || edit.checkpoint !== undefined) {
    const amended = await amendFromPlan(stores.work, deps, {
      issueId: open.issue,
      key: key('plan', project.name, next.key, 'amended', commit),
      actor,
      reason,
      title: edit.title ?? undefined,
      set: [...edit.facts, ...edit.dropped.map((name) => ({ name, value: '' }))],
      planNote: edit.facts.length > 0 ? sheetText({ body: factsChangeHead(next.key), facts: edit.facts }) : undefined,
      checkpoint: edit.checkpoint,
    })
    if (!amended.ok) return retry(`${ref}: amend`, amended.error)
  }
  if (edit.seat) {
    const seated = await reseat(stores, deps, { change, issue: open.issue, ref })
    if (!seated.ok) return seated
    warnings.push(...seated.value)
  }
  const on = { issue: open.issue, source: `file:${commit}` as const, actor, at: deps.clock.now() }
  const resolve = await resolver(
    stores,
    project,
    now.named,
    edit.removed.map((w) => w.ref),
  )
  for (const wait of edit.removed) {
    const to = resolve(wait.ref)
    // a row deleted in the same commit is named by no plan, but its Issue is still the edge's target
    const target = 'issue' in to ? to.issue : (now.filed.get(wait.ref) ?? null)
    const pending = wait.ref.startsWith('#') ? missingIssueTarget(Number(wait.ref.slice(1))) : wait.ref
    await removeWait(stores, on, wait, { issue: target, pending }, reason)
  }
  for (const gate of edit.gatesRemoved) {
    const { kind, ref: of } = gateRow(gate)
    // the same owner question with new terms is restated in place when added, so an answer it was given stays
    if (kind === 'owner' && edit.gatesAdded.some((added) => 'owner' in added && added.owner === of)) continue
    await stores.planning.removeGate({ issue: open.issue, kind, ref: of })
  }
  // a wait on a replaced row is a wait on each row that replaced it
  const added = edit.added.flatMap((wait) =>
    (now.splits.get(wait.ref) ?? [wait.ref]).map((to) => ({ ...wait, ref: to })),
  )
  const later = () => writeRowWaits(stores, { ...on, project, waits: added, gates: edit.gatesAdded, rows: now.named })
  return ok({ warnings, later })
}

async function reseat(
  stores: PlanningStores,
  deps: SyncDeps,
  input: { change: RowChange & { next: PlanRowRecord }; issue: IssueId; ref: string },
): Promise<Result<string[], PortError>> {
  const { change, issue, ref } = input
  // a row that drops its seat goes back to the table's lead row
  const seat = await resolveSeat(deps.roles, headOf(change.next).seat ?? { role: 'lead' })
  if (!seat.ok) {
    // a role table that cannot be read is retried; a role it does not have is the row's fault and only warns
    if (seat.error.kind !== 'seat_refused') return retry(`${ref}: seat`, seat.error)
    return ok([`${ref}: the seat is not changed: ${seat.error.detail}`])
  }
  const recorded = await recordIn(stores.work, deps, {
    issueId: issue,
    key: key('plan', change.project.name, change.next.key, 'seated', change.commit),
    event: { kind: 'seated', payload: seat.value.seat, actor: planActor(change.commit) },
  })
  return recorded.ok ? ok([]) : retry(`${ref}: seat`, recorded.error)
}

/**
 * Whatever waits for a row that was split waits for every row that replaced it. The wait for the old Issue goes only when
 * the factory cancels it (`dropOld`): one its lead still works on stays waited for too.
 */
async function moveDependents(
  stores: PlanningStores,
  deps: SyncDeps,
  input: { change: RowChange; now: Now; successors: readonly string[]; dropOld: boolean },
): Promise<string[]> {
  const { change, now, successors, dropOld } = input
  const { project, commit, previous } = change
  const ref = `${project.name}:${previous.key}`
  const old = now.filed.get(ref)
  const waiting = [
    ...(await stores.planning.edges())
      .filter((e) => e.after === old && !e.satisfied && holds(e))
      .map((e) => ({ issue: e.issue, kind: e.kind ?? ('after' as const), days: e.days ?? null, stored: true })),
    ...(await stores.planning.pendingEdges())
      .filter((e) => e.target === ref && holds(e))
      .map((e) => ({ issue: e.issue, kind: e.kind, days: e.days, stored: false })),
  ]
  if (waiting.length === 0) return []
  const states = await stores.reads.statesOf(waiting.map((w) => w.issue))
  const resolve = await resolver(stores, project, now.named, successors)
  const reason = `plan row ${ref} split into ${successors.join(', ')}`
  const warnings: string[] = []
  for (const wait of waiting) {
    if (states.get(wait.issue) !== 'open') continue
    const on = { issue: wait.issue, source: `file:${commit}` as const, actor: planActor(commit), at: deps.clock.now() }
    let held = true
    for (const successor of successors) {
      const to = resolve(successor)
      if ('issue' in to && to.issue === wait.issue) continue
      const warning = await addWait(stores, on, wait, to, reason)
      if (warning) {
        warnings.push(warning)
        held = false
      }
    }
    if (held && (dropOld || !wait.stored)) {
      await removeWait(stores, on, wait, { issue: wait.stored ? (old ?? null) : null, pending: ref }, reason)
    }
  }
  return warnings
}

async function deleted(
  stores: PlanningStores,
  deps: SyncDeps,
  change: RowChange,
  now: Now,
): Promise<Result<string[], PortError>> {
  const { project, commit, previous } = change
  const ref = `${project.name}:${previous.key}`
  const open = await openIssue(stores, now.filed.get(ref))
  const successors = now.splits.get(ref) ?? []
  const warnings =
    successors.length > 0
      ? await moveDependents(stores, deps, { change, now, successors, dropOld: open?.unstarted ?? true })
      : []
  if (!open) return ok(warnings)
  const recorded = await recordIn(stores.work, deps, {
    issueId: open.issue,
    key: key('plan', project.name, previous.key, 'removed', commit),
    event: open.unstarted
      ? { kind: 'cancelled', payload: { reason: 'removed from plan' }, actor: 'factory' }
      : {
          kind: 'noted',
          payload: {
            text: `Plan row ${previous.key} is removed from the plan (commit ${commit}). This Issue is started, so the factory leaves it running: finish it, or close it if the work is no longer wanted.`,
          },
          actor: 'factory',
        },
  })
  return recorded.ok ? ok(warnings) : retry(`${ref}: removed`, recorded.error)
}

/**
 * Applies what a sync saw: every taken-back wait first, then the deletions and splits, then the added waits, so a row's
 * own changed line has the last word and no new edge is checked against one the same commit drops. Returns the warnings.
 */
export async function applyRowChanges(
  stores: PlanningStores,
  deps: SyncDeps,
  changes: readonly RowChange[],
): Promise<Result<string[], PortError>> {
  if (changes.length === 0) return ok([])
  const now = await rowsNow(stores, deps.clock.now())
  const warnings: string[] = []
  const later: Later[] = []
  for (const change of changes) {
    const { next } = change
    if (!next) continue
    const outcome = await edited(stores, deps, { ...change, next }, now)
    if (!outcome.ok) return outcome
    warnings.push(...outcome.value.warnings)
    if (outcome.value.later) later.push(outcome.value.later)
  }
  for (const change of changes) {
    if (change.next) continue
    const removed = await deleted(stores, deps, change, now)
    if (!removed.ok) return removed
    warnings.push(...removed.value)
  }
  for (const add of later) warnings.push(...(await add()))
  return ok(warnings)
}
