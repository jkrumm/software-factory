import {
  HORIZON_WINDOW_DAYS,
  horizonOf,
  type HorizonFigure,
  type HorizonModel,
  type PlanListEntry,
  type PlanListModel,
  type ReadyClass,
} from '@software-factory/contract'
import { servedFolderRows } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { SlateEntry } from '../domains/planning/slate.ts'
import { issueId } from '../kernel/ids.ts'
import type { PlanEventKind } from '../kernel/plan-status.ts'
import { readChain } from './chain.ts'
import type { QueueReasons } from './flow.ts'
import { costOfIssueAttempts, factsOf } from './kpis-seats.ts'
import { readFolderRows } from './plan-rows.ts'
import { type Products, productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { readReady } from './ready.ts'
import { readLeadSeats } from './seats.ts'
import { readShipSplit } from './ship-split.ts'
import { readStoredPlanFiles } from './stored-plan-files.ts'
import { percentile, windowOf } from './stats.ts'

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
}

const PlanIssueRow = z.object({ id: z.string(), plan: z.string().nullable(), open: z.boolean() })
const StatusRow = z.object({ plan_id: z.string(), kind: z.string() })
const PlanRow = z.object({ id: z.string(), appetite: z.unknown() })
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
    const below = node.blockers.reduce((most, blocker) => Math.max(most, finish(blocker)), 0)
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
    for (const { row, plan } of servedFolderRows(
      folderRows.get(project) ?? [],
      new Set(rows.flatMap((r) => r.key ?? [])),
    ))
      if (row.issue !== undefined) adopted.set(issueId(row.issue), `${project}/${plan}`)
    for (const row of rows) {
      if (row.issue !== undefined) adopted.set(issueId(row.issue), id)
      else if (!filedKeys.has(`${project}:${row.key ?? ''}`)) unfiled.push(id)
    }
  }
  return { adopted, unfiled }
}

/** The projects that are no work repo, the products, the plans in play and every Issue of a plan of one of them. */
async function plansRead(sql: SQL, options: HorizonOptions) {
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
    sql`SELECT id, appetite FROM factory.plans` as Promise<unknown[]>,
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
    /** the plans that stand with or without an open Issue: folder plans not closed, plan files with a row not yet filed */
    standing: [...plans.map((p) => p.id).filter((id) => !closed.has(id)), ...files.unfiled.filter(visible)],
  }
}

const productOfPlan = (products: Products, plan: string): string => products.productOf(plan.slice(0, plan.indexOf('/')))

interface Reading {
  read: Awaited<ReturnType<typeof plansRead>>
  counted: Counted[]
  /** the critical path in days of each plan that has one */
  paths: Map<string, number>
  shipped: Map<string, number>
}

/** The median working days of a closed Issue of the window by its seat tier; the lead row's for a tier unknown. */
async function workingDays(sql: SQL, now: Date): Promise<(tier: string | null) => number> {
  const facts = (await factsOf(sql, windowOf(now, HORIZON_WINDOW_DAYS), now)).filter((f) => f.cycle_ms !== null)
  const median = (list: typeof facts): number | null =>
    percentile(
      list.map((f) => f.working_ms),
      0.5,
    )
  const fallback = median(facts.filter((f) => f.seat === 'lead')) ?? median(facts) ?? 0
  const byTier = new Map<string, number>()
  for (const tier of new Set(facts.flatMap((f) => (f.tier === null ? [] : [f.tier]))))
    byTier.set(tier, median(facts.filter((f) => f.tier === tier)) ?? fallback)
  return (tier) => ((tier === null ? undefined : byTier.get(tier)) ?? fallback) / DAY_MS
}

async function reading(sql: SQL, options: HorizonOptions): Promise<Reading> {
  const { now } = options
  const queue = options.queue ?? null
  const read = await plansRead(sql, options)
  const [ready, chain, split, daysOf] = await Promise.all([
    readReady(sql, {
      now,
      queue,
      explain: true,
      groups: { order: [], of: () => 'Other' },
      productsFile: options.productsFile,
    }),
    readChain(sql, now, { queue: queue ?? undefined }),
    readShipSplit(sql, { now, days: HORIZON_WINDOW_DAYS, projects: read.open }),
    workingDays(sql, now),
  ])

  const readyIds = new Set(ready.ready.map((r) => r.issue))
  const classOf = new Map<string, ReadyClass>()
  /** days from now to the date a date wait ends, by the Issue behind it */
  const dated = new Map<string, number>()
  for (const root of ready.roots ?? [])
    for (const issue of root.issues) {
      classOf.set(issue, root.class)
      // a plan's date gate is stored with no due time: its date is the ref
      const gate = root.class === 'gate' && root.gate?.kind === 'date' ? root.gate : null
      const at = Date.parse(gate?.nextCheck ?? gate?.ref ?? '')
      if (!Number.isNaN(at)) dated.set(issue, Math.max(0, (at - now.getTime()) / DAY_MS))
    }
  const counted = read.issues
    .filter((row) => row.open)
    .map((row): Counted => ({
      id: row.id,
      plan: row.plan,
      stands: readyIds.has(row.id) ? 'ready' : (classOf.get(row.id) ?? null),
    }))

  // what moves on its own: ready, running, behind work or behind a date; an owner's wait, a hold or a stop ends no date
  const moves = (id: string): boolean => {
    const stands = classOf.get(id)
    return stands === undefined || stands === 'work' || dated.has(id)
  }
  const openIssues = chain.nodes.filter((node) => node.kind === 'issue' && node.state !== 'closed')
  const seats = await readLeadSeats(
    sql,
    openIssues.map((node) => node.id),
  )
  const blockers = new Map<string, string[]>()
  for (const edge of chain.edges)
    if (!edge.closed) blockers.set(edge.from, [...(blockers.get(edge.from) ?? []), edge.to])
  const nodes = new Map<string, PathNode>(
    chain.nodes
      .filter((node) => node.state !== 'closed')
      .map((node) => {
        const works = node.kind === 'issue' && moves(node.id)
        const date = node.notBefore ? Math.max(0, (Date.parse(node.notBefore) - now.getTime()) / DAY_MS) : 0
        return [
          node.id,
          {
            days: works ? daysOf(seats.get(node.id)?.tier ?? null) : 0,
            notBefore: Math.max(date, dated.get(node.id) ?? 0),
            blockers: blockers.get(node.id) ?? [],
          },
        ]
      }),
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
  return { read, counted, paths, shipped }
}

const round = (value: number): number => Math.round(value * 100) / 100

function figureOf(input: {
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

const longest = (paths: Reading['paths'], plans: readonly string[]): number =>
  plans.reduce((most, plan) => Math.max(most, paths.get(plan) ?? 0), 0)

/** The days of planned supply per product (every product of a project the factory knows) and in all. */
export async function readHorizon(sql: SQL, options: HorizonOptions): Promise<HorizonModel> {
  const found = await reading(sql, options)
  const { read, counted, paths, shipped } = found
  const plans = planIds(found)
  const names = [...new Set(read.open.map((p) => read.products.productOf(p.name)))].sort()
  const products = names.map((product) => {
    const own = plans.filter((plan) => productOfPlan(read.products, plan) === product)
    return {
      product,
      ...figureOf({
        issues: counted.filter((issue) => own.includes(issue.plan)),
        plans: own.length,
        shipped7d: shipped.get(product) ?? 0,
        criticalPathDays: longest(paths, own),
      }),
    }
  })
  return {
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
}

/** The slate (`domains/planning/slate.ts`), handed in: `read/` imports no domain code. */
export type SlateOf = (
  plans: readonly string[],
  events: readonly { kind: PlanEventKind; plan: string; above: string | null }[],
) => SlateEntry[]

/** The slate as a table: one line per plan in rank order, the unranked after them. */
export async function readPlanList(
  sql: SQL,
  options: HorizonOptions & { slate: SlateOf; product?: string | undefined },
): Promise<PlanListModel> {
  const found = await reading(sql, options)
  const { read, counted, paths, shipped } = found
  const rows: unknown[] = await sql`SELECT plan_id, kind, above FROM factory.plan_events ORDER BY id`
  const events = rows.map((raw) => {
    const row = PlanEventRow.parse(raw)
    return { plan: row.plan_id, kind: row.kind as PlanEventKind, above: row.above }
  })
  const slate = options
    .slate(planIds(found), events)
    .filter((entry) => options.product === undefined || productOfPlan(read.products, entry.plan) === options.product)

  const appetites = new Map(
    read.plans.flatMap((row) => {
      const parsed = Appetite.safeParse(typeof row.appetite === 'string' ? JSON.parse(row.appetite) : row.appetite)
      return parsed.success ? [[row.id, parsed.data.usd] as const] : []
    }),
  )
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

  return {
    at: options.now.toISOString(),
    queueRead: (options.queue ?? null) !== null,
    plans: slate.map((entry): PlanListEntry => {
      const product = productOfPlan(read.products, entry.plan)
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
