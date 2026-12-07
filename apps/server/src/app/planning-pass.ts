import {
  type Closure,
  closedText,
  cycleThrough,
  type Edge,
  type EdgeKind,
  type EdgeSource,
  holds,
  judgeEdges,
  missingIssueTarget,
  type PendingEdge,
  releaseAtOf,
} from '../domains/planning/chain.ts'
import { sweepEdges } from '../domains/planning/edge-need.ts'
import type { GateKind } from '../domains/planning/gates.ts'
import { notBeforeMs } from '@software-factory/contract'
import {
  legacyServed,
  type PlanRowFile,
  type ServedRow,
  servedFolderRows,
} from '@software-factory/contract/plan-folder'
import { rowWarnings } from '@software-factory/contract/plan'
import type { PlanEvent } from '../domains/planning/plan-tables.ts'
import { planStatus } from '../domains/planning/slate.ts'
import {
  changedFactsSheet,
  factsHead,
  factsNotesOf,
  fileOrder,
  rowSheet,
  filable,
  type PlanOf,
  type PlanRow,
  rowStatuses,
  type RowStatus,
} from '../domains/planning/plan.ts'
import { repoTextOf, type StoredProject } from '../domains/planning/sync.ts'
import { type IssueId, issueId, issueNumber } from '../kernel/ids.ts'
import { storedRef } from '../kernel/row-facts.ts'
import { key } from '../kernel/keys.ts'
import { sheetText } from '../kernel/sheet.ts'
import { throwIfStopping } from '../kernel/pass-stop.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { fileIn, recordIn } from './issues.ts'
import type { PlanningDeps, PlanningStores } from './planning-deps.ts'
import { removeInferredEdge } from './planning-chain.ts'
import { checkGates } from './planning-gates.ts'
import { resolveSeat } from './seat.ts'
import { type SyncDeps, type SyncResult, syncProjects } from './planning-sync.ts'

export interface PlanView {
  project: string
  sha: string | null
  error: string | null
  warnings: string[]
  rows: RowStatus[]
  /** the rows as written, both layouts: `docs/plan.yaml`'s in file order, then the folder's */
  written: ServedRow[]
  /** done rows that left the plan file: filed rows the plan no longer names whose Issue closed `done` */
  pruned: number
  /** the project files its folder rows at merge (`plan: {filing: merge}`) */
  merge: boolean
  /** the project's yaml name, the prefix its own rows may be named by */
  name: string
}

/** A project with a plan in either layout, and its rows as written. */
export type ServedPlan = PlanOf & { stored: StoredProject; written: ServedRow[] }

/** Every project that has a plan: a `docs/plan.yaml` (or the error of one), or rows in a plan folder. */
export async function servedPlans(planning: PlanningStores['planning']): Promise<ServedPlan[]> {
  const folder = await planning.planRows()
  return (await planning.projects()).flatMap((stored) => {
    const legacy = stored.plan?.rows ?? []
    const written = [
      ...legacyServed(legacy),
      ...servedFolderRows(
        folder.filter((row) => row.project === stored.name),
        new Set(legacy.map((row) => row.key)),
      ),
    ]
    if (!stored.plan && !stored.planError && written.length === 0) return []
    const plan = { version: 1 as const, rows: written.map((served) => served.row) }
    return [{ project: stored.name, name: stored.project.name, plan, stored, written }]
  })
}

/** The folder rows nothing is filed for, with why: a broken row file, or a plan shelved or closed on the slate. */
function blockedRows(plans: readonly ServedPlan[], events: readonly PlanEvent[]): Map<string, string> {
  return new Map(
    plans.flatMap(({ project, written }) =>
      written.flatMap(({ row, plan, error }) => {
        if (plan === null) return []
        const id = `${project}/${plan}`
        const status = planStatus(events.filter((event) => event.plan === id))
        const why =
          error !== null
            ? `broken row file: ${error}`
            : status === 'shelved' || status === 'closed'
              ? `plan ${id} is ${status}: its rows are not filed`
              : null
        return why === null ? [] : [[`${project}:${row.key}`, why] as const]
      }),
    ),
  )
}

/** Whether a project files its folder rows at merge (`plan: {filing: merge}` in its `project.yaml`). */
const filesAtMerge = (stored: StoredProject): boolean => stored.project.plan?.filing === 'merge'

/** The open folder rows of the projects that file at merge, by `project:key`: each is filed once its file lands. */
function mergedRows(plans: readonly ServedPlan[]): Set<string> {
  return new Set(
    plans.flatMap(({ project, stored, written }) =>
      filesAtMerge(stored) ? written.flatMap((w) => (w.file ? [`${project}:${w.row.key}`] : [])) : [],
    ),
  )
}

/** Every stored plan with each row's state, derived from the Issues, the slate and the clock. Reads only. */
export async function planViews(stores: Pick<PlanningStores, 'planning' | 'reads'>, now: Date): Promise<PlanView[]> {
  const projects = await stores.planning.projects()
  const plans = await servedPlans(stores.planning)
  const filed = await stores.planning.filedRows()
  const adopted = plans.flatMap(({ plan }) =>
    plan.rows.flatMap((row) => (row.issue === undefined ? [] : [issueIdOf(row.issue)])),
  )
  const ids = [...filed.values(), ...adopted]
  const states = await stores.reads.statesOf(ids)
  const closedAt = plans.some(({ plan }) => plan.rows.some((row) => row.after_days !== undefined))
    ? await stores.reads.closedAtOf(ids)
    : new Map<IssueId, Date>()
  const pruned = new Map(plans.map(({ project, plan }) => [project, prunedOf(project, plan, filed)] as const))
  const outcomes = await stores.reads.outcomesOf(ids)
  const named = new Set(plans.flatMap(({ project, plan }) => plan.rows.map((row) => `${project}:${row.key}`)))
  const filedClosed = [...filed].flatMap(([ref, id]) => (named.has(ref) && states.get(id) === 'closed' ? [id] : []))
  const filedTexts = await stores.reads.filedTextsOf(filedClosed)
  const statuses = rowStatuses({
    plans,
    projects: new Set(projects.map((p) => p.name)),
    filed,
    states,
    outcomes,
    closedAt,
    filedTexts,
    blocked: blockedRows(plans, await stores.planning.planEvents()),
    merged: mergedRows(plans),
    now,
  })
  return plans.map(({ project, name, stored, written }) => ({
    project,
    name,
    merge: filesAtMerge(stored),
    sha: stored.planSha,
    error: stored.planError?.message ?? null,
    warnings: [
      ...stored.planWarnings,
      ...rowWarnings(
        written.flatMap((served) => (served.plan === null ? [] : [served.row])),
        Object.keys(stored.project.lanes),
      ),
    ],
    rows: statuses.filter((s) => s.project === project),
    written,
    pruned: (pruned.get(project) ?? []).filter((id) => states.get(id) === 'closed' && outcomes.get(id) === 'done')
      .length,
  }))
}

/** The filed Issues of a project's rows that its plan no longer names: the pruned rows (`docs/plan.md` "Pruning"). */
function prunedOf(project: string, plan: { rows: readonly PlanRow[] }, filed: ReadonlyMap<string, IssueId>): IssueId[] {
  const named = new Set(plan.rows.map((row) => `${project}:${row.key}`))
  return [...filed].flatMap(([ref, id]) => (ref.startsWith(`${project}:`) && !named.has(ref) ? [id] : []))
}

const issueIdOf = (n: number): IssueId => `issue_${n}` as IssueId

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
  await writeRowWaits(stores, deps, {
    issue: filed.value.issue,
    project: source,
    file,
    source: `file:${commit}`,
    views,
  })
  return filed
}

/** A row file as the row its Issue is filed from: its title, facts, kind, seat, repo, lane, prio and checkpoint. */
const rowOfFile = (key: string, file: PlanRowFile): PlanRow => ({
  key,
  title: file.title,
  facts: file.facts,
  ...(file.kind ? { kind: file.kind } : {}),
  ...(file.seat ? { seat: file.seat } : {}),
  ...(file.repo ? { repo: file.repo } : {}),
  ...(file.lane ? { lane: file.lane } : {}),
  ...(file.prio !== undefined ? { prio: file.prio } : {}),
  ...(file.checkpoint ? { checkpoint: file.checkpoint } : {}),
})

/** One wait a row file states, before its ref is resolved: `ref` is a key, `project:key` or `'#<n>'`. */
interface FileWait {
  ref: string
  kind: EdgeKind
  days: number | null
}

/** A row file's `after`, `needs`, `follows` and `supersedes` as edges: a `{row, days, closed: true}` need is an `after` edge with its days. */
const waitsOfFile = (file: PlanRowFile): FileWait[] => [
  ...(file.after ?? []).map((ref) => ({ ref, kind: 'after' as const, days: null })),
  ...(file.needs ?? []).map((need) =>
    typeof need === 'string'
      ? { ref: need, kind: 'needs' as const, days: null }
      : { ref: need.row, kind: need.closed ? ('after' as const) : ('needs' as const), days: need.days },
  ),
  ...(file.follows ?? []).map((ref) => ({ ref, kind: 'follows' as const, days: null })),
  ...(file.supersedes ?? []).map((ref) => ({ ref, kind: 'supersedes' as const, days: null })),
]

/** A row's ref as `project:key` with the storage name of its own project, whichever way it is written. */
const fullRef = (project: StoredProject, ref: string): string =>
  storedRef(project.name, project.project.name, ref.includes(':') ? ref : `${project.name}:${ref}`)

/** What a ref names now: an Issue, or a pending target with why it has none. */
type Resolved = { issue: IssueId } | { pending: string; reason: string }

/** The Issue of every row of the plans, by `project:key` (null: the row has none yet). */
const rowIssues = (views: readonly PlanView[]): Map<string, IssueId | null> =>
  new Map(views.flatMap((view) => view.rows.map((s) => [`${s.project}:${s.key}`, s.issue] as const)))

/**
 * The waits and gates a row file states, written on its new Issue (source `file:<commit>`): each `after`, `needs`,
 * `follows` and `supersedes` as an edge to the Issue its target names, or, where the target has no Issue yet (a row not
 * filed, a row nobody names, an Issue number that names none), as a pending edge that holds the Issue until it resolves
 * (fail closed); each gate as a gate row. Every write is keyed by its edge or gate, so a replay writes nothing twice.
 */
async function writeRowWaits(
  stores: PlanningStores,
  deps: SyncDeps,
  input: { issue: IssueId; project: StoredProject; file: PlanRowFile; source: EdgeSource; views: readonly PlanView[] },
): Promise<void> {
  const { issue, project, file, source } = input
  const at = deps.clock.now()
  const issues = rowIssues(input.views)
  const waits = waitsOfFile(file)
  const numbers = waits.flatMap((w) => (w.ref.startsWith('#') ? [issueId(Number(w.ref.slice(1)))] : []))
  const states = await stores.reads.statesOf(numbers)
  const resolve = (ref: string): Resolved => {
    if (ref.startsWith('#')) {
      const n = Number(ref.slice(1))
      return states.has(issueId(n))
        ? { issue: issueId(n) }
        : { pending: missingIssueTarget(n), reason: `Issue ${n} does not exist` }
    }
    const full = fullRef(project, ref)
    const id = issues.get(full)
    if (id) return { issue: id }
    return { pending: full, reason: issues.has(full) ? `row ${full} has no Issue yet` : `no plan names row ${full}` }
  }
  for (const wait of waits) {
    const to = resolve(wait.ref)
    if ('issue' in to) {
      await stores.planning.addEdge({
        issue,
        after: to.issue,
        key: '',
        at,
        kind: wait.kind,
        days: wait.days,
        source,
        actor: 'factory',
        reason: `plan row ${wait.ref}`,
      })
      continue
    }
    await stores.planning.recordPendingEdge({
      issue,
      target: to.pending,
      kind: wait.kind,
      days: wait.days,
      source,
      reason: to.reason,
      op: 'added',
      actor: 'factory',
      at,
    })
  }
  for (const gate of file.gates ?? []) {
    const base = { issue, defaultAnswer: null, due: null, source, createdAt: at }
    if ('date' in gate) await stores.planning.saveGate({ ...base, kind: 'date', ref: gate.date })
    else if ('release' in gate) await stores.planning.saveGate({ ...base, kind: 'release', ref: gate.release })
    else if ('pr' in gate) await stores.planning.saveGate({ ...base, kind: 'pr', ref: gate.pr })
    else
      await stores.planning.saveGate({
        ...base,
        kind: 'owner',
        ref: gate.owner,
        defaultAnswer: gate.default ?? null,
        due: gate.by === undefined ? null : new Date(notBeforeMs(gate.by)),
      })
  }
}

/**
 * Turns the pending edges whose target has an Issue now into stored edges: the pending one is `removed` and the edge to
 * the Issue `added`, with the same kind, days and source. A holding edge that would close a cycle stays pending and is
 * named in the errors. Only an open Issue's edges move; run under the capacity lock, as every writer of an edge.
 */
async function resolvePendingEdges(stores: PlanningStores, now: Date): Promise<{ resolved: number; errors: string[] }> {
  const pending = await stores.planning.pendingEdges()
  if (pending.length === 0) return { resolved: 0, errors: [] }
  const open = await stores.reads.statesOf(pending.map((p) => p.issue))
  const live = pending.filter((p) => open.get(p.issue) === 'open')
  if (live.length === 0) return { resolved: 0, errors: [] }
  const issues = rowIssues(await planViews(stores, now))
  const numbered = live.flatMap((p) => {
    const n = /^issue:#([1-9][0-9]*)$/.exec(p.target)?.[1]
    return n === undefined ? [] : [issueId(Number(n))]
  })
  const known = await stores.reads.statesOf(numbered)
  const targetOf = (edge: PendingEdge): IssueId | null => {
    const n = /^issue:#([1-9][0-9]*)$/.exec(edge.target)?.[1]
    if (n !== undefined) return known.has(issueId(Number(n))) ? issueId(Number(n)) : null
    return issues.get(edge.target) ?? null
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
        kind: row.kind ?? 'feature',
        origin: 'factory',
        // the plan states the row's edges (`after` is what holds the row back); the triage loop settles it and takes its size
        edges: 'stated' as const,
        filer: { plan: `${source}:${row.key}` },
        ...plan,
        ...(seat?.ok ? { seat: seat.value.seat } : {}),
        ...(row.lane ? { lane: row.lane } : {}),
        ...(row.checkpoint ? { checkpoint: row.checkpoint } : {}),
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
async function resendFacts(stores: PlanningStores, deps: PlanningDeps): Promise<Result<number, PortError>> {
  const views = await planViews(stores, deps.clock.now())
  const filed = await stores.planning.filedRows()
  let sent = 0
  for (const view of views) {
    for (const status of view.rows) {
      if (status.state !== 'open' || status.issue === null || !filed.has(`${status.project}:${status.key}`)) continue
      const row = view.written.find((w) => w.row.key === status.key)?.row
      const history = await stores.work.history(status.issue)
      if (!row || !history) continue
      const texts = factsNotesOf(
        row.key,
        history.flatMap((record) => {
          const text = (record.payload as { text?: unknown } | null)?.text
          return record.kind === 'noted' && record.actor === 'factory' && typeof text === 'string' ? [text] : []
        }),
      )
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
 * Applies the closes seen to the open edges, once each (`judgeEdges`): an edge whose blocker closed in an outcome its
 * kind accepts is marked satisfied; a `needs` edge whose blocker closed without shipping is marked broken and holds its
 * Issue. Returns how many edges were satisfied.
 */
export async function satisfyEdges(stores: PlanningStores, now: Date): Promise<number> {
  const open = (await stores.planning.edges()).filter((e) => !e.satisfied && holds(e))
  if (open.length === 0) return 0
  const verdict = judgeEdges(
    open,
    await closuresOfClosed(
      stores,
      open.map((e) => e.after),
    ),
    now,
  )
  await stores.planning.markSatisfied(verdict.release, now)
  for (const { edge, reason } of verdict.broken) await stores.planning.markBroken(edge, reason, now)
  return verdict.release.length
}

/**
 * The stored edges for the queue: what an open edge says of itself, and for an edge held `days` after a closed blocker the
 * date its hold ends, so the queue's reason can name it.
 */
export async function chainEdges(stores: PlanningStores): Promise<Edge[]> {
  const edges = await stores.planning.edges()
  const timed = edges.filter((e) => !e.satisfied && e.days)
  if (timed.length === 0) return edges
  const closures = await closuresOfClosed(
    stores,
    timed.map((e) => e.after),
  )
  return edges.map((e) => {
    const closure = closures.get(e.after)
    return !e.satisfied && e.days && closure ? { ...e, releaseAt: releaseAtOf(e, closure) } : e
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
  let noted = 0
  for (const edge of live) {
    if (blockers.get(edge.after) !== 'open') continue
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
        const open = edgeOf(id) ? 'closed and has since reopened' : 'is still open, and the wait for it was removed'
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
 * Takes back the edges the factory added that no longer hold (`sweepEdges`): the two Issues' shipped files are disjoint,
 * or the blocker has waited on the owner past `OWNER_WAIT_MS`. An edge somebody stated is never read, and one stored with
 * `inferred_by` `queue: …` (the queue loop's, before it left) is swept like a triage edge. Each removal is kept with its
 * reason (`queue_edge_removals`) and noted on the Issue. Returns the errors, one per edge that failed.
 */
async function sweepInferredEdges(deps: PlanningDeps): Promise<string[]> {
  const held = await deps.uow.run(async ({ reads }) => ok(await reads.heldEdges()))
  if (!held.ok) return [`edge sweep: ${held.error.detail}`]
  const errors: string[] = []
  for (const removal of sweepEdges(held.value, deps.clock.now())) {
    const done = await removeInferredEdge(deps, removal)
    if (!done.ok)
      errors.push(`edge sweep: ${removal.issue} -> ${removal.after}: ${JSON.stringify(done.error)}`.slice(0, 300))
  }
  return errors
}

/**
 * The planning part of a tick: read the projects, file the plan rows whose `after` rows have closed, mark the chain's
 * satisfied edges, read the gates that hold Issues (`checkGates`), take back the factory's edges that no longer hold, tell a lead of a row whose facts changed and wake the leads that waited on them or on a time. Every step is replay-safe, so a pass run twice does nothing
 * twice. A row held by `after_needs: shipped` stays `waiting` with its `held:` reason until a person or a planning session settles it. A failing step is an entry in `errors`; the others still go.
 */
export async function planningPass(
  deps: SyncDeps,
  options: { fetch: boolean } = { fetch: false },
): Promise<Result<PassResult, PortError>> {
  const errors: string[] = []
  const synced = await syncProjects(deps, options)
  if (!synced.ok) errors.push(`sync: ${synced.error.detail}`)

  const due = await deps.uow.run(async (stores) => ok(dueRows(await planViews(stores, deps.clock.now()))))
  if (!due.ok) return due
  errors.push(...due.value.cycles)

  const filed: Filed[] = []
  for (const at of due.value.rows) {
    throwIfStopping()
    const result = await deps.uow.run((stores) => fileRow(stores, deps, at))
    if (!result.ok) errors.push(`${at.project}:${at.row}: ${result.error.detail}`)
    else if (result.value) filed.push(result.value)
  }

  const resent = await deps.uow.run((stores) => resendFacts(stores, deps))
  if (!resent.ok) errors.push(`facts: ${resent.error.detail}`)

  const gated = await checkGates(deps)
  if (!gated.ok) errors.push(`gates: ${gated.error.detail}`)
  else errors.push(...gated.value.errors)
  const gatesPassed = gated.ok ? gated.value.passed : []

  const chain = await deps.uow.run(async (stores) => {
    // a `defer` writes its edges under this lock: taken before any edge is touched here, so neither side deadlocks
    await stores.capacity.lock()
    const pending = await resolvePendingEdges(stores, deps.clock.now())
    errors.push(...pending.errors)
    const satisfied = await satisfyEdges(stores, deps.clock.now())
    await retireAbandonedWaits(stores, deps.clock.now())
    const dependents = await wakeDependents(stores, deps)
    if (!dependents.ok) return dependents
    const reopened = await noteReopenedBlockers(stores, deps)
    if (!reopened.ok) return reopened
    const timers = await wakeTimers(stores, deps)
    if (!timers.ok) return timers
    return ok({ satisfied, woken: [...dependents.value, ...timers.value] })
  })
  throwIfStopping()
  errors.push(...(await sweepInferredEdges(deps)))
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
