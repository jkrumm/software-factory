import {
  CAUSE_WORDS,
  LOST_CAUSES,
  SPAN_KINDS,
  WAY_LIST_MAX,
  WAY_LOST_LINES,
  WAY_MIN_SHIPS,
  WAY_PARTS,
  type LostCause,
  type SpanKind,
  type WayHead,
  type WayLost,
  type WayModel,
  type WayPart,
  type WayParts,
  type WayQuartiles,
  type WayRow,
  type WayShip,
  type WayTotal,
  type WayWindow,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { boundedRead } from './bounded.ts'
import { readLostRepairs } from './lost-repairs.ts'
import { readProductRows } from './product-rows.ts'
import { loadProjects } from './project-page.ts'
import { projectOf } from '../kernel/project-of.ts'
import { percentile } from './stats.ts'
import { namedChange } from './short-name.ts'

/**
 * The Delivery read (`GET /v1/way`): the ships of the window from `factory.way_time` with the time they were filed and
 * first seen live. The parts of a product are the means of each ship's exclusive seconds, so they add up to its sum.
 * Read-only SQL.
 */

const TIMEOUT_MS = 5_000
const WINDOW_MS: Record<WayWindow, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 }

/** Where the seconds of each span kind go; `watch` is after the change and takes none. */
const PART_OF: Readonly<Record<Exclude<SpanKind, 'watch'>, WayPart>> = {
  wait_start: 'start',
  owner: 'owner',
  external: 'owner',
  agent: 'agent',
  review: 'review',
  slot_wait: 'slot',
  check: 'checks',
  ci: 'github',
  merge_line: 'merge',
  // the window is held while the change is rebased and verified: work
  merge_window: 'checks',
  live: 'live',
}
/** The kinds in which somebody or something works on the change; the rest of filed to live is waiting. */
const WORK_KINDS: readonly SpanKind[] = ['agent', 'review', 'check', 'ci', 'merge_window', 'live']

const ShipRow = z.object({
  issue_id: z.string(),
  project: z.string(),
  closed_at: z.coerce.date(),
  seconds: z.partialRecord(z.enum(SPAN_KINDS), z.coerce.number()),
  seconds_to_live: z.partialRecord(z.enum(SPAN_KINDS), z.coerce.number()).nullable(),
  lost: z.partialRecord(z.enum(LOST_CAUSES), z.coerce.number()),
  title: z.string().nullable(),
  name: z.string().nullable(),
  filed_at: z.coerce.date().nullable(),
  live_at: z.coerce.date().nullable(),
})
type Ship = z.infer<typeof ShipRow>

const round = (n: number): number => Math.round(n * 10) / 10

/** Minutes from filed to first seen live; null where either is not stored. */
const toLiveOf = (ship: Ship): number | null =>
  ship.filed_at && ship.live_at ? Math.max(0, (ship.live_at.getTime() - ship.filed_at.getTime()) / 60_000) : null

/** The minutes from filed to live of the ships seen live, shortest first, and their quartiles. */
function spreadOf(ships: readonly Ship[]): { minutes: number[]; quartiles: WayQuartiles | null } {
  const times = ships.flatMap((ship) => toLiveOf(ship) ?? []).toSorted((a, b) => a - b)
  const at = (share: number) => round(percentile(times, share) ?? 0)
  return {
    minutes: times.map(round),
    quartiles: times.length === 0 ? null : { q1: at(0.25), median: at(0.5), q3: at(0.75) },
  }
}

/** A ship seen live: its minutes from filed to live and how many of them were worked; null where it was not seen live. */
function timesOf(ship: Ship): { total: number; worked: number } | null {
  const total = toLiveOf(ship)
  if (total === null) return null
  // what ran after the change was live is no part of the time to live
  const before = ship.seconds_to_live ?? ship.seconds
  return { total, worked: WORK_KINDS.reduce((sum, kind) => sum + (before[kind] ?? 0), 0) / 60 }
}

/** Each part over all ships: its minutes in all, the ships that had it and their median; the longest first. */
function totalsOf(ships: readonly Ship[]): WayTotal[] {
  const each = ships.map(partsOf)
  return WAY_PARTS.flatMap((part) => {
    const had = each.map((parts) => parts[part]).filter((n) => n > 0)
    if (had.length === 0) return []
    return [
      {
        part,
        minutes: round(had.reduce((sum, n) => sum + n, 0)),
        changes: had.length,
        median: round(percentile(had, 0.5) ?? 0),
      },
    ]
  }).toSorted((a, b) => b.minutes - a.minutes)
}

function headOf(ships: readonly Ship[]): WayHead {
  const timed = ships.flatMap((ship) => {
    const times = timesOf(ship)
    return times ? [{ total: times.total, waited: Math.max(0, times.total - times.worked) }] : []
  })
  const spread = spreadOf(ships)
  if (timed.length === 0) return { ...spread, ships: ships.length, live: 0, toLive: null }
  const totals = timed.map((t) => t.total)
  const median = round(percentile(totals, 0.5) ?? 0)
  // waited is never more than the whole, ship by ship, so the median of it is never more than the median
  const waited = Math.min(
    median,
    round(
      percentile(
        timed.map((t) => t.waited),
        0.5,
      ) ?? 0,
    ),
  )
  return {
    ...spread,
    ships: ships.length,
    live: timed.length,
    toLive: { median, waited, worked: round(median - waited), slowest: round(percentile(totals, 0.9) ?? 0) },
  }
}

const noParts = (): WayParts => Object.fromEntries(WAY_PARTS.map((part) => [part, 0])) as WayParts

/** The minutes of each part of one ship. */
function partsOf(ship: Ship): WayParts {
  const parts = noParts()
  for (const [kind, part] of Object.entries(PART_OF) as [SpanKind, WayPart][])
    parts[part] += (ship.seconds[kind] ?? 0) / 60
  return parts
}

const rounded = (parts: WayParts): WayParts =>
  Object.fromEntries(WAY_PARTS.map((part) => [part, round(parts[part])])) as WayParts

const sumOf = (parts: WayParts): number => round(WAY_PARTS.reduce((sum, part) => sum + parts[part], 0))

function meanParts(ships: readonly Ship[]): WayParts {
  const total = noParts()
  for (const ship of ships) {
    const own = partsOf(ship)
    for (const part of WAY_PARTS) total[part] += own[part] / ships.length
  }
  return rounded(total)
}

function rowOf(product: string | null, ships: readonly Ship[], gate: 'before' | 'after' | null): WayRow {
  const enough = ships.length >= WAY_MIN_SHIPS
  const times = ships.flatMap((ship) => toLiveOf(ship) ?? [])
  const parts = enough ? meanParts(ships) : null
  // the work repos' ships are counted and never listed: a title says what a work repo does
  const list: WayShip[] =
    product === null
      ? []
      : ships
          .map((ship) => {
            const own = rounded(partsOf(ship))
            const toLive = toLiveOf(ship)
            return {
              issue: ship.issue_id,
              ...namedChange(ship.name, ship.title ?? ship.issue_id, ship.project),
              toLive: toLive === null ? null : round(toLive),
              parts: own,
            }
          })
          .toSorted(
            (a, b) => (b.toLive ?? sumOf(b.parts)) - (a.toLive ?? sumOf(a.parts)) || a.issue.localeCompare(b.issue),
          )
          .slice(0, WAY_LIST_MAX)
  return {
    product,
    ships: ships.length,
    live: times.length,
    parts,
    sum: parts ? sumOf(parts) : null,
    median: enough && times.length > 0 ? round(percentile(times, 0.5) ?? 0) : null,
    ...spreadOf(ships),
    toLive: headOf(ships).toLive,
    points:
      product === null
        ? []
        : ships
            .flatMap((ship) => {
              const times = timesOf(ship)
              if (!times) return []
              const { short } = namedChange(ship.name, ship.title ?? ship.issue_id, ship.project)
              return [{ issue: ship.issue_id, name: short, toLive: round(times.total), worked: round(times.worked) }]
            })
            .toSorted((a, b) => a.toLive - b.toLive || a.issue.localeCompare(b.issue)),
    gate,
    list,
  }
}

async function readRows(tx: SQL, from: Date, to: Date): Promise<Ship[]> {
  const rows: unknown[] = await tx`
    SELECT w.issue_id, w.project, w.closed_at, w.seconds, w.seconds_to_live, w.lost, i.title, i.name,
      (SELECT e.at FROM factory.issue_events e WHERE e.issue_id = w.issue_id AND e.kind = 'filed' AND e.version = 1
        LIMIT 1) AS filed_at,
      (SELECT min(s.live_seen_at) FROM factory.quality_ships s
        WHERE s.issue_id = w.issue_id AND s.result = 'accepted') AS live_at
    FROM factory.way_time w JOIN factory.issues i ON i.id = w.issue_id
    WHERE w.closed_at >= ${from} AND w.closed_at < ${to} AND i.state = 'closed' AND i.outcome IN ('done', 'healed')`
  return rows.map((raw) => ShipRow.parse(raw))
}

const Oldest = z.object({ at: z.coerce.date().nullable() })

/** The close of the oldest ship the records hold; null: they hold none. */
async function readOldest(tx: SQL): Promise<Date | null> {
  const rows: unknown[] = await tx`SELECT min(closed_at) AS at FROM factory.way_time`
  return Oldest.parse(rows[0]).at
}

async function readRepairs(tx: SQL): Promise<Map<string, NonNullable<WayLost['repair']>>> {
  const repairs = await readLostRepairs(tx)
  return new Map(
    [...repairs].map(([key, { issue, state, liveAt }]): [string, NonNullable<WayLost['repair']>] => {
      if (state === 'closed') return [key, { issue, state: 'live', since: liveAt?.toISOString() ?? null }]
      return [key, { issue, state: state === 'working' || state === 'watching' ? 'building' : 'filed', since: null }]
    }),
  )
}

function lostOfShips(
  ships: readonly { ship: Ship; product: string | null }[],
  repairs: Map<string, NonNullable<WayLost['repair']>>,
): { lost: WayModel['lost']; topOf: (product: string | null) => WayLost | null } {
  const found = new Map<string, { cause: LostCause; product: string | null; ships: number; seconds: number }>()
  for (const { ship, product } of ships)
    for (const cause of LOST_CAUSES) {
      const seconds = ship.lost[cause] ?? 0
      if (seconds <= 0) continue
      const key = JSON.stringify([cause, product])
      const line = found.get(key) ?? { cause, product, ships: 0, seconds: 0 }
      line.ships++
      line.seconds += seconds
      found.set(key, line)
    }
  const all = [...found.values()]
    .toSorted((a, b) => b.seconds - a.seconds || a.cause.localeCompare(b.cause))
    .map((line): WayLost => ({
      cause: line.cause,
      words: CAUSE_WORDS[line.cause],
      product: line.product,
      ships: line.ships,
      minutes: round(line.seconds / 60),
      repair: repairs.get(`lost_minutes:${line.cause}`) ?? null,
    }))
  const lines = all.slice(0, WAY_LOST_LINES)
  const rest = all.slice(WAY_LOST_LINES)
  const total = (list: readonly WayLost[]) => round(list.reduce((sum, line) => sum + line.minutes, 0))
  return {
    lost: { lines, rest: { lines: rest.length, minutes: total(rest) }, minutes: total(all) },
    topOf: (product) => all.find((line) => line.product === product) ?? null,
  }
}

export interface WayOptions {
  now: Date
  window: WayWindow
  productsFile: string
}

export async function readWay(sql: SQL, { now, window, productsFile }: WayOptions): Promise<WayModel> {
  const length = WINDOW_MS[window]
  const from = new Date(now.getTime() - length)
  const [rows, projects, found] = await Promise.all([
    readProductRows(sql, productsFile),
    loadProjects(sql),
    boundedRead(sql, TIMEOUT_MS, async (tx) => ({
      // a close stamped a little later than the clock of this process is of this window
      ships: await readRows(tx, from, new Date(now.getTime() + 60_000)),
      before: await readRows(tx, new Date(from.getTime() - length), from),
      repairs: await readRepairs(tx),
      oldest: await readOldest(tx),
    })),
  ])
  /** '' is the row of the work repos; an Issue of no project is left out, as the now read leaves it */
  const known = (ships: readonly Ship[]) =>
    ships.flatMap((ship) => {
      const product = rows.rowOf(ship.project)
      return product === null ? [] : [{ ship, product: product === '' ? null : product }]
    })
  const mine = known(found.ships)
  const gateOf = (ships: readonly Ship[]) =>
    ships.some((ship) => projectOf(projects, ship.project)?.stored.ship.some((rule) => rule.via === 'pr'))
      ? ('before' as const)
      : ('after' as const)
  const grouped = [...Map.groupBy(mine, (entry) => entry.product)].map(([product, entries]) => {
    const ships = entries.map((entry) => entry.ship)
    return rowOf(product, ships, product === null ? null : gateOf(ships))
  })
  const { lost, topOf } = lostOfShips(mine, found.repairs)
  const products = grouped
    .filter((row) => row.product !== null)
    .map((row) => ({ ...row, topLost: topOf(row.product) }))
    .toSorted(
      (a, b) => (b.sum ?? -1) - (a.sum ?? -1) || b.ships - a.ships || (a.product ?? '').localeCompare(b.product ?? ''),
    )
  return {
    at: now.toISOString(),
    window,
    from: new Date(Math.max(from.getTime(), found.oldest?.getTime() ?? now.getTime())).toISOString(),
    head: headOf(mine.map((entry) => entry.ship)),
    before: headOf(known(found.before).map((entry) => entry.ship)),
    products,
    other: grouped.find((row) => row.product === null) ?? null,
    parts: totalsOf(mine.map((entry) => entry.ship)),
    lost,
  }
}
