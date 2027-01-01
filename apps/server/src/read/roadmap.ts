import type { SQL } from 'bun'
import { homedir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import {
  type ChainModel,
  healthOf,
  HORIZON_SCALE_DAYS,
  HORIZON_TARGET_DAYS,
  PLAN_COMMAND,
  PLAN_SHIPPED_OUTCOMES,
  type HorizonFigure,
  type HorizonFigures,
  pulseStateOf,
  reasonOf,
  type RoadmapFolded,
  type RoadmapModel,
  type RoadmapNext,
  type RoadmapProduct,
  type RoadmapStrip,
  type RoadmapToPlan,
  type ShipSplitModel,
  type WorkInput,
  isHoldKind,
  ON_YOU_WORD,
} from '@software-factory/contract'
import { projectOf } from '../kernel/project-of.ts'
import { readChain } from './chain.ts'
import { QueueRow, liveQueueRows, queueKindOf, type QueueReasons, readOpenIssueRows } from './flow.ts'
import { readHorizonDated } from './horizon.ts'
import { type LaterPlanFacts, namedLater, readLaterPlans } from './later-plans.ts'
import { readAgentPauses } from './set-by-you.ts'
import { loadProjects } from './project-page.ts'
import type { ProjectGroups } from './project-groups.ts'
import type { SeatTable } from './seats.ts'
import { isProductEntry, type ProductProject, type Products, productOfStored, productsOf } from './products.ts'
import { type OwnerGateWait, plural, productRootsOf, SWITCHES } from './roadmap-roots.ts'
import { readShipSplit } from './ship-split.ts'
import { reportCauseOnce } from './report-cause.ts'

/**
 * The roadmap (`GET /v1/roadmap`): one row per product with the strip of its plan rows, its horizon (`horizon.ts`), its
 * health, its root wait and next row, and the products to plan. `roadmapOf` is pure over facts; `readRoadmap` reads them. A work repo is never on it: its plans, rows and ships
 * are dropped before anything is counted, so no caller sees one.
 */

const WEEK_DAYS = 7
/** How long after its month's first day a later plan's opened window is still said. */
const WINDOW_GRACE_DAYS = 7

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
  /** the plans in phase later, work repos' left out */
  later: readonly LaterPlanFacts[]
  /** the plan each folder row is in, `<project>/<plan>` by `project:key` */
  rowPlans?: ReadonlyMap<string, string>
  /** the product each plan row builds, by `project:key`; a row absent is the product of its plan's project */
  rowProducts?: ReadonlyMap<string, string>
  /** the open Issues by id */
  issues: ReadonlyMap<string, RoadmapIssue>
  products: Products
  groups: ProjectGroups
  split: ShipSplitModel
  /** the days of planned supply per product and in all, as the horizon read gives them */
  horizon: HorizonFigures
  /** the live drains: when each was set, by project ('' is the whole queue's) */
  drains: ReadonlyMap<string, Date>
  /** the Issues a chat's agent paused on its own: not the owner's pause */
  agentPauses?: ReadonlySet<string>
  /** the chain across projects: who waits behind whom */
  chain: Pick<ChainModel, 'nodes' | 'edges'>
  /** the queued Issues in the order they start; one that is missing goes last */
  queueOrder: readonly string[]
  /** the open owner gate of each Issue it holds out of the queue */
  gates: ReadonlyMap<string, OwnerGateWait>
  /** the Issues the horizon holds as waiting on a date: not runnable days, counted apart */
  datedIssues?: ReadonlySet<string>
}

type StripClass = Exclude<keyof RoadmapStrip, 'done'>
type Count = StripClass | 'done' | 'stopped'

const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/** An unknown kind is no reason to fail the whole read: it stands under none. */
function reasonRow(issue: RoadmapIssue): ReturnType<typeof reasonOf> {
  try {
    return reasonOf(issue)
  } catch {
    return null
  }
}

/** Where an open Issue stands: running or checking, on an owner gate, held on purpose, ready, or waiting (on a person, or on the factory or a clock). */
function issueClass(issue: RoadmapIssue, gated: boolean): StripClass {
  const reason = reasonRow(issue)?.kind
  if (gated && reason !== undefined && !SWITCHES.has(reason)) return 'onYou'
  switch (pulseStateOf({ state: issue.state, queueKind: issue.queueKind ?? null })) {
    case 'running':
    case 'proving':
      return 'inWork'
    case 'held':
      // held on purpose; another thing it cannot start for yet is the factory's to end
      return isHoldKind(issue.queueKind) ? 'held' : 'waitingFactory'
    case 'ready':
      return 'ready'
    case 'waiting':
      return reasonRow(issue)?.word === ON_YOU_WORD ? 'onYou' : 'waitingFactory'
  }
}

/** The class of one row; `stopped` is a row whose Issue closed without shipping. */
function rowClass(row: RoadmapPlanRow, { issues, gates }: RoadmapFacts): Count {
  switch (row.state) {
    case 'done':
      return row.outcome === null || SHIPPED.has(row.outcome) ? 'done' : 'stopped'
    case 'open': {
      const issue = row.issue === null ? undefined : issues.get(row.issue)
      return issue ? issueClass(issue, gates.has(row.issue ?? '')) : 'waitingFactory'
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
  /** the open rows in plan order, with the chain node each is */
  open: OpenRow[]
}

interface OpenRow {
  /** `project:key` */
  key: string
  node: string
  count: StripClass
}

/**
 * The chain without the work, each node's repo as its project's name (`projectOf`: a stored repo may be a path). A node
 * whose repo or plan is no open project's goes, and every edge on it.
 */
function openChain(chain: RoadmapFacts['chain'], projects: readonly ProductProject[]): RoadmapFacts['chain'] {
  const open = new Set(projects.filter((p) => !p.work).map((p) => p.name))
  const nodes = chain.nodes.flatMap((node) => {
    const repo = node.repo === null ? undefined : projectOf(projects, node.repo)?.name
    if (repo === undefined || !open.has(repo)) return []
    return node.kind === 'row' && !open.has(node.id.split(':')[1] ?? '') ? [] : [{ ...node, repo }]
  })
  const kept = new Set(nodes.map((node) => node.id))
  return { nodes, edges: chain.edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to)) }
}

function nextOf(
  rows: readonly OpenRow[],
  named: ReadonlyMap<string, { title: string; short: string }>,
  facts: RoadmapFacts,
): RoadmapNext | null {
  const place = new Map(facts.queueOrder.map((issue, at) => [issue, at] as const))
  const at = (row: OpenRow): number => place.get(row.node) ?? facts.queueOrder.length
  const ready = rows.filter((row) => row.count === 'ready')
  const issue = ready.filter((row) => !row.node.startsWith('row:')).sort((a, b) => at(a) - at(b))[0]
  const first = issue ?? ready[0]
  if (!first) return null
  const node = named.get(first.node)
  return {
    key: first.key,
    title: node?.title ?? first.key,
    short: node?.short ?? first.key,
    state: issue ? 'ready' : 'filable',
  }
}

/** A product's horizon as the row draws it: no days where it holds neither supply nor a chain. */
const horizonCell = (figure: HorizonFigure | undefined) => {
  const days = figure && (figure.supply > 0 || figure.criticalPathDays > 0) ? round(figure.days, 1) : null
  return { days, supply: figure?.supply ?? 0, shipped7d: figure?.shipped7d ?? 0 }
}

/** The horizon, and that nothing is ready or running where that is why days of supply still read as dry. */
const dryWhy = ({ horizon, plan }: RoadmapProduct): string => {
  const figure = `${plural(horizon.days ?? 0, 'day')}, ${plural(horizon.supply, 'Issue')} of supply`
  return plan.strip.ready + plan.strip.inWork === 0 ? `${figure}, none ready or running` : figure
}

const noPlanWhy = (ships: { planned: number; shipped: number }): string => {
  if (ships.shipped === 0) return 'no open row, nothing shipped'
  return `no open row, ${ships.shipped} shipped, ${ships.planned === 0 ? 'all upkeep' : `${ships.planned} planned`}`
}

/** A window opens on its month's first day and is said for `WINDOW_GRACE_DAYS` after it (UTC). */
const windowOpened = ({ window }: LaterPlanFacts, now: Date): boolean =>
  window?.from === now.toISOString().slice(0, 'YYYY-MM'.length) && now.getUTCDate() <= 1 + WINDOW_GRACE_DAYS

/**
 * The nodes that wait on a date, each with the earliest date ahead it waits for (null: the horizon holds it on a date the
 * chain does not state): dated ahead themselves (`notBefore`), held by the horizon on a date, or behind an open edge to one.
 */
function datedNodesOf(
  chain: RoadmapFacts['chain'],
  now: Date,
  horizonDated: ReadonlySet<string>,
): Map<string, string | null> {
  const dated = new Map<string, string | null>()
  for (const id of horizonDated) dated.set(id, null)
  for (const node of chain.nodes)
    if (node.notBefore !== null && Date.parse(node.notBefore) > now.getTime()) dated.set(node.id, node.notBefore)
  let changed = true
  while (changed) {
    changed = false
    for (const edge of chain.edges) {
      if (edge.closed || !dated.has(edge.to)) continue
      const via = dated.get(edge.to) ?? null
      const known = dated.get(edge.from)
      const update = known === undefined || (via !== null && (known === null || Date.parse(via) < Date.parse(known)))
      if (!update) continue
      dated.set(edge.from, via ?? known ?? null)
      changed = true
    }
  }
  return dated
}

/** The open rows that wait on a date, and the next date ahead among them: not runnable supply, so not in the horizon. */
function datedOf(
  rows: readonly OpenRow[],
  dates: ReadonlyMap<string, string | null>,
): { rows: number; next: string | null } {
  const waiting = rows.filter((row) => dates.has(row.node))
  const ahead = waiting.flatMap((row) => {
    const date = dates.get(row.node)
    return date ? [date] : []
  })
  ahead.sort((a, b) => Date.parse(a) - Date.parse(b))
  return { rows: waiting.length, next: ahead[0] ?? null }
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
    const tally: Tally = {
      name,
      projects: [],
      homes: [],
      targets: [],
      strip: emptyStrip(),
      pruned: 0,
      rows: 0,
      open: [],
    }
    tallies.set(name, tally)
    return tally
  }
  // every non-work project is in a product, planned or not
  for (const project of open) tallyOf(productOfProject(project.name)).projects.push(project.name)
  for (const plan of facts.plans) {
    if (work.has(plan.project) || !open.some((p) => p.name === plan.project)) continue
    const home = tallyOf(productOfProject(plan.project))
    home.pruned += plan.pruned
    let openRows = 0
    for (const row of plan.rows) {
      const key = `${plan.project}:${row.key}`
      const tally = tallyOf(facts.rowProducts?.get(key) ?? productOfProject(plan.project))
      tally.rows++
      const count = rowClass(row, facts)
      if (count === 'stopped') continue
      tally.strip[count]++
      if (count !== 'done') {
        openRows++
        tally.open.push({ key, node: row.state === 'open' && row.issue !== null ? row.issue : `row:${key}`, count })
      }
      if (row.target !== null && !work.has(row.target) && !tally.targets.includes(row.target))
        tally.targets.push(row.target)
    }
    if (openRows > 0 && !home.homes.includes(plan.project)) home.homes.push(plan.project)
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
  const horizons = new Map(facts.horizon.products.map((p) => [p.product, p] as const))

  const chain = openChain(facts.chain, facts.projects)
  const named = new Map(chain.nodes.map((node) => [node.id, node] as const))
  const { now, issues, drains, gates } = facts
  const rootsFor = productRootsOf({ now, chain, issues, drains, gates })
  // the open rows that wait on a date, counted apart from the runnable horizon (`dated`)
  const datedNodes = datedNodesOf(chain, now, facts.datedIssues ?? new Set())
  const drained = (projects: readonly string[]): boolean => ['', ...projects].some((p) => facts.drains.has(p))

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
    const members = new Set([
      ...tally.open.map((row) => row.node),
      ...chain.nodes
        .filter(
          (node) => node.kind === 'issue' && facts.issues.has(node.id) && tally.projects.includes(node.repo ?? ''),
        )
        .map((node) => node.id),
    ])
    const { root, reason, behindYou } = rootsFor(members, tally.projects)
    // a row behind a wait only the owner ends is on him: no supply of the factory's, nor held for its own sake
    for (const row of tally.open) {
      if (!behindYou.has(row.node)) continue
      const issue = facts.issues.get(row.node)
      const chained = row.count === 'held' && issue !== undefined && reasonRow(issue)?.kind === 'chain'
      if (row.count !== 'waitingFactory' && !chained) continue
      strip[row.count]--
      strip.onYou++
    }
    const ships = shipFigures(tally.projects)
    const horizon = horizonCell(horizons.get(tally.name))
    const done = strip.done + tally.pruned
    placed(label).products.push({
      name: tally.name,
      repos: [
        ...new Set([...products.reposOf(tally.name).filter((r) => !work.has(r)), ...tally.projects, ...tally.targets]),
      ],
      homeProjects: tally.homes,
      plan: { done, total: done + openRows, label: `${done}/${done + openRows}`, strip },
      horizon: { ...horizon, offScale: horizon.days !== null && horizon.days > HORIZON_SCALE_DAYS },
      dated: datedOf(tally.open, datedNodes),
      week: week.map((day) => ({
        day,
        planned: ships.own.reduce((sum, p) => sum + (p.days.find((d) => d.day === day)?.planned ?? 0), 0),
        upkeep: ships.own.reduce((sum, p) => sum + sumOf(p.days.find((d) => d.day === day)?.upkeep ?? {}), 0),
      })),
      shipped7d: ships.shipped,
      planned7d: ships.planned,
      plannedShare: shareOf(ships.planned, ships.shipped),
      root,
      next: nextOf(tally.open, named, facts),
      health: healthOf({
        pausedByOwner:
          drained(tally.projects) ||
          reason === 'drain' ||
          (reason === 'paused' && !facts.agentPauses?.has(root?.ref ?? '')),
        rootEndsWithYou: root?.kind === 'you',
        openRows,
        readyOrInWork: strip.inWork + strip.ready,
        horizonDays: horizon.days,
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
  const toPlanOf = (product: string, health: RoadmapToPlan['health'], why: string): RoadmapToPlan => ({
    product,
    health,
    why,
    start: `${PLAN_COMMAND} ${products.reposOf(product).find((repo) => !products.isWork(repo)) ?? product}`,
  })
  const laterOfProduct = Map.groupBy(facts.later, (plan) => plan.product)
  const laterIds = new Set(facts.later.map((plan) => plan.plan))
  // a later plan's rows wait in the strip and are no open work until it is promoted; one with an Issue already is
  const onlyLater = (t: Tally | undefined): t is Tally =>
    !!t?.open.every((row) => row.node.startsWith('row:') && laterIds.has(facts.rowPlans?.get(row.key) ?? ''))
  const release = (plan: LaterPlanFacts, health: 'later' | 'window', why: string): RoadmapToPlan => ({
    product: plan.product,
    health,
    why,
    start: `factory plan promote ${plan.plan}`,
  })
  // a product with no open row: its later plan is what comes next, so it never lacks a plan
  const unplanned = (t: Tally): RoadmapToPlan[] => {
    if (drained(t.projects)) return []
    const next = namedLater(laterOfProduct.get(t.name) ?? [])
    // an opened window says it instead
    if (next) return windowOpened(next, now) ? [] : [release(next, 'later', `next: ${next.name}`)]
    if (t.rows === 0 && t.pruned === 0) return []
    return [toPlanOf(t.name, 'noPlan', noPlanWhy(shipFigures(t.projects)))]
  }
  const windows = (names: readonly string[]): RoadmapToPlan[] =>
    names
      .toSorted((a, b) => a.localeCompare(b, 'en'))
      .flatMap((name) =>
        (laterOfProduct.get(name) ?? [])
          .filter((plan) => windowOpened(plan, now))
          .toSorted((a, b) => a.name.localeCompare(b.name, 'en'))
          .map((plan) =>
            release(plan, 'window', `${plan.name}'s window opened: promote it, move the window or leave it`),
          ),
      )
  const toPlan = groups.order.flatMap((label) => {
    const entry = grouped.get(label)
    if (!entry) return []
    return [
      ...[...entry.products].sort(slate).flatMap((p) => {
        const tally = tallies.get(p.name)
        if (onlyLater(tally)) return unplanned(tally)
        return p.health === 'runsDry' ? [toPlanOf(p.name, p.health, dryWhy(p))] : []
      }),
      // a worked-off plan is `no plan`, unless a later plan waits or a switch of the owner's covers it
      ...entry.folded.toSorted((a, b) => a.name.localeCompare(b.name, 'en')).flatMap(unplanned),
      ...windows([...entry.products, ...entry.folded].map((p) => p.name)),
    ]
  })
  return {
    toPlan,
    at: facts.now.toISOString(),
    target: { home: HORIZON_TARGET_DAYS.home, away: HORIZON_TARGET_DAYS.away, scaleDays: HORIZON_SCALE_DAYS },
    fleet: horizonCell(facts.horizon.all),
    groups: groups.order.flatMap((label) => {
      const entry = grouped.get(label)
      if (!entry) return []
      return [{ group: label, products: [...entry.products].sort(slate), folded: foldedOf(entry.folded) }]
    }),
  }
}

const DrainRows = z.array(QueueRow)

const OwnerGateRow = z.object({
  id: z.coerce.number().int(),
  issue_id: z.string(),
  ref: z.string(),
  default_answer: z.string().nullable(),
  due: z.date().nullable(),
  created_at: z.date(),
})

/** The open owner gate of each Issue the queue has not started: its oldest, where a row wrote more than one. */
async function readOwnerGates(sql: SQL): Promise<RoadmapFacts['gates']> {
  const rows: unknown[] = await sql`
    SELECT g.id, g.issue_id, g.ref, g.default_answer, g.due, g.created_at
    FROM factory.planning_gates g JOIN factory.issues i ON i.id = g.issue_id AND i.state IN ('queued', 'settling')
    WHERE g.kind = 'owner' AND g.passed_at IS NULL
    ORDER BY g.created_at DESC, g.id DESC`
  // newest first, so the oldest of an Issue is the one the map keeps
  return new Map(
    rows.map((raw) => {
      const { issue_id, id, ref, default_answer, due, created_at } = OwnerGateRow.parse(raw)
      return [issue_id, { id, question: ref, createdAt: created_at, defaultAnswer: default_answer, due }]
    }),
  )
}

/** The owner's drains as the capacity use case reads them now: a drain past its end is no drain. */
export async function readDrains(sql: SQL, now: Date): Promise<RoadmapFacts['drains']> {
  const rows: unknown[] =
    await sql`SELECT project, state, prio, set_at, set_by, reason, until, paused FROM factory.capacity_queue_states`
  const live = liveQueueRows(DrainRows.parse(rows), now).filter((row) => row.state === 'drain')
  return new Map(live.map((row) => [row.project, row.set_at]))
}

/** The private overlay: products the owner keeps beside the settings, for repos this public file does not name. */
const DEFAULT_PRODUCTS_OVERLAY = join(homedir(), '.config', 'factory', 'products.json')

const readJson = async (path: string): Promise<unknown> => {
  try {
    return await Bun.file(path).json()
  } catch {
    return null
  }
}

const productsListOf = (file: unknown): unknown[] => {
  const parsed = z.object({ products: z.array(z.unknown()) }).safeParse(file)
  return parsed.success ? parsed.data.products : []
}

/**
 * `config/products.json` as it is on disk, then the overlay's products after its own (a product named twice merges in
 * `productsOf`). A missing or unreadable file means every project is its own product; an overlay that does not parse is ignored.
 */
export async function readProductsFile(path: string, overlay: string = DEFAULT_PRODUCTS_OVERLAY): Promise<unknown> {
  const [tracked, extra] = await Promise.all([readJson(path), readJson(overlay)])
  const added = productsListOf(extra).filter(isProductEntry)
  if (added.length === 0) return tracked
  return { products: [...productsListOf(tracked), ...added] }
}

/** A product filter as the reads match it: a key becomes its product's name; anything else passes as typed. */
export async function productNamed(
  path: string,
  typed: string | undefined,
  /** the open projects: a repo no product lists is a product of its own, and has its key */
  projects: () => Promise<readonly { name: string }[]>,
): Promise<string | undefined> {
  if (typed === undefined) return undefined
  const [file, open] = await Promise.all([readProductsFile(path), projects()])
  const own = open.map(({ name }) => ({ name, repo: '', work: false }))
  return productsOf(file, { order: [], of: () => 'Other' }, own).named(typed) ?? typed
}

const AboutRow = z.object({ project: z.string(), key: z.string(), plan: z.string(), about: z.unknown() })

/**
 * The product each folder row builds (the plan's first stored `about` repo that is an open project, else its own project)
 * and the plan it is in, both by `project:key`.
 */
async function readRowProducts(
  sql: SQL,
  products: Products,
  open: ReadonlySet<string>,
): Promise<Required<Pick<RoadmapFacts, 'rowProducts' | 'rowPlans'>>> {
  const rows: unknown[] = await sql`
    SELECT r.project, r.key, r.plan, p.about FROM factory.plan_rows r
    JOIN factory.plans p ON p.id = r.project || '/' || r.plan WHERE r.plan <> ''`
  const parsed = rows.map((raw) => AboutRow.parse(raw))
  return {
    rowProducts: new Map(
      parsed.map((row) => [
        `${row.project}:${row.key}`,
        productOfStored(products, { about: row.about, project: row.project, open }),
      ]),
    ),
    rowPlans: new Map(parsed.map((row) => [`${row.project}:${row.key}`, `${row.project}/${row.plan}`])),
  }
}

/** The roadmap over the database, the plans the planning use case derived and the queue reasons. Read-only SQL. */
export async function readRoadmap(
  sql: SQL,
  options: {
    now: Date
    plans: RoadmapPlans
    queue?: QueueReasons | null
    /** the queued Issues in the order they start; absent, the oldest first */
    queueOrder?: readonly string[] | null
    groups: ProjectGroups
    productsFile: unknown
    /** the horizon a caller already read; absent, it is read here */
    horizon?: HorizonFigures
    /** the unredacted chain the caller read with the same `now` and `queue`; absent, it is read here */
    chain?: ChainModel | undefined
    seatTable?: SeatTable | undefined
  },
): Promise<RoadmapModel> {
  const { now } = options
  const loaded = await loadProjects(sql)
  const projects = loaded.map((p) => ({ name: p.name, repo: p.repo, work: p.work }))
  const chain = options.chain ?? (await readChain(sql, now, { queue: options.queue ?? undefined }))
  const [plans, issues, drains, gates, split, horizonRead, agentPauses] = await Promise.all([
    options.plans().catch((error: unknown) => {
      reportCauseOnce('roadmap.plans', error)
      return []
    }),
    readOpenIssueRows(sql),
    readDrains(sql, now),
    readOwnerGates(sql),
    readShipSplit(sql, { now, days: WEEK_DAYS, projects: projects.filter((p) => !p.work) }),
    options.horizon
      ? { model: options.horizon, dated: new Set<string>() }
      : readHorizonDated(sql, {
          now,
          queue: options.queue,
          productsFile: options.productsFile,
          seatTable: options.seatTable,
          chain,
        }),
    readAgentPauses(sql),
  ])
  const kindOf = queueKindOf(options.queue ?? undefined)
  const products = productsOf(options.productsFile, options.groups, projects)
  const open = new Set(projects.filter((p) => !p.work).map((p) => p.name))
  const { rowProducts, rowPlans } = await readRowProducts(sql, products, open)
  return roadmapOf({
    now,
    projects,
    plans,
    later: await readLaterPlans(sql, { now, products, open }),
    rowProducts,
    rowPlans,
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
    products,
    groups: options.groups,
    split,
    horizon: horizonRead.model,
    datedIssues: horizonRead.dated,
    drains,
    agentPauses,
    gates,
    chain,
    queueOrder: options.queueOrder ?? issues.map((row) => row.id),
  })
}
