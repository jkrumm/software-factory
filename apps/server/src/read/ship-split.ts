import {
  emptySeen,
  emptyUpkeep,
  FINDER_LOOPS,
  SEEN_BY,
  type SeenBy,
  type FinderLoop,
  type ShipSplitDay,
  type ShipSplitModel,
  type ShipSplitWeek,
  type ShipWent,
  type UpkeepClass,
} from '@software-factory/contract'
import { servedFolderRows } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { DigestProject } from '../kernel/digest-scope.ts'
import { issueId, type IssueId } from '../kernel/ids.ts'
import { projectOf } from '../kernel/project-of.ts'
import { readFolderRows } from './plan-rows.ts'
import { readStoredPlanFiles } from './stored-plan-files.ts'
import { issuePlanRows } from '../adapters/postgres/issue-plan.ts'

/**
 * What shipped, planned or upkeep, per project and UTC day. The Issues are the digest's shipped ones (`shippedSince`, so a project's
 * count equals `done7d` of the project index over the same 7 days); an Issue of no project is left out as that read leaves it.
 * Read-only SQL; the classes are the contract's (`UPKEEP_CLASSES`).
 */

const DAY_MS = 24 * 3_600_000

const FiledRow = z.object({ issue_id: z.string(), row_key: z.string() })
const Finder = z.object({ issue_id: z.string(), loop: z.enum(FINDER_LOOPS) })
const Origin = z.object({ issue_id: z.string(), origin: z.string().nullable() })

/** The class of an Issue that is no plan row's: its finder's loop first, then its origin. */
function upkeepClass(input: { origin: string | null; loop: FinderLoop | undefined }): UpkeepClass {
  if (input.loop) return input.loop
  switch (input.origin) {
    case 'you':
      return 'you'
    case 'application':
    case 'infrastructure':
      return 'alerts'
    case 'github':
    case 'feedback':
      return 'outside'
    case 'factory':
      return 'leads'
    default:
      return 'other'
  }
}

/** The Issues plan rows made, each with its row key: the Issue each filed (kept after a row leaves the plan) and the Issue each adopts. */
async function plannedRows(sql: SQL): Promise<Map<string, string>> {
  const filed = ((await sql`SELECT issue_id, row_key FROM factory.planning_filed_rows`) as unknown[]).map((raw) => {
    const row = FiledRow.parse(raw)
    return [row.issue_id, row.row_key] as const
  })
  const folderRows = await readFolderRows(sql)
  const adopted = (await readStoredPlanFiles(sql)).flatMap(({ project, rows }) => {
    const folder = servedFolderRows(folderRows.get(project) ?? [], new Set(rows.flatMap((row) => row.key ?? [])))
    return [...rows, ...folder.map((served) => served.row)].flatMap((row) =>
      row.issue === undefined ? [] : [[issueId(row.issue), row.key ?? ''] as const],
    )
  })
  // a filed row's own key wins over a plan row that adopts the same Issue
  return new Map<string, string>([...adopted, ...filed])
}

/** What a shipped Issue counts to: a plan row (by key), or one upkeep class. */
export type ShipClass = { planned: true; row: string } | { planned: false; upkeep: UpkeepClass }

/** The one rule for what a shipped Issue counts to (planned or upkeep, and which class), shared by the split and the done read. */
export async function shipClassOf(sql: SQL, ids: readonly IssueId[]): Promise<(id: string) => ShipClass> {
  const [planned, finders, origins] = await Promise.all([
    plannedRows(sql),
    sql`SELECT issue_id, loop FROM factory.loop_findings WHERE loop IN ${sql([...FINDER_LOOPS])}`.then(
      (rows: unknown[]) => new Map(rows.map((raw) => Finder.parse(raw)).map((row) => [row.issue_id, row.loop])),
    ),
    ids.length === 0
      ? Promise.resolve(new Map<string, string | null>())
      : sql`SELECT issue_id, payload->>'origin' AS origin FROM factory.issue_events
          WHERE kind = 'filed' AND version = 1 AND issue_id IN ${sql([...ids])}`.then(
          (rows: unknown[]) => new Map(rows.map((raw) => Origin.parse(raw)).map((row) => [row.issue_id, row.origin])),
        ),
  ])
  return (id) => {
    const row = planned.get(id)
    if (row !== undefined) return { planned: true, row }
    return { planned: false, upkeep: upkeepClass({ origin: origins.get(id) ?? null, loop: finders.get(id) }) }
  }
}

/** The product a project counts to, with that product's first project. */
export type ProductOfProject = (project: string) => { name: string; project: string }

const PlanOf = z.object({ issue_id: z.string(), plan: z.string().nullable() })

/** The plan of each Issue that has one, without its project, by the one rule of an Issue's plan. */
async function plansOf(sql: SQL, ids: readonly IssueId[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`SELECT issue_plan.issue_id, issue_plan.plan FROM ${issuePlanRows(sql)}
    WHERE issue_plan.issue_id IN ${sql([...ids])}`
  return new Map(
    rows.flatMap((raw) => {
      const row = PlanOf.parse(raw)
      return row.plan === null ? [] : [[row.issue_id, row.plan.slice(row.plan.indexOf('/') + 1)] as const]
    }),
  )
}

/** Adds one shipped change to its product and undertaking. */
function countWent(
  went: Map<string, ShipWent>,
  change: { product: ReturnType<ProductOfProject>; plan: string | null; days: readonly string[]; day: string },
): void {
  const { product, plan, days, day } = change
  const key = `${product.name}\u0000${plan ?? ''}`
  const row = went.get(key) ?? { product: product.name, project: product.project, plan, counts: days.map(() => 0) }
  went.set(key, row)
  const at = days.indexOf(day)
  row.counts[at] = (row.counts[at] ?? 0) + 1
}

const total = (row: ShipWent): number => row.counts.reduce((sum, n) => sum + n, 0)

const ProjectRoot = z.object({ name: z.string(), repo: z.string() })
const ShippedRow = z.object({ id: z.string(), repo: z.string(), at: z.date() })
interface Shipped {
  id: IssueId
  repo: string
  at: Date
}

/** By database handle, so two servers in one process do not share: the last read, its window's start and its stamp. */
const keptShipped = new WeakMap<SQL, { from: Date; stamp: string; issues: readonly Shipped[] }>()

/** What changes when an Issue ships or a shipped one is reopened: the shipped Issues' count, newest close and versions. */
async function shippedStamp(sql: SQL): Promise<string> {
  const [row]: { stamp: string }[] = await sql`
    SELECT concat_ws('|', count(*), max(closed_at), sum(version)) AS stamp
    FROM factory.issues WHERE state = 'closed' AND outcome IN ('done', 'healed')`
  return row?.stamp ?? ''
}

/**
 * The Issues closed done or healed at or after `from`: `digestIssues(from).filter(shipped)` without the columns and the open
 * Issues the split does not use. As there, a row without `closed_at` takes its events' time, and one with no filed event is left out.
 * Kept until the shipped Issues change (`shippedStamp`); a window that starts earlier than the kept one is read anew.
 */
export async function shippedSince(sql: SQL, from: Date): Promise<Shipped[]> {
  // taken before the read: an Issue that ships between the two is read now and read again next time
  const stamp = await shippedStamp(sql)
  let kept = keptShipped.get(sql)
  if (kept?.stamp !== stamp || kept.from > from) {
    kept = { from, stamp, issues: await readShippedSince(sql, from) }
    keptShipped.set(sql, kept)
  }
  return kept.issues.filter((issue) => issue.at >= from)
}

/**
 * The one count of "shipped" (`/v1/now`, the flow map, the Pulse): `shippedSince` of the projects the factory knows, a work
 * repo's included. Every read that gives the figure calls it, so no two pages say two numbers.
 */
export async function countedShipped(sql: SQL, from: Date): Promise<Shipped[]> {
  // the names and roots alone: `loadProjects` would close an import cycle through `flow.ts`
  const [closed, rows] = await Promise.all([
    shippedSince(sql, from),
    sql`SELECT name, repo FROM factory.planning_projects` as Promise<unknown[]>,
  ])
  const projects = rows.map((raw) => ProjectRoot.parse(raw))
  return closed.filter((issue) => projectOf(projects, issue.repo) !== undefined)
}

/**
 * The `LIMIT 1` keeps the filed event an index read per Issue: as a plain join the planner scans every event.
 */
async function readShippedSince(sql: SQL, from: Date): Promise<Shipped[]> {
  const rows: unknown[] = await sql`
    SELECT i.id, i.repo, c.at
    FROM factory.issues i
    CROSS JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.kind = 'filed' AND x.version = 1 LIMIT 1) f
    CROSS JOIN LATERAL (SELECT COALESCE(i.closed_at, (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state IS DISTINCT FROM x.from_state
      ORDER BY x.version DESC LIMIT 1), f.at) AS at) c
    WHERE i.state = 'closed' AND i.outcome IN ('done', 'healed')
      AND (i.closed_at IS NULL OR i.closed_at >= ${from}) AND c.at >= ${from}
    ORDER BY i.id`
  return rows.map((raw) => {
    const row = ShippedRow.parse(raw)
    return { id: row.id as IssueId, repo: row.repo, at: row.at }
  })
}

const utcDay = (at: Date): string => at.toISOString().slice(0, 10)

/** The Monday of the UTC week `day` (YYYY-MM-DD) is in. */
function monday(day: string): string {
  const at = new Date(day)
  return utcDay(new Date(at.getTime() - ((at.getUTCDay() + 6) % 7) * DAY_MS))
}

const SeenRow = z.object({ issue_id: z.string(), seen: z.string().nullable(), source: z.string().nullable() })

/** What each Issue's last ship says of who sees the change; an Issue with no ship or no known word is left out. */
export async function seenOf(
  sql: SQL,
  ids: readonly IssueId[],
): Promise<Map<string, { word: SeenBy; byCode: boolean }>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`
    SELECT DISTINCT ON (issue_id) issue_id, payload->>'seenBy' AS seen, payload->>'seenByFrom' AS source
    FROM factory.issue_events
    WHERE kind = 'shipped' AND result = 'applied' AND issue_id IN ${sql([...ids])}
    ORDER BY issue_id, version DESC`
  return new Map(
    rows.flatMap((raw) => {
      const row = SeenRow.parse(raw)
      const word = SEEN_BY.find((one) => one === row.seen)
      return word ? [[row.issue_id, { word, byCode: row.source === 'code' }] as const] : []
    }),
  )
}

/** The UTC days from the one of `from` to the one of `to`, oldest first. */
function daysBetween(from: Date, to: Date): string[] {
  const days: string[] = []
  const end = Date.parse(utcDay(to))
  for (let at = Date.parse(utcDay(from)); at <= end; at += DAY_MS) days.push(utcDay(new Date(at)))
  return days
}

/** For every project of `projects` and every UTC day the last `days` times 24 hours touch: the shipped Issues, planned or upkeep by class. */
export async function readShipSplit(
  sql: SQL,
  /** without `productOf` the split alone is read and `went` is empty */
  input: { now: Date; days: number; projects: readonly DigestProject[]; productOf?: ProductOfProject | undefined },
): Promise<ShipSplitModel> {
  const { now, days, projects, productOf } = input
  const from = new Date(now.getTime() - days * DAY_MS)
  const window = daysBetween(from, now)
  const closed = await shippedSince(sql, from)
  const ids: IssueId[] = closed.map((issue) => issue.id)

  const [classOf, seen, plans] = await Promise.all([
    shipClassOf(sql, ids),
    seenOf(sql, ids),
    productOf ? plansOf(sql, ids) : new Map<string, string>(),
  ])
  const went = new Map<string, ShipWent>()
  const weeksOf = [...new Set(window.map(monday))]
  const perProjectWeek = new Map(
    projects.map((p) => [
      p.name,
      new Map<string, ShipSplitWeek>(weeksOf.map((week) => [week, { week, seen: emptySeen(), seenByCode: 0 }])),
    ]),
  )

  const perProject = new Map(
    projects.map((p) => [
      p.name,
      new Map<string, ShipSplitDay>(
        window.map((day) => [day, { day, planned: 0, upkeep: emptyUpkeep(), seen: emptySeen() }]),
      ),
    ]),
  )
  for (const issue of closed) {
    const owner = projectOf(projects, issue.repo)
    const table = owner && perProject.get(owner.name)
    if (!table) continue
    // an Issue stamped after `now` (clock skew) counts to the last day rather than vanish from the sum
    const cell = table.get(utcDay(issue.at)) ?? table.get(window.at(-1) ?? '')
    if (!cell) continue
    const said = seen.get(issue.id)
    cell.seen[said?.word ?? 'notSaid']++
    const week = perProjectWeek.get(owner.name)?.get(monday(cell.day))
    if (week) {
      week.seen[said?.word ?? 'notSaid']++
      if (said?.byCode) week.seenByCode++
    }
    if (productOf)
      countWent(went, {
        product: productOf(owner.name),
        plan: plans.get(issue.id) ?? null,
        days: window,
        day: cell.day,
      })
    const shippedClass = classOf(issue.id)
    if (shippedClass.planned) cell.planned++
    else cell.upkeep[shippedClass.upkeep]++
  }

  return {
    from: from.toISOString(),
    to: now.toISOString(),
    days: window,
    went: [...went.values()].toSorted(
      (a, b) =>
        total(b) - total(a) || a.product.localeCompare(b.product, 'en') || (a.plan ?? '').localeCompare(b.plan ?? ''),
    ),
    projects: projects.map((p) => {
      const cells = [...(perProject.get(p.name)?.values() ?? [])]
      const upkeep = emptyUpkeep()
      for (const cell of cells)
        for (const [name, count] of Object.entries(cell.upkeep)) upkeep[name as UpkeepClass] += count
      return {
        project: p.name,
        planned: cells.reduce((sum, cell) => sum + cell.planned, 0),
        upkeep,
        days: cells,
        weeks: [...(perProjectWeek.get(p.name)?.values() ?? [])],
      }
    }),
  }
}
