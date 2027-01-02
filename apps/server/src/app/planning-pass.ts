import {
  type Closure,
  closedText,
  cycleThrough,
  type Edge,
  holds,
  judgeEdges,
  type PendingEdge,
  releaseAtOf,
} from '../domains/planning/chain.ts'
import type { GateKind } from '../domains/planning/gates.ts'
import { PLAN_SHIPPED_OUTCOMES } from '@software-factory/contract'
import { type PlanRowFile, rowEdges } from '@software-factory/contract/plan-folder'
import {
  changedFactsSheet,
  factsHead,
  factsNotesOf,
  fileOrder,
  rowSheet,
  filable,
  type PlanRow,
} from '../domains/planning/plan.ts'
import { planStatus } from '../domains/planning/slate.ts'
import { repoTextOf, type StoredProject } from '../domains/planning/sync.ts'
import { type IssueId, issueId, issueNumber } from '../kernel/ids.ts'
import { storedRef } from '../kernel/row-facts.ts'
import { key } from '../kernel/keys.ts'
import { nameFrom } from '../kernel/name.ts'
import { landedFor } from '../kernel/plan-together.ts'
import { sheetText } from '../kernel/sheet.ts'
import { throwIfStopping } from '../kernel/pass-stop.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { fileIn, recordIn, type WriteDeps } from './issues.ts'
import type { DependencyWait } from '../domains/planning/ports.ts'
import type { PlanningDeps, PlanningStores } from './planning-deps.ts'
import { laterPlansOf } from './plan-later.ts'
import { plansTogether } from './plan-together.ts'
import { checkGates } from './planning-gates.ts'
import { reconcileGates, writeRowWaits } from './planning-rows.ts'
import { namedIssues, type PlanView, planViews, rowIssues } from './planning-row-states.ts'
import { resolveSeat } from './seat.ts'
import { type SyncDeps, type SyncResult, syncProjects } from './planning-sync.ts'
import { namedChange } from '../read/short-name.ts'

export interface Filed {
  project: string
  row: string
  issue: IssueId
}

/**
 * Files one row as an Issue, if it is still filable in this transaction (decided again, so a replayed pass or a row
 * another pass filed meanwhile files nothing twice): `filed` with the row's key, the row's facts as the first note its
 * lead reads, and the row's Issue recorded. The row is filed with its edges stated (its `after` rows are all closed, so none is open) and left `settling`: the triage loop takes its size and settles it.
 */
async function fileRow(
  stores: PlanningStores,
  deps: SyncDeps,
  at: { project: string; row: string },
): Promise<Result<Filed | null, PortError>> {
  // the slate's verbs append under this lock, so a plan shelved or closed meanwhile is seen
  await stores.capacity.lock()
  const views = await planViews(stores, deps.clock.now())
  const status = views.flatMap((v) => v.rows).find((s) => s.project === at.project && s.key === at.row)
  if (status?.state !== 'filable' || status.target === null) return ok(null)
  const projects = await stores.planning.projects()
  const source = projects.find((p) => p.name === status.project)
  const served = views.find((v) => v.project === status.project)?.written.find((w) => w.row.key === status.key)
  const target = projects.find((p) => p.name === status.target)
  if (!source || !served || !target) return ok(null)
  const { file } = served
  if (!file) return fileFor(stores, deps, { source: source.name, row: served.row, plan: served.plan, target })
  const filed = await fileFor(stores, deps, {
    source: source.name,
    row: rowOfFile(served.row.key, file),
    plan: served.plan,
    target,
  })
  if (!filed.ok || filed.value === null) return filed
  const stored = served.plan === null ? [] : await stores.planning.planRows(source.name, served.plan)
  const commit = stored.find((r) => r.key === served.row.key)?.commit ?? 'unknown'
  await writeRowWaits(stores, {
    issue: filed.value.issue,
    project: source,
    waits: rowEdges(file),
    gates: file.gates ?? [],
    rows: rowIssues(views),
    source: `file:${commit}`,
    actor: 'factory',
    at: deps.clock.now(),
  })
  return filed
}

/** A row file as the row its Issue is filed from: its title, facts, kind, seat, repo, lane, prio and checkpoint. */
const rowOfFile = (key: string, file: PlanRowFile): PlanRow => ({
  key,
  title: file.title,
  ...(file.name ? { name: file.name } : {}),
  facts: file.facts,
  ...(file.kind ? { kind: file.kind } : {}),
  ...(file.seat ? { seat: file.seat } : {}),
  ...(file.repo ? { repo: file.repo } : {}),
  ...(file.lane ? { lane: file.lane } : {}),
  ...(file.prio !== undefined ? { prio: file.prio } : {}),
  ...(file.checkpoint ? { checkpoint: file.checkpoint } : {}),
})

/**
 * Turns the pending edges whose target has an Issue now into stored edges: the pending one is `removed` and the edge to
 * the Issue `added`, with the same kind, days and source. A holding edge that would close a cycle stays pending and is
 * named in the errors. Only an open Issue's edges move; run under the capacity lock, as every writer of an edge. `views`
 * are from before the lock, so an edge to a row whose Issue is another one by now stays pending for the next pass.
 */
async function resolvePendingEdges(
  stores: PlanningStores,
  now: Date,
  views: readonly PlanView[],
): Promise<{ resolved: number; errors: string[] }> {
  const pending = await stores.planning.pendingEdges()
  if (pending.length === 0) return { resolved: 0, errors: [] }
  const open = await stores.reads.statesOf(pending.map((p) => p.issue))
  const live = pending.filter((p) => open.get(p.issue) === 'open')
  if (live.length === 0) return { resolved: 0, errors: [] }
  const issues = rowIssues(views)
  const current = live.some((p) => issues.get(p.target))
    ? await namedIssues(stores.planning)
    : new Map<string, IssueId>()
  const numbered = live.flatMap((p) => {
    const n = /^issue:#([1-9][0-9]*)$/.exec(p.target)?.[1]
    return n === undefined ? [] : [issueId(Number(n))]
  })
  const known = await stores.reads.statesOf(numbered)
  const targetOf = (edge: PendingEdge): IssueId | null => {
    const n = /^issue:#([1-9][0-9]*)$/.exec(edge.target)?.[1]
    if (n !== undefined) return known.has(issueId(Number(n))) ? issueId(Number(n)) : null
    const id = issues.get(edge.target) ?? null
    return id !== null && current.get(edge.target) === id ? id : null
  }
  let resolved = 0
  const errors: string[] = []
  for (const edge of live) {
    const to = targetOf(edge)
    if (to === null) continue
    if (holds(edge)) {
      const path = cycleThrough(await stores.planning.edges(), edge.issue, to)
      if (path) {
        const names = [edge.issue, ...path].map((id) => `Issue ${issueNumber(id)}`).join(' -> ')
        errors.push(`pending edge ${edge.issue} -> ${edge.target}: it would close a cycle: ${names}`)
        continue
      }
    }
    const reason = `${edge.target} filed as ${to}`
    await stores.planning.recordPendingEdge({ ...edge, op: 'removed', actor: 'factory', reason, at: now })
    await stores.planning.addEdge({
      issue: edge.issue,
      after: to,
      key: '',
      at: now,
      kind: edge.kind,
      days: edge.days,
      source: edge.source,
      actor: 'factory',
      reason: `plan row ${edge.target}`,
    })
    resolved++
  }
  return { resolved, errors }
}

async function fileFor(
  stores: PlanningStores,
  deps: SyncDeps,
  input: { source: string; row: PlanRow; plan: string | null; target: StoredProject },
): Promise<Result<Filed | null, PortError>> {
  const { row, target, source } = input
  const plan = input.plan === null ? {} : { plan: `${source}/${input.plan}` }
  // A role that no longer resolves files nothing; the pass names the row and the field, and the next pass tries again.
  const seat = row.seat ? await resolveSeat(deps.roles, row.seat) : null
  if (seat && !seat.ok) {
    return err(
      portError('refused', 'field' in seat.error ? `${seat.error.field}: ${seat.error.detail}` : seat.error.detail),
    )
  }
  const rowKey = key('plan', source, row.key)
  const filed = await fileIn(stores.work, deps, {
    key: rowKey,
    event: {
      kind: 'filed',
      payload: {
        repo: repoTextOf(target),
        title: row.title ?? row.key,
        // a `name:` with no words once cleaned is no name: the event takes no empty string
        ...(nameFrom(row.name ?? '', target.name) ? { name: nameFrom(row.name ?? '', target.name) } : {}),
        kind: row.kind ?? 'feature',
        origin: 'factory',
        // the plan states the row's edges (`after` is what holds the row back); the triage loop settles it and takes its size
        edges: 'stated' as const,
        filer: { plan: `${source}:${row.key}` },
        ...plan,
        ...(seat?.ok ? { seat: seat.value.seat } : {}),
        ...(row.lane ? { lane: row.lane } : {}),
        ...(row.checkpoint === 'gate' ? { checkpoint: row.checkpoint } : {}),
      },
      actor: 'factory',
    },
  })
  if (!filed.ok) return err(portError('refused', JSON.stringify(filed.error)))
  const issue = filed.value.issue.id
  const noted = await recordIn(stores.work, deps, {
    issueId: issue,
    key: key('plan', source, row.key, 'facts'),
    event: { kind: 'noted', payload: { text: sheetText(rowSheet(row)), sheet: rowSheet(row) }, actor: 'factory' },
  })
  if (!noted.ok) return err(portError('refused', JSON.stringify(noted.error)))
  // The plan is the owner's file, so a row's `prio` is the owner's priority for its Issue; the key makes a replay record nothing twice.
  if (row.prio !== undefined && row.prio !== 0) {
    await stores.planning.recordPrio({
      key: key('plan', source, row.key, 'prio'),
      issue,
      value: row.prio,
      actor: 'plan',
      at: deps.clock.now(),
    })
  }
  await stores.planning.recordFiledRow({ project: source, key: row.key, issue, at: deps.clock.now(), ...plan })
  return ok({ project: source, row: row.key, issue })
}

/**
 * Tells the lead of every open Issue a plan row filed which of the row's facts changed since the notes it holds: one
 * note naming the changed facts with their new text, keyed by row and content so a replayed pass sends nothing twice.
 * A closed Issue, a row nobody filed (an adopted one) and an unchanged row get nothing.
 */
async function resendFacts(
  stores: PlanningStores,
  deps: PlanningDeps,
  views: readonly PlanView[],
): Promise<Result<number, PortError>> {
  const filed = await stores.planning.filedRows()
  const isOpen = (status: PlanView['rows'][number]) =>
    status.state === 'open' && filed.has(`${status.project}:${status.key}`)
  // no titles: the notes of an Issue filed under its row's very title are read too
  const filedTexts = await stores.reads.filedTextsOf(
    views.flatMap((view) => view.rows.flatMap((s) => (isOpen(s) && s.issue !== null ? [s.issue] : []))),
  )
  let sent = 0
  for (const view of views) {
    for (const status of view.rows) {
      if (!isOpen(status) || status.issue === null) continue
      const row = view.written.find((w) => w.row.key === status.key)?.row
      const held = filedTexts.get(status.issue)
      if (!row || !held) continue
      const texts = factsNotesOf(row.key, held.notes)
      if (!texts.some((text) => text.split('\n', 1)[0] === factsHead(row.key))) continue
      const sheet = changedFactsSheet(row, texts)
      if (sheet === null) continue
      const text = sheetText(sheet)
      // the count of notes held is part of the content: a value that returns to an earlier one is a new change
      const digest = new Bun.CryptoHasher('sha256').update(`${texts.length}\n${text}`).digest('hex').slice(0, 12)
      const noted = await recordIn(stores.work, deps, {
        issueId: status.issue,
        key: key('plan', status.project, row.key, 'facts', digest),
        event: { kind: 'noted', payload: { text, sheet }, actor: 'factory' },
      })
      if (!noted.ok) return err(portError('refused', JSON.stringify(noted.error)))
      if (noted.value.result === 'applied') sent++
    }
  }
  return ok(sent)
}

/**
 * The rows this pass files, a row after every row of the pass it waits for (`fileOrder`), and the cycles that keep rows of
 * a project filing at merge unfiled, one error each.
 */
function dueRows(views: readonly PlanView[]): { rows: { project: string; row: string }[]; cycles: string[] } {
  const rows = views.flatMap((view) =>
    filable(view.rows).map((status) => {
      const written = view.written.find((w) => w.row.key === status.key)?.row
      const waits = (written?.after ?? []).map((ref) =>
        storedRef(view.project, view.name, ref.includes(':') ? ref : `${status.project}:${ref}`),
      )
      return { ref: `${status.project}:${status.key}`, waits, at: { project: status.project, row: status.key } }
    }),
  )
  const byRef = new Map(rows.map((row) => [row.ref, row.at]))
  const cycles = new Set(
    views
      .filter((view) => view.merge)
      .flatMap((view) =>
        view.rows.flatMap((s) =>
          s.state === 'waiting' && s.reason?.startsWith('cycle: ') ? [`${view.project}: ${s.reason}`] : [],
        ),
      ),
  )
  return { rows: fileOrder(rows).flatMap((ref) => byRef.get(ref) ?? []), cycles: [...cycles] }
}

/**
 * Ends the pause of a plan that is later now, whenever it was set: nothing of the plan runs, and its promotion
 * must not bring the hold back. The fold
 * is its own guard: a plan that reads `active` gets no event, so a replayed pass appends nothing. A plan its `after`
 * plans released keeps its pause: that one is the owner's switch over live work.
 */
async function resumeLaterPlans(stores: PlanningStores, now: Date): Promise<void> {
  // the slate's verbs append under this lock
  await stores.capacity.lock()
  const later = await laterPlansOf(stores)
  if (later.size === 0) return
  for (const plan of await stores.planning.plans()) {
    if (!later.has(plan.id)) continue
    const status = planStatus(await stores.planning.planEvents(plan.id))
    if (status !== 'paused') continue
    await stores.planning.appendPlanEvent({
      plan: plan.id,
      kind: 'resumed',
      above: null,
      actor: 'factory',
      reason: `moved to later in plan.md at ${plan.commit.slice(0, 7)}`,
      at: now,
    })
  }
}

export interface PassResult {
  sync: SyncResult | null
  /** rows filed as Issues by this pass */
  filed: Filed[]
  /** chain edges whose blocker was seen closed */
  satisfied: number
  /** Issues whose wait ended without a person: every Issue they waited for closed, or the time they deferred to came */
  woken: IssueId[]
  /** gates this pass found passed: the Issue they held is a candidate again */
  gatesPassed: { issue: IssueId; kind: GateKind; ref: string }[]
  errors: string[]
}

/** How the closed blockers among `ids` closed. */
async function closuresOfClosed(
  stores: Pick<PlanningStores, 'reads'>,
  ids: readonly IssueId[],
): Promise<Map<IssueId, Closure>> {
  const states = await stores.reads.statesOf(ids)
  return stores.reads.closuresOf([...states].flatMap(([id, state]) => (state === 'closed' ? [id] : [])))
}

/**
 * How each blocker of these edges closed, and for a row of a plan released together whose change has landed, that it
 * landed: its close waits for the plan's one full run, the next row does not (`kernel/plan-together.ts`).
 */
async function releasesOf(
  stores: PlanningStores,
  edges: readonly Edge[],
): Promise<Map<IssueId, Map<IssueId, Closure>>> {
  const closures = await closuresOfClosed(
    stores,
    edges.map((e) => e.after),
  )
  const plans = await plansTogether(stores)
  return new Map(
    [...Map.groupBy(edges, (e) => e.issue)].map(([issue, own]) => [
      issue,
      new Map(
        own.flatMap(({ after }) => {
          const closure = closures.get(after)
          if (closure) return [[after, closure] as const]
          const at = landedFor(plans, { issue, after })
          return at ? [[after, { outcome: 'done', reason: null, at }] as const] : []
        }),
      ),
    ]),
  )
}

/**
 * Applies the closes seen to the open edges, once each (`judgeEdges`): an edge whose blocker closed in an outcome its
 * kind accepts is marked satisfied; a `needs` edge whose blocker closed without shipping is marked broken and holds its
 * Issue. A release by a close that did not ship is noted on the dependent (`noteUnshippedBlockers`). Returns how many
 * edges were satisfied.
 */
export async function satisfyEdges(stores: PlanningStores, deps: WriteDeps): Promise<Result<number, PortError>> {
  const now = deps.clock.now()
  const open = (await stores.planning.edges()).filter((e) => !e.satisfied && holds(e))
  if (open.length === 0) return ok(0)
  const releases = await releasesOf(stores, open)
  const verdicts = [...Map.groupBy(open, (e) => e.issue)].map(([issue, own]) =>
    judgeEdges(own, releases.get(issue) ?? new Map(), now),
  )
  const verdict = { release: verdicts.flatMap((v) => v.release), broken: verdicts.flatMap((v) => v.broken) }
  const closures = new Map([...releases.values()].flatMap((own) => [...own]))
  await stores.planning.markSatisfied(verdict.release, now)
  for (const { edge, reason } of verdict.broken) await stores.planning.markBroken(edge, reason, now)
  const noted = await noteUnshippedBlockers(stores, deps, verdict.release, closures)
  if (!noted.ok) return noted
  return ok(verdict.release.length)
}

/**
 * Tells the Issue behind an edge released by a close that did not ship, so a lead starting later does not read a dropped
 * blocker as shipped. Once per release. A lead whose whole wait is over is told by its wake instead (`wakeDependents`);
 * one still waiting on something else holds the note, since an early wake would not tell it.
 */
async function noteUnshippedBlockers(
  stores: PlanningStores,
  deps: WriteDeps,
  released: readonly Edge[],
  closures: ReadonlyMap<IssueId, Closure>,
): Promise<Result<void, PortError>> {
  const unshipped = released.flatMap((edge) => {
    const closure = closures.get(edge.after)
    return closure && !PLAN_SHIPPED_OUTCOMES.includes(closure.outcome) ? [{ edge, closure }] : []
  })
  if (unshipped.length === 0) return ok(undefined)
  const dependents = await stores.reads.statesOf(unshipped.map(({ edge }) => edge.issue))
  const waits = await stores.reads.dependencyWaits()
  const states = await stores.reads.statesOf(waits.flatMap((w) => w.after))
  const edges = await stores.planning.edges()
  const gates = await stores.planning.gates()
  const wakes = (w: DependencyWait) =>
    w.after.every(
      (id) => states.get(id) === 'closed' && !edges.some((e) => e.issue === w.issue && e.after === id && !e.satisfied),
    ) && w.gates.every((name) => gates.some((g) => g.issue === w.issue && `${g.kind}:${g.ref}` === name && g.passedAt))
  for (const { edge, closure } of unshipped) {
    if (dependents.get(edge.issue) !== 'open') continue
    if (waits.some((w) => w.issue === edge.issue && w.after.includes(edge.after) && wakes(w))) continue
    const recorded = await recordIn(stores.work, deps, {
      issueId: edge.issue,
      key: key('edge', 'unshipped', edge.issue, edge.after, deps.clock.now().toISOString()),
      event: {
        kind: 'noted',
        payload: {
          text: `Issue ${issueNumber(edge.after)}, which this Issue waited for, ${closedText(closure)}. It did not ship.`,
        },
        actor: 'factory',
      },
    })
    if (!recorded.ok) return err(portError('refused', JSON.stringify(recorded.error)))
  }
  return ok(undefined)
}

/**
 * The stored edges for the queue: what an open edge says of itself, and for an edge held `days` after a closed blocker the
 * date its hold ends, so the queue's reason can name it.
 */
export async function chainEdges(stores: PlanningStores): Promise<Edge[]> {
  const edges = await stores.planning.edges()
  const timed = edges.filter((e) => !e.satisfied && e.days)
  if (timed.length === 0) return edges
  const releases = await releasesOf(stores, timed)
  return edges.map((e) => {
    const closure = releases.get(e.issue)?.get(e.after)
    if (e.satisfied || !e.days || !closure) return e
    return {
      ...e,
      releaseAt: releaseAtOf(e, closure),
      blocker: {
        ...(closure.title
          ? namedChange(closure.name, closure.title, closure.repo ?? null)
          : { title: null, short: null }),
        repo: closure.repo ?? null,
        live: PLAN_SHIPPED_OUTCOMES.includes(closure.outcome),
      },
    }
  })
}

/**
 * Tells the Issue behind a satisfied edge when its blocker has reopened: the edge stays released (a release is final),
 * so the dependent hears it as a note, once per release. Returns how many notes were recorded.
 */
async function noteReopenedBlockers(stores: PlanningStores, deps: PlanningDeps): Promise<Result<number, PortError>> {
  const released = (await stores.planning.edges()).filter((e) => e.satisfied && e.satisfiedAt && holds(e))
  if (released.length === 0) return ok(0)
  const dependents = await stores.reads.statesOf(released.map((e) => e.issue))
  const live = released.filter((e) => dependents.get(e.issue) === 'open')
  if (live.length === 0) return ok(0)
  const blockers = await stores.reads.statesOf(live.map((e) => e.after))
  // a landed row of a plan released together opened the edge before its close: it never closed, so it did not reopen
  const plans = await plansTogether(stores, { paused: true })
  let noted = 0
  for (const edge of live) {
    if (blockers.get(edge.after) !== 'open' || landedFor(plans, edge)) continue
    const recorded = await recordIn(stores.work, deps, {
      issueId: edge.issue,
      key: key('edge', 'reopened', edge.issue, edge.after, (edge.satisfiedAt as Date).toISOString()),
      event: {
        kind: 'noted',
        payload: {
          text: `Issue ${issueNumber(edge.after)}, which this Issue waited for, has reopened. The edge stays released: nothing here is held again.`,
        },
        actor: 'factory',
      },
    })
    if (!recorded.ok) return err(portError('refused', JSON.stringify(recorded.error)))
    if (recorded.value.result === 'applied') noted++
  }
  return ok(noted)
}

/**
 * Takes back what a `defer` stored once its Issue no longer waits for it (a note woke the lead, a requeue): an open edge
 * or gate left behind would hold the Issue later, refuse other waits as a cycle and read as a claim deadlock.
 */
async function retireAbandonedWaits(stores: PlanningStores, now: Date): Promise<void> {
  const left = await stores.reads.abandonedDeferWaits()
  const reason = 'the wait that stored it ended without it'
  for (const edge of left.edges) await stores.planning.removeEdge({ ...edge, at: now, actor: 'factory', reason })
  for (const gate of left.gates) await stores.planning.removeGate(gate)
}

/** The room the reasons of a wake text share between the Issues the lead waited for. */
const WAKE_REASONS_MAX = 1200

/**
 * Wakes the Issues whose dependency wait is over: each `after` edge it waits on is released (or a person removed it) and
 * every gate it names has passed. The lead is told each outcome with its reason (a deferred lead waits on closes, not on
 * shipping). `woken` names the wait by the version that began it, so a late wake of an older wait changes nothing, and its
 * key makes a replayed pass wake once.
 */
async function wakeDependents(stores: PlanningStores, deps: PlanningDeps): Promise<Result<IssueId[], PortError>> {
  const waits = await stores.reads.dependencyWaits()
  if (waits.length === 0) return ok([])
  const blockers = waits.flatMap((w) => w.after)
  const states = await stores.reads.statesOf(blockers)
  const closures = await stores.reads.closuresOf(blockers)
  const edges = (await stores.planning.edges()).filter((e) => (e.kind ?? 'after') === 'after')
  const gates = await stores.planning.gates()
  const plans = await plansTogether(stores, { paused: true })
  const woken: IssueId[] = []
  for (const wait of waits) {
    const passed = wait.gates.map((name) =>
      gates.find((g) => g.issue === wait.issue && `${g.kind}:${g.ref}` === name && g.passedAt !== null),
    )
    if (passed.includes(undefined)) continue
    const edgeOf = (after: IssueId) => edges.find((e) => e.issue === wait.issue && e.after === after)
    if (wait.after.some((after) => edgeOf(after)?.satisfied === false)) continue
    // An open Issue with no edge left holds the wait unless someone took the edge away.
    const loose = wait.after.filter((after) => !edgeOf(after) && states.get(after) !== 'closed')
    if (loose.length > 0) {
      const history = await stores.planning.edgeEvents(wait.issue)
      const lastOp = (after: IssueId) => history.findLast((e) => e.target === after && e.kind === 'after')?.op
      if (loose.some((after) => lastOp(after) !== 'removed')) continue
    }
    // The lead is told how each Issue it waited for closed, so a dropped one is not read as a shipped one.
    // Every outcome stays whole; only the reasons share what is left of the budget, so a long wait never reads a dropped Issue as shipped.
    const reasonRoom = Math.floor(WAKE_REASONS_MAX / Math.max(1, wait.after.length))
    const told = [
      ...wait.after.map((id) => {
        const closure = closures.get(id)
        const how = closure ? closedText(closure, reasonRoom) : states.get(id) === 'closed' ? 'closed' : null
        const landed = landedFor(plans, { issue: wait.issue, after: id })
        const open = !edgeOf(id)
          ? 'is still open, and the wait for it was removed'
          : landed
            ? 'has landed; all tests of its plan run after the last row'
            : 'closed and has since reopened'
        return `Issue ${issueNumber(id)} ${how ?? open}`
      }),
      ...passed.flatMap((gate) =>
        gate ? [`${gate.kind} gate ${gate.ref} passed${gate.outcome ? `: ${gate.outcome}` : ''}`] : [],
      ),
    ].join('; ')
    const recorded = await recordIn(stores.work, deps, {
      issueId: wait.issue,
      key: key('woken', wait.issue, 'dependency', wait.since),
      event: {
        kind: 'woken',
        payload: { since: wait.since, detail: told },
        actor: 'factory',
      },
    })
    if (!recorded.ok) return err(portError('refused', JSON.stringify(recorded.error)))
    if (recorded.value.result === 'applied') woken.push(wait.issue)
  }
  return ok(woken)
}

/**
 * Wakes the Issues whose timer wait is over: the time the lead deferred to has come (a wait overdue by days ends on
 * the first pass). Named and keyed like `wakeDependents`, so a replayed pass wakes once.
 */
async function wakeTimers(stores: PlanningStores, deps: PlanningDeps): Promise<Result<IssueId[], PortError>> {
  const now = deps.clock.now().getTime()
  const woken: IssueId[] = []
  for (const wait of await stores.reads.timerWaits()) {
    if (Date.parse(wait.until) > now) continue
    const recorded = await recordIn(stores.work, deps, {
      issueId: wait.issue,
      key: key('woken', wait.issue, 'timer', wait.since),
      event: {
        kind: 'woken',
        payload: { since: wait.since, detail: `its time has come: ${wait.until}` },
        actor: 'factory',
      },
    })
    if (!recorded.ok) return err(portError('refused', JSON.stringify(recorded.error)))
    if (recorded.value.result === 'applied') woken.push(wait.issue)
  }
  return ok(woken)
}

/**
 * The planning part of a tick: read the projects, end the pause of a plan that is later now, file the plan rows whose `after` rows have closed, mark the chain's
 * satisfied edges, read the gates that hold Issues (`checkGates`), tell a lead of a row whose facts changed and wake the leads that waited on them or on a time. Every step is replay-safe, so a pass run twice does nothing
 * twice. A row held by `after_needs: shipped` stays `waiting` with its `held:` reason until a person or a planning session settles it. A failing step is an entry in `errors`; the others still go.
 */
export async function planningPass(
  deps: SyncDeps,
  options: { fetch: boolean } = { fetch: false },
): Promise<Result<PassResult, PortError>> {
  const errors: string[] = []
  const synced = await syncProjects(deps, options)
  if (!synced.ok) errors.push(`sync: ${synced.error.detail}`)
  else errors.push(...synced.value.errors)

  const resumed = await deps.uow.run(async (stores) => ok(await resumeLaterPlans(stores, deps.clock.now())))
  if (!resumed.ok) errors.push(`later plans: ${resumed.error.detail}`)

  const derive = () => deps.uow.run(async (stores) => ok(await planViews(stores, deps.clock.now())))
  const first = await derive()
  if (!first.ok) return first
  const due = dueRows(first.value)
  errors.push(...due.cycles)

  const filed: Filed[] = []
  for (const at of due.rows) {
    throwIfStopping()
    const result = await deps.uow.run((stores) => fileRow(stores, deps, at))
    if (!result.ok) errors.push(`${at.project}:${at.row}: ${result.error.detail}`)
    else if (result.value) filed.push(result.value)
  }

  // filing waits for the capacity lock, and a sync may have changed rows meanwhile: only a pass with nothing due keeps its views
  const latest = due.rows.length === 0 ? first : await derive()
  if (!latest.ok) errors.push(`plan rows: ${latest.error.detail}`)
  const views = latest.ok ? latest.value : null

  if (views) {
    const resent = await deps.uow.run((stores) => resendFacts(stores, deps, views))
    if (!resent.ok) errors.push(`facts: ${resent.error.detail}`)

    const owed = await deps.uow.run((stores) => reconcileGates(stores, deps, views))
    if (!owed.ok) errors.push(`gates: ${owed.error.detail}`)
  }

  const gated = await checkGates(deps)
  if (!gated.ok) errors.push(`gates: ${gated.error.detail}`)
  else errors.push(...gated.value.errors)
  const gatesPassed = gated.ok ? gated.value.passed : []

  const chain = await deps.uow.run(async (stores) => {
    // a `defer` writes its edges under this lock: taken before any edge is touched here, so neither side deadlocks
    await stores.capacity.lock()
    if (views) errors.push(...(await resolvePendingEdges(stores, deps.clock.now(), views)).errors)
    const satisfied = await satisfyEdges(stores, deps)
    if (!satisfied.ok) return satisfied
    await retireAbandonedWaits(stores, deps.clock.now())
    const dependents = await wakeDependents(stores, deps)
    if (!dependents.ok) return dependents
    const reopened = await noteReopenedBlockers(stores, deps)
    if (!reopened.ok) return reopened
    const timers = await wakeTimers(stores, deps)
    if (!timers.ok) return timers
    return ok({ satisfied: satisfied.value, woken: [...dependents.value, ...timers.value] })
  })
  throwIfStopping()
  if (!chain.ok) {
    errors.push(`chain: ${chain.error.detail}`)
    return ok({ sync: synced.ok ? synced.value : null, filed, satisfied: 0, woken: [], gatesPassed, errors })
  }
  return ok({
    sync: synced.ok ? synced.value : null,
    filed,
    satisfied: chain.value.satisfied,
    woken: chain.value.woken,
    gatesPassed,
    errors,
  })
}
