import {
  type ChainModel,
  type ChainNode,
  HORIZON_WINDOW_DAYS,
  horizonOf,
  type HorizonFigure,
  type HorizonModel,
  type PlanListEntry,
  type PlanListModel,
  type ReadyClass,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { SlateEntry } from '../domains/planning/slate.ts'
import { issueId } from '../kernel/ids.ts'
import { planStateOf } from '../kernel/plan-state.ts'
import type { LaterSince } from '../kernel/plan-later.ts'
import type { PlanEventKind } from '../kernel/plan-status.ts'
import { readChain } from './chain.ts'
import type { QueueReasons } from './flow.ts'
import { costOfIssueAttempts } from './kpis-seats.ts'
import { readLater } from './plan-later.ts'
import { readFolderRows, readPlanRows, servedRows } from './plan-rows.ts'
import { readRowSources } from './row-sources.ts'
import { productOfStored, type Products, productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { readReady, type ReadyOptions } from './ready.ts'
import { readLeadSeats, type SeatTable } from './seats.ts'
import { readShipSplit } from './ship-split.ts'
import { readStoredPlanFiles } from './stored-plan-files.ts'
import { readTierMinutes } from './tier-minutes.ts'

/**
 * The one horizon read (`read horizon`, `plan list`, the roadmap, the Pulse): the plans' ready and work-blocked Issues
 * over what each product shipped a day, floored by the longest remaining chain. A work repo is on none of it. Read-only SQL.
 */

const DAY_MS = 86_400_000
const USAGE_TIMEOUT_MS = 3_000
/** the plan of a project's `docs/plan.yaml`, which is no folder plan */
const FILE_PLAN = 'plan.yaml'

export interface HorizonOptions {
  now: Date
  queue?: QueueReasons | null
  /** `config/products.json` as read */
  productsFile: unknown
  /** the seat an unstarted Issue is planned on; absent, it weighs as the lead row's */
  seatTable?: SeatTable | undefined
  /** the read token: a work repo's words go from a root's `why`, which an answer of this one may repeat */
  redact?: boolean
  /** the unredacted chain the caller read with the same `now` and `queue`; absent, it is read here */
  chain?: ChainModel | undefined
  /** the standing the caller read; absent, it is read here */
  standing?: Standing | undefined
}

/** Where every open Issue stands (`readStanding`). */
export interface Standing {
  /** never redacted: a reader of it leaves work repos out itself */
  chain: ChainModel
  /** the open blockers of each node */
  blockers: ReadonlyMap<string, readonly string[]>
  /** the nodes not closed */
  live: readonly ChainNode[]
  /** what waits on a date, directly or through an open blocker */
  dated: ReadonlySet<string>
  behindDate: ReadonlySet<string>
  classOf: ReadonlyMap<string, ReadyClass>
  /** where any open Issue stands; null: running */
  standsOf: (issue: string) => Counted['stands']
  /** the root of every node that waits, its words redacted when the read was asked to */
  roots: ReadonlyMap<string, StandingRoot>
}
type StandingRoot = Parameters<NonNullable<ReadyOptions['onRoot']>>[1]

const PlanIssueRow = z.object({ id: z.string(), plan: z.string().nullable(), open: z.boolean() })
const StatusRow = z.object({ plan_id: z.string(), kind: z.string() })
const PlanRow = z.object({ id: z.string(), appetite: z.unknown(), about: z.unknown() })
const PlanEventRow = z.object({
  plan_id: z.string(),
  kind: z.string(),
  above: z.string().nullable(),
})
const Appetite = z.object({ usd: z.number().min(0) })

/** An open planned Issue, as the horizon counts it. */
interface Counted {
  id: string
  plan: string
  /** null: running */
  stands: 'ready' | ReadyClass | null
}

export interface PathNode {
  /** the days of work the node adds; 0 for a node that is no Issue's work */
  days: number
  /** the days from now before which it cannot start (a date wait) */
  notBefore: number
  blockers: readonly string[]
  /** the days a blocker's edge waits after it closes, by blocker */
  lags?: ReadonlyMap<string, number>
}

/** The longest remaining chain that ends at each node, in days; an edge back into the walk is dropped. */
export function pathDaysOf(nodes: ReadonlyMap<string, PathNode>): (id: string) => number {
  const done = new Map<string, number>()
  const walking = new Set<string>()
  const finish = (id: string): number => {
    const known = done.get(id)
    if (known !== undefined) return known
    const node = nodes.get(id)
    if (!node || walking.has(id)) return 0
    walking.add(id)
    const below = node.blockers.reduce(
      (most, blocker) => Math.max(most, finish(blocker) + (node.lags?.get(blocker) ?? 0)),
      0,
    )
    walking.delete(id)
    const total = Math.max(node.notBefore, below) + node.days
    done.set(id, total)
    return total
  }
  return finish
}

const FiledKey = z.object({ project: z.string(), row_key: z.string() })

/** What the stored plan rows add: the Issues they adopt, and the plan files that hold a row not yet filed. */
async function planFiles(sql: SQL) {
  const [stored, folderRows, filed] = await Promise.all([
    readStoredPlanFiles(sql),
    readFolderRows(sql),
    sql`SELECT project, row_key FROM factory.planning_filed_rows` as Promise<unknown[]>,
  ])
  const filedKeys = new Set(filed.map((raw) => FiledKey.parse(raw)).map((row) => `${row.project}:${row.row_key}`))
  const adopted = new Map<string, string>()
  const unfiled: string[] = []
  for (const { project, rows } of stored) {
    const id = `${project}/${FILE_PLAN}`
    // a folder's `done/` stub adopts its Issue too, which may still be open (`plan split` writes every adopted row there)
    for (const { row, plan } of servedRows(folderRows.get(project), new Set(rows.flatMap((r) => r.key ?? []))))
      if (row.issue !== undefined) adopted.set(issueId(row.issue), `${project}/${plan}`)
    for (const row of rows) {
      if (row.issue !== undefined) adopted.set(issueId(row.issue), id)
      else if (!filedKeys.has(`${project}:${row.key ?? ''}`)) unfiled.push(id)
    }
  }
  return { adopted, unfiled }
}

/** The projects that are no work repo, the products, the plans in play and every Issue of a plan of one of them. */
export async function plansRead(sql: SQL, options: HorizonOptions) {
  const loaded = await loadProjects(sql)
  const projects = loaded.map((p) => ({ name: p.name, repo: p.repo, work: p.work }))
  const open = projects.filter((p) => !p.work)
  const products = productsOf(options.productsFile, { order: [], of: () => 'Other' }, projects)
  const known = new Set(open.map((p) => p.name))
  const visible = (plan: string): boolean => known.has(plan.slice(0, plan.indexOf('/')))
  const [issueRows, planRows, closedRows, files] = await Promise.all([
    sql`
      SELECT i.id, i.state <> 'closed' AS open,
        coalesce(i.plan, f.plan, r.project || '/' || r.plan, f.project || '/' || ${FILE_PLAN}) AS plan
      FROM factory.issues i
      LEFT JOIN factory.planning_filed_rows f ON f.issue_id = i.id
      LEFT JOIN factory.plan_rows r ON r.project = f.project AND r.key = f.row_key AND r.plan <> ''` as Promise<
      unknown[]
    >,
    sql`SELECT id, appetite, about FROM factory.plans` as Promise<unknown[]>,
    sql`SELECT DISTINCT ON (plan_id) plan_id, kind FROM factory.plan_events WHERE kind <> 'ranked' ORDER BY plan_id, id DESC` as Promise<
      unknown[]
    >,
    planFiles(sql),
  ])
  const closed = new Set(
    closedRows
      .map((raw) => StatusRow.parse(raw))
      .filter((row) => row.kind === 'closed')
      .map((row) => row.plan_id),
  )
  const issues = issueRows.flatMap((raw) => {
    const row = PlanIssueRow.parse(raw)
    const plan = row.plan ?? files.adopted.get(row.id)
    return plan !== undefined && visible(plan) ? [{ id: row.id, open: row.open, plan }] : []
  })
  const plans = planRows.map((raw) => PlanRow.parse(raw)).filter((row) => visible(row.id))
  return {
    open,
    products,
    issues,
    plans,
    /** the plans the owner closed, by hand or as over */
    closed,
    /** the plans that stand with or without an open Issue: folder plans not closed, plan files with a row not yet filed */
    standing: [...plans.map((p) => p.id).filter((id) => !closed.has(id)), ...files.unfiled.filter(visible)],
  }
}

type ProductsOfRead = Pick<Reading['read'], 'products' | 'open' | 'plans'>

/** By read: each plan's product is asked once for every product and parses the stored `about`. */
const indexed = new WeakMap<
  ProductsOfRead,
  { stored: ReadonlyMap<string, unknown>; open: ReadonlySet<string>; found: Map<string, string> }
>()

/** The product a plan builds: its first stored `about` repo that is an open project, else the project that hosts it. */
export const productOfPlan = (read: ProductsOfRead, plan: string): string => {
  let index = indexed.get(read)
  if (!index) {
    index = {
      stored: new Map(read.plans.map((row) => [row.id, row.about])),
      open: new Set(read.open.map((p) => p.name)),
      found: new Map(),
    }
    indexed.set(read, index)
  }
  let product = index.found.get(plan)
  if (product === undefined) {
    const project = plan.slice(0, plan.indexOf('/'))
    product = productOfStored(read.products, { about: index.stored.get(plan), project, open: index.open })
    index.found.set(plan, product)
  }
  return product
}

export interface Reading {
  read: Awaited<ReturnType<typeof plansRead>>
  counted: Counted[]
  /** where any open Issue stands; null: running */
  standsOf: (issue: string) => Counted['stands']
  /** the critical path in days of each plan that has one */
  paths: Map<string, number>
  /** the Issues that wait on a date, directly or through an open blocker: not runnable days */
  dated: ReadonlySet<string>
  shipped: Map<string, number>
}

const DateGate = z.object({ issue_id: z.string(), ref: z.string(), due: z.date().nullable() })
const DayWait = z.object({
  issue_id: z.string(),
  after_issue: z.string(),
  days: z.number(),
  closed_at: z.date().nullable(),
})

/**
 * Each Issue's own dated waits: the days from now before which it cannot start (its date gates, and a day wait on a
 * blocker already closed), and the days it waits after a blocker still open. Read per Issue: `read ready` groups the
 * Issues under one root, which keeps one date.
 */
async function datedWaits(sql: SQL, now: Date) {
  const [gates, waits] = await Promise.all([
    sql`SELECT issue_id, ref, due FROM factory.planning_gates WHERE kind = 'date' AND passed_at IS NULL` as Promise<
      unknown[]
    >,
    sql`SELECT e.issue_id, e.after_issue, e.days,
        (SELECT max(x.at) FROM factory.issue_events x
          WHERE x.issue_id = e.after_issue AND x.result = 'applied' AND x.to_state = 'closed') AS closed_at
      FROM factory.planning_edges e
      WHERE e.satisfied_at IS NULL AND e.held_at IS NULL AND e.days IS NOT NULL` as Promise<unknown[]>,
  ])
  const notBefore = new Map<string, number>()
  const hold = (issue: string, at: number): void => {
    if (!Number.isNaN(at)) notBefore.set(issue, Math.max(notBefore.get(issue) ?? 0, (at - now.getTime()) / DAY_MS))
  }
  const lags = new Map<string, Map<string, number>>()
  // a plan's date gate is stored with no due time: its date is the ref
  for (const gate of gates.map((raw) => DateGate.parse(raw)))
    hold(gate.issue_id, gate.due?.getTime() ?? Date.parse(gate.ref))
  for (const wait of waits.map((raw) => DayWait.parse(raw))) {
    if (wait.closed_at) hold(wait.issue_id, wait.closed_at.getTime() + wait.days * DAY_MS)
    else lags.set(wait.issue_id, (lags.get(wait.issue_id) ?? new Map()).set(wait.after_issue, wait.days))
  }
  return { notBefore, lags }
}

/**
 * Where every open Issue stands and what waits on a date: the one rule of the horizon and the runway. A day wait on a
 * blocker still open is a date wait too, though `read ready` roots it in the blocker's work.
 */
export async function readStanding(sql: SQL, options: Omit<HorizonOptions, 'standing'>): Promise<Standing> {
  const { now } = options
  const queue = options.queue ?? null
  const chain = options.chain ?? (await readChain(sql, now, { queue: queue ?? undefined }))
  const roots = new Map<string, StandingRoot>()
  const [ready, own] = await Promise.all([
    readReady(sql, {
      now,
      queue,
      explain: true,
      groups: { order: [], of: () => 'Other' },
      productsFile: options.productsFile,
      onRoot: (id, root) => roots.set(id, root),
      redact: options.redact === true,
      chain,
    }),
    datedWaits(sql, now),
  ])

  const readyIds = new Set(ready.ready.map((r) => r.issue))
  const classOf = new Map<string, ReadyClass>()
  const behindDate = new Set<string>()
  for (const root of ready.roots ?? [])
    for (const issue of root.issues) {
      classOf.set(issue, root.class)
      if (root.class === 'gate' && root.gate?.kind === 'date') behindDate.add(issue)
    }
  const blockers = new Map<string, string[]>()
  for (const edge of chain.edges)
    if (!edge.closed) blockers.set(edge.from, [...(blockers.get(edge.from) ?? []), edge.to])
  // a dated wait, and every Issue behind one through an open blocker, is not runnable: its days are counted apart on the
  // roadmap (`dated`), not in the path
  const live = chain.nodes.filter((node) => node.state !== 'closed')
  const dated = new Set(
    live
      .filter(
        (node) =>
          behindDate.has(node.id) ||
          (node.notBefore !== null && Date.parse(node.notBefore) > now.getTime()) ||
          (own.notBefore.get(node.id) ?? 0) > 0 ||
          // only an Issue that waits: a running one started, whatever edge it still carries
          (classOf.has(node.id) && own.lags.has(node.id)),
      )
      .map((node) => node.id),
  )
  let grew = true
  while (grew) {
    grew = false
    for (const [id, ups] of blockers)
      if (!dated.has(id) && ups.some((up) => dated.has(up))) {
        dated.add(id)
        grew = true
      }
  }
  const standsOf = (issue: string): Counted['stands'] => {
    if (readyIds.has(issue)) return 'ready'
    const found = classOf.get(issue)
    if (found === undefined) return null
    return found === 'work' && dated.has(issue) ? 'gate' : found
  }
  return { chain, blockers, live, dated, behindDate, classOf, standsOf, roots }
}

export async function readPlans(sql: SQL, options: HorizonOptions): Promise<Reading> {
  const { now } = options
  const read = await plansRead(sql, options)
  const lead = (await options.seatTable?.lead().catch(() => null))?.tier ?? null
  const [{ chain, blockers, live, dated, behindDate, classOf, standsOf }, split, minutesOf] = await Promise.all([
    options.standing ?? readStanding(sql, options),
    readShipSplit(sql, { now, days: HORIZON_WINDOW_DAYS, projects: read.open }),
    readTierMinutes(sql, now, lead),
  ])
  const counted = read.issues
    .filter((row) => row.open)
    .map((row): Counted => ({ id: row.id, plan: row.plan, stands: standsOf(row.id) }))

  // what moves on its own: ready, running, behind work or behind a date; an owner's wait, a hold or a stop ends no date
  const moves = (id: string): boolean => {
    const stands = classOf.get(id)
    return stands === undefined || stands === 'work' || behindDate.has(id)
  }
  const openIssues = chain.nodes.filter((node) => node.kind === 'issue' && node.state !== 'closed')
  const seats = await readLeadSeats(
    sql,
    openIssues.map((node) => node.id),
    options.seatTable,
  )
  const nodes = new Map<string, PathNode>(
    live.map((node) => [
      node.id,
      {
        days:
          node.kind === 'issue' && moves(node.id) && !dated.has(node.id)
            ? (minutesOf(seats.get(node.id)?.tier ?? null) ?? 0) / (DAY_MS / 60_000)
            : 0,
        // no date wait lifts the floor: the date itself and a day wait alike
        notBefore: 0,
        blockers: blockers.get(node.id) ?? [],
      },
    ]),
  )
  const finish = pathDaysOf(nodes)
  const paths = new Map<string, number>()
  for (const issue of counted)
    if (moves(issue.id)) paths.set(issue.plan, Math.max(paths.get(issue.plan) ?? 0, finish(issue.id)))

  const shipped = new Map<string, number>()
  for (const project of split.projects) {
    const product = read.products.productOf(project.project)
    const own = project.planned + Object.values(project.upkeep).reduce((sum, n) => sum + n, 0)
    shipped.set(product, (shipped.get(product) ?? 0) + own)
  }
  return { read, counted, standsOf, paths, shipped, dated }
}

export const round = (value: number): number => Math.round(value * 100) / 100

export function figureOf(input: {
  issues: readonly Counted[]
  plans: number
  shipped7d: number
  criticalPathDays: number
}): HorizonFigure {
  const ready = input.issues.filter((i) => i.stands === 'ready').length
  const workBlocked = input.issues.filter((i) => i.stands === 'work').length
  const supply = ready + workBlocked
  const days = horizonOf({ supply, shipped7d: input.shipped7d, criticalPathDays: input.criticalPathDays })
  const why = days > 0 ? null : input.plans === 0 ? 'no plan' : 'no ready or work-blocked Issue'
  return {
    days,
    supply,
    ready,
    workBlocked,
    shipped7d: input.shipped7d,
    criticalPathDays: round(input.criticalPathDays),
    why,
  }
}

/** The plans in play: the standing ones, and every plan with an open Issue. */
function planIds({ read, counted }: Reading): string[] {
  return [...new Set([...read.standing, ...counted.map((i) => i.plan)])].sort()
}

export const longest = (paths: Reading['paths'], plans: readonly string[]): number =>
  plans.reduce((most, plan) => Math.max(most, paths.get(plan) ?? 0), 0)

/** The days of planned supply per product (every product of a project the factory knows) and in all. */
export async function readHorizon(sql: SQL, options: HorizonOptions): Promise<HorizonModel> {
  return (await readHorizonDated(sql, options)).model
}

/** `readHorizon`, the Issues that wait on a date (the roadmap counts those apart from its runnable days) and the products. */
export async function readHorizonDated(
  sql: SQL,
  options: HorizonOptions,
): Promise<{ model: HorizonModel; dated: ReadonlySet<string>; products: Products }> {
  const found = await readPlans(sql, options)
  const { read, counted, paths, shipped, dated } = found
  // a later plan stays on the slate and is no plan in play here
  const later = await readLater(sql)
  const plans = planIds(found).filter((plan) => !later.has(plan))
  const names = [...new Set(read.open.map((p) => read.products.productOf(p.name)))].sort()
  const products = names.map((product) => {
    const own = plans.filter((plan) => productOfPlan(read, plan) === product)
    const ownPlans = new Set(own)
    return {
      product,
      ...figureOf({
        issues: counted.filter((issue) => ownPlans.has(issue.plan)),
        plans: own.length,
        shipped7d: shipped.get(product) ?? 0,
        criticalPathDays: longest(paths, own),
      }),
    }
  })
  const model: HorizonModel = {
    at: options.now.toISOString(),
    queueRead: (options.queue ?? null) !== null,
    all: figureOf({
      issues: counted,
      plans: plans.length,
      shipped7d: [...shipped.values()].reduce((sum, n) => sum + n, 0),
      criticalPathDays: longest(paths, plans),
    }),
    products,
  }
  return { model, dated, products: read.products }
}

/** `appetite.usd` of each plan that states one. */
export function appetitesOf(plans: Reading['read']['plans']): Map<string, number> {
  return new Map(
    plans.flatMap((row) => {
      const parsed = Appetite.safeParse(typeof row.appetite === 'string' ? JSON.parse(row.appetite) : row.appetite)
      return parsed.success ? [[row.id, parsed.data.usd] as const] : []
    }),
  )
}

/** The slate (`domains/planning/slate.ts`), handed in: `read/` imports no domain code. */
export type SlateOf = (
  plans: readonly string[],
  events: readonly { kind: PlanEventKind; plan: string; above: string | null }[],
  later: LaterSince,
) => SlateEntry[]

/** The plans in play as the slate: each with its status, the ranked ones first in rank order. */
export async function readSlate(sql: SQL, found: Reading, slate: SlateOf): Promise<SlateEntry[]> {
  const rows: unknown[] = await sql`SELECT plan_id, kind, above FROM factory.plan_events ORDER BY id`
  const events = rows.map((raw) => {
    const row = PlanEventRow.parse(raw)
    return { plan: row.plan_id, kind: row.kind as PlanEventKind, above: row.above }
  })
  return slate(planIds(found), events, await readLater(sql))
}

/**
 * The plans with no open row and at least one closed, as `planStateOf` calls them over. A plan with an open row is
 * building, proving or waiting: `read plan-roadmap` says which, off the live chain this table does not read per plan.
 */
async function readOverPlans(sql: SQL, now: Date, found: Reading, plans: readonly string[]): Promise<Set<string>> {
  const rows = await readPlanRows(sql, {
    shared: await readRowSources(sql, now),
    plans,
    issues: found.read.issues,
  })
  const closed = { open: false, measurement: false, underway: false, holder: null, why: null, since: null }
  return new Set(
    plans.filter((plan) => {
      if (rows.open.has(plan) || !rows.closed.has(plan)) return false
      const stands = planStateOf({ now, parked: null, rows: [{ ...closed, date: null, closedAt: null }] })
      return stands.state === 'over'
    }),
  )
}

/** The slate as a table: one line per plan in rank order, the unranked after them. */
export async function readPlanList(
  sql: SQL,
  options: HorizonOptions & { slate: SlateOf; product?: string | undefined },
): Promise<PlanListModel> {
  const found = await readPlans(sql, options)
  const { read, counted, paths, shipped } = found
  const slate = (await readSlate(sql, found, options.slate)).filter(
    (entry) => options.product === undefined || productOfPlan(read, entry.plan) === options.product,
  )

  const appetites = appetitesOf(read.plans)
  const costed = read.issues.filter((i) => appetites.has(i.plan) && slate.some((e) => e.plan === i.plan))
  const dollars =
    costed.length === 0
      ? new Map<string, number>()
      : await costOfIssueAttempts(
          sql,
          costed.map((i) => i.id),
          USAGE_TIMEOUT_MS,
        )
  const appetiteOf = (plan: string): PlanListEntry['appetite'] => {
    const usd = appetites.get(plan)
    if (usd === undefined) return null
    const usedUsd =
      dollars === null
        ? null
        : round(costed.filter((i) => i.plan === plan).reduce((sum, i) => sum + (dollars.get(i.id) ?? 0), 0))
    return { usd, usedUsd, share: usedUsd === null || usd === 0 ? null : round(usedUsd / usd) }
  }

  const active = slate.flatMap((entry) => (entry.status === 'active' ? [entry.plan] : []))
  const over = await readOverPlans(sql, options.now, found, active)
  const stateOf = ({ plan, status }: SlateEntry): PlanListEntry['state'] => {
    if (status === 'later' || status === 'paused') return 'later'
    return over.has(plan) ? 'over' : null
  }

  return {
    at: options.now.toISOString(),
    queueRead: (options.queue ?? null) !== null,
    plans: slate.map((entry): PlanListEntry => {
      const product = productOfPlan(read, entry.plan)
      const issues = counted.filter((issue) => issue.plan === entry.plan)
      const figure = figureOf({
        issues,
        plans: 1,
        shipped7d: shipped.get(product) ?? 0,
        criticalPathDays: paths.get(entry.plan) ?? 0,
      })
      const standing = (stands: Counted['stands']): number => issues.filter((i) => i.stands === stands).length
      return {
        plan: entry.plan,
        product,
        status: entry.status,
        state: stateOf(entry),
        rank: entry.rank,
        days: figure.days,
        supply: figure.supply,
        ready: figure.ready,
        blocked: {
          work: figure.workBlocked,
          gate: standing('gate'),
          owner: standing('owner'),
          stranded: standing('stranded'),
        },
        held: standing('held'),
        criticalPathDays: figure.criticalPathDays,
        appetite: appetiteOf(entry.plan),
      }
    }),
  }
}
