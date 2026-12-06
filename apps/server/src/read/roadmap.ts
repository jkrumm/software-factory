import type { SQL } from 'bun'
import * as z from 'zod'
import {
  healthOf,
  HORIZON_SCALE_DAYS,
  HORIZON_TARGET_DAYS,
  horizonDaysOf,
  PLAN_SHIPPED_OUTCOMES,
  pulseStateOf,
  reasonOf,
  type RoadmapFolded,
  type RoadmapModel,
  type RoadmapProduct,
  type RoadmapStrip,
  type ShipSplitModel,
  type WorkInput,
} from '@software-factory/contract'
import { QueueRow, liveQueueRows, queueKindOf, type QueueReasons, readOpenIssueRows } from './flow.ts'
import { loadProjects } from './project-page.ts'
import type { ProjectGroups } from './project-groups.ts'
import { type ProductProject, type Products, productsOf } from './products.ts'
import { readShipSplit } from './ship-split.ts'

/**
 * The roadmap (`GET /v1/roadmap`): one row per product with the strip of its plan rows, the horizon of its supply and its
 * health. `roadmapOf` is pure over facts; `readRoadmap` reads them. A work repo is never on it: its plans, rows and ships
 * are dropped before anything is counted, so no caller sees one.
 */

const WEEK_DAYS = 7

/** A plan row as the roadmap needs it: the planning use case's `RowStatus` (`app/roadmap-plans.ts` maps it). */
export interface RoadmapPlanRow {
  key: string
  state: 'done' | 'open' | 'filable' | 'waiting'
  /** the row's Issue, once there is one */
  issue: string | null
  /** why a waiting row waits */
  reason: string | null
  /** how a done row's Issue closed */
  outcome: string | null
  /** the project the row's Issue is filed in; null when the row names a project nobody knows */
  target: string | null
}

export interface RoadmapPlan {
  project: string
  /** done rows that left the plan file */
  pruned: number
  rows: readonly RoadmapPlanRow[]
}

/** Where the plans come from; the one seam the plan-storage change re-points. Failing, the roadmap has no open plan. */
export type RoadmapPlans = () => Promise<readonly RoadmapPlan[]>

/** An open Issue as the strip reads it. */
export type RoadmapIssue = WorkInput

export interface RoadmapFacts {
  now: Date
  projects: readonly ProductProject[]
  plans: readonly RoadmapPlan[]
  /** the open Issues by id */
  issues: ReadonlyMap<string, RoadmapIssue>
  products: Products
  groups: ProjectGroups
  split: ShipSplitModel
  /** the owner's drains: the whole queue, or these projects */
  drain: { all: boolean; projects: ReadonlySet<string> }
}

type StripClass = Exclude<keyof RoadmapStrip, 'done'>
type Count = StripClass | 'done' | 'stopped'

const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/** A reason that ends with the owner (`REASONS`); an unknown kind is no reason to fail the whole read. */
function endsWithYou(issue: RoadmapIssue): boolean {
  try {
    return reasonOf(issue)?.ends === 'you'
  } catch {
    return false
  }
}

/** Where an open Issue stands: running or checking, held on purpose, ready, or waiting (on a person, or on the factory or a clock). */
function issueClass(issue: RoadmapIssue): StripClass {
  switch (pulseStateOf({ state: issue.state, queueKind: issue.queueKind ?? null })) {
    case 'running':
      return 'inWork'
    case 'held':
      return 'held'
    case 'ready':
      return 'ready'
    case 'waiting':
      return endsWithYou(issue) ? 'onYou' : 'waitingFactory'
  }
}

/** The class of one row; `stopped` is a row whose Issue closed without shipping. */
function rowClass(row: RoadmapPlanRow, issues: ReadonlyMap<string, RoadmapIssue>): Count {
  switch (row.state) {
    case 'done':
      return row.outcome === null || SHIPPED.has(row.outcome) ? 'done' : 'stopped'
    case 'open': {
      const issue = row.issue === null ? undefined : issues.get(row.issue)
      return issue ? issueClass(issue) : 'waitingFactory'
    }
    case 'filable':
      return 'ready'
    case 'waiting':
      return row.reason?.startsWith('held:') ? 'held' : 'waitingFactory'
  }
}

const emptyStrip = (): RoadmapStrip => ({ done: 0, inWork: 0, ready: 0, waitingFactory: 0, onYou: 0, held: 0 })
const round = (value: number, places: number): number => Math.round(value * 10 ** places) / 10 ** places
const sumOf = (counts: Record<string, number>): number => Object.values(counts).reduce((sum, count) => sum + count, 0)
const shareOf = (planned: number, shipped: number): number | null =>
  shipped === 0 ? null : round(planned / shipped, 2)

interface Tally {
  name: string
  projects: string[]
  homes: string[]
  targets: string[]
  strip: RoadmapStrip
  pruned: number
  /** any row of any plan, stopped ones too: a plan has existed */
  rows: number
}

/** The roadmap as of `facts.now`: the products with an open row in their group's slate order, the rest folded. */
export function roadmapOf(facts: RoadmapFacts): RoadmapModel {
  const { products, groups, split } = facts
  const work = new Set(facts.projects.filter((p) => p.work).map((p) => p.name))
  const open = facts.projects.filter((p) => !p.work)
  const productOfProject = (project: string): string => products.productOf(project)

  const tallies = new Map<string, Tally>()
  const tallyOf = (name: string): Tally => {
    const found = tallies.get(name)
    if (found) return found
    const tally: Tally = { name, projects: [], homes: [], targets: [], strip: emptyStrip(), pruned: 0, rows: 0 }
    tallies.set(name, tally)
    return tally
  }
  // every non-work project is in a product, planned or not
  for (const project of open) tallyOf(productOfProject(project.name)).projects.push(project.name)
  for (const plan of facts.plans) {
    if (work.has(plan.project) || !open.some((p) => p.name === plan.project)) continue
    const tally = tallyOf(productOfProject(plan.project))
    tally.pruned += plan.pruned
    tally.rows += plan.rows.length
    let openRows = 0
    for (const row of plan.rows) {
      const count = rowClass(row, facts.issues)
      if (count === 'stopped') continue
      tally.strip[count]++
      if (count !== 'done') openRows++
      if (row.target !== null && !work.has(row.target) && !tally.targets.includes(row.target))
        tally.targets.push(row.target)
    }
    if (openRows > 0 && !tally.homes.includes(plan.project)) tally.homes.push(plan.project)
  }

  const byProject = new Map(split.projects.map((p) => [p.project, p] as const))
  // The split's window of 7 times 24 hours touches 8 UTC days; the roadmap counts the last 7, so the bars and every total
  // of the row are one window and the oldest, partial day is left out of both.
  const week = split.days.slice(-WEEK_DAYS)
  const shipFigures = (projects: readonly string[]) => {
    const own = projects.flatMap((project) => byProject.get(project) ?? [])
    const days = own.flatMap((p) => p.days.filter((cell) => week.includes(cell.day)))
    const planned = days.reduce((sum, cell) => sum + cell.planned, 0)
    const shipped = days.reduce((sum, cell) => sum + cell.planned + sumOf(cell.upkeep), 0)
    return { planned, shipped, own }
  }

  const grouped = new Map<string, { products: RoadmapProduct[]; folded: Tally[] }>()
  const placed = (label: string) => {
    const found = grouped.get(label)
    if (found) return found
    const made = { products: [], folded: [] }
    grouped.set(label, made)
    return made
  }
  let fleetSupply = 0
  let fleetPlanned = 0

  for (const tally of tallies.values()) {
    const first = open.find((p) => p.name === tally.projects[0]) ?? open.find((p) => tally.projects.includes(p.name))
    // a product no project fills (a plan of a project missing from the list) has no group: it cannot be drawn
    if (!first) continue
    const label = groups.of({ name: first.name, repo: first.repo })
    const { strip } = tally
    const openRows = strip.inWork + strip.ready + strip.waitingFactory + strip.onYou + strip.held
    if (openRows === 0) {
      placed(label).folded.push(tally)
      continue
    }
    const ships = shipFigures(tally.projects)
    const plannedPerDay = round(ships.planned / WEEK_DAYS, 2)
    const supplyRows = strip.inWork + strip.ready + strip.waitingFactory
    const days = horizonDaysOf({ supplyRows, plannedPerDay: ships.planned / WEEK_DAYS })
    fleetSupply += supplyRows
    fleetPlanned += ships.planned / WEEK_DAYS
    const done = strip.done + tally.pruned
    placed(label).products.push({
      name: tally.name,
      repos: [
        ...new Set([...products.reposOf(tally.name).filter((r) => !work.has(r)), ...tally.projects, ...tally.targets]),
      ],
      homeProjects: tally.homes,
      plan: { done, total: done + openRows, label: `${done}/${done + openRows}`, strip },
      horizon: {
        days: days === null ? null : round(days, 1),
        supplyRows,
        plannedPerDay,
        offScale: days !== null && days > HORIZON_SCALE_DAYS,
      },
      week: week.map((day) => ({
        day,
        planned: ships.own.reduce((sum, p) => sum + (p.days.find((d) => d.day === day)?.planned ?? 0), 0),
        upkeep: ships.own.reduce((sum, p) => sum + sumOf(p.days.find((d) => d.day === day)?.upkeep ?? {}), 0),
      })),
      shipped7d: ships.shipped,
      planned7d: ships.planned,
      plannedShare: shareOf(ships.planned, ships.shipped),
      health: healthOf({
        pausedByOwner: facts.drain.all || tally.projects.some((p) => facts.drain.projects.has(p)),
        // the root of the most-held rows is row wv-roadmap-roots'
        rootEndsWithYou: false,
        openRows,
        readyOrInWork: strip.inWork + strip.ready,
        horizonDays: days,
        targetDays: HORIZON_TARGET_DAYS.home,
        plannedEver: tally.rows > 0 || tally.pruned > 0,
      }),
    })
  }

  // slate order until the plan-storage change brings plan rank: the most open rows first, then the name
  const openOf = (p: RoadmapProduct): number => p.plan.total - p.plan.done
  const slate = (a: RoadmapProduct, b: RoadmapProduct): number =>
    openOf(b) - openOf(a) || a.name.localeCompare(b.name, 'en')
  const foldedOf = (tallied: readonly Tally[]): RoadmapFolded | null => {
    if (tallied.length === 0) return null
    const ships = shipFigures(tallied.flatMap((t) => t.projects))
    return {
      count: tallied.length,
      names: tallied.map((t) => t.name).sort((a, b) => a.localeCompare(b, 'en')),
      shipped7d: ships.shipped,
      planned7d: ships.planned,
      plannedShare: shareOf(ships.planned, ships.shipped),
    }
  }
  return {
    at: facts.now.toISOString(),
    target: { home: HORIZON_TARGET_DAYS.home, away: HORIZON_TARGET_DAYS.away, scaleDays: HORIZON_SCALE_DAYS },
    fleet: {
      supplyRows: fleetSupply,
      plannedPerDay: round(fleetPlanned, 2),
      days: (() => {
        const days = horizonDaysOf({ supplyRows: fleetSupply, plannedPerDay: fleetPlanned })
        return days === null ? null : round(days, 1)
      })(),
    },
    groups: groups.order.flatMap((label) => {
      const entry = grouped.get(label)
      if (!entry) return []
      return [{ group: label, products: [...entry.products].sort(slate), folded: foldedOf(entry.folded) }]
    }),
  }
}

const DrainRows = z.array(QueueRow)

/** The owner's drains as the capacity use case reads them now: a drain past its end is no drain. */
async function readDrains(sql: SQL, now: Date): Promise<RoadmapFacts['drain']> {
  const rows: unknown[] =
    await sql`SELECT project, state, prio, set_at, set_by, reason, until FROM factory.capacity_queue_states`
  const live = liveQueueRows(DrainRows.parse(rows), now).filter((row) => row.state === 'drain')
  return { all: live.some((row) => row.project === ''), projects: new Set(live.map((row) => row.project)) }
}

/** `config/products.json` as it is on disk; a missing or unreadable file means every project is its own product. */
export async function readProductsFile(path: string): Promise<unknown> {
  try {
    return await Bun.file(path).json()
  } catch {
    return null
  }
}

/** The roadmap over the database, the plans the planning use case derived and the queue reasons. Read-only SQL. */
export async function readRoadmap(
  sql: SQL,
  options: {
    now: Date
    plans: RoadmapPlans
    queue?: QueueReasons | null
    groups: ProjectGroups
    productsFile: unknown
  },
): Promise<RoadmapModel> {
  const { now } = options
  const loaded = await loadProjects(sql)
  const projects = loaded.map((p) => ({ name: p.name, repo: p.repo, work: p.work }))
  const [plans, issues, drain, split] = await Promise.all([
    options.plans().catch(() => []),
    readOpenIssueRows(sql),
    readDrains(sql, now),
    readShipSplit(sql, { now, days: WEEK_DAYS, projects: projects.filter((p) => !p.work) }),
  ])
  const kindOf = queueKindOf(options.queue ?? undefined)
  return roadmapOf({
    now,
    projects,
    plans,
    issues: new Map(
      issues.map((row) => [
        row.id,
        {
          state: row.state,
          waitReason: row.wait_reason,
          queueKind: row.state === 'queued' || row.state === 'settling' ? kindOf(row.id) : null,
        },
      ]),
    ),
    products: productsOf(options.productsFile, options.groups, projects),
    groups: options.groups,
    split,
    drain,
  })
}
