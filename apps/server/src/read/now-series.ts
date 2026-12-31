import { MACBOOK, NOW_SERIES, type NowSeries, type NowWindow, OWNER_WORDS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { MINI, STEP_LOAD_PER_CORE, type StepHostKind } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { readStateIntervals } from './flow-trend.ts'
import { edgesOf, intervalEdges, levelsOf } from './now-means.ts'

/**
 * The window of `GET /v1/now` in steps finer than its buckets (`series`): at work and queued from the Issues' state
 * intervals, each machine's load from its stored minutes and its checks from the slot ledger. Read-only SQL.
 */

const MINUTE_MS = 60_000
/** The loads are summed in the database over bins of this size: every step and every point's stretch is made of whole ones. */
const BIN_MINUTES = 20

/** How far before the window the first point's stretch can reach: what the intervals must be read back to. */
export const SERIES_LEAD_MS = 90 * MINUTE_MS

export interface Point {
  at: number
  from: number
  /** cut at the reading */
  to: number
}

/** The points of the window that ends at `now`: the middles of the steps on UTC multiples, none after the reading. */
export function seriesPoints(now: Date, window: keyof typeof NOW_SERIES, windowMs: number): Point[] {
  const step = NOW_SERIES[window].stepMinutes * MINUTE_MS
  const half = (NOW_SERIES[window].hours * 60 * MINUTE_MS) / 2
  const end = now.getTime()
  const points: Point[] = []
  const first = (Math.floor((end - windowMs - step / 2) / step) + 1) * step + step / 2
  for (let at = first; at <= end; at += step) points.push({ at, from: at - half, to: Math.min(at + half, end) })
  return points
}

const LoadBin = z.object({ host: z.string(), bin: z.date(), sum: z.number(), n: z.coerce.number(), most: z.number() })
const Hold = z.object({ host: z.string(), name: z.string(), from: z.date(), to: z.date() })
const Attempt = z.object({ issue: z.string(), host: z.string(), since: z.date() })

export interface SeriesHost {
  name: string
  kind: StepHostKind
}

/** The stored rows behind the machines' figures, over the window and the first point's stretch before it. */
export async function readMachineRows(sql: SQL, { now, origin }: { now: Date; origin: Date }) {
  return boundedRead(sql, 5_000, async (tx) => {
    const bin = tx.unsafe(`date_bin('${BIN_MINUTES} minutes', at, TIMESTAMPTZ 'epoch')`)
    const loads: unknown[] = await tx`
      SELECT host, bin, sum(share)::float8 AS sum, count(*) AS n, max(share)::float8 AS most FROM (
        SELECT ${MINI}::text AS host, ${bin} AS bin, load / load_ceiling AS share
        FROM factory.host_samples WHERE at >= ${origin} AND at <= ${now} AND load_ceiling > 0
        UNION ALL
        SELECT host, ${bin}, load / (cores * ${STEP_LOAD_PER_CORE}::int)
        FROM factory.step_host_samples WHERE at >= ${origin} AND at <= ${now} AND cores > 0
      ) samples WHERE share IS NOT NULL GROUP BY host, bin`
    // a hold nobody gave back ended with its lease
    const holds: unknown[] = await tx`
      SELECT coalesce(host, ${MINI}) AS host, name, granted_at AS "from",
        coalesce(released_at, LEAST(leased_until, ${now}::timestamptz)) AS "to"
      FROM factory.slot_holds WHERE leased_until > ${origin} AND granted_at < ${now}`
    const byHost = new Map<string, { from: number[]; to: number[]; name: string[] }>()
    for (const raw of holds) {
      const { host, name, from, to } = Hold.parse(raw)
      const mine = byHost.get(host) ?? { from: [], to: [], name: [] }
      mine.from.push(from.getTime())
      mine.to.push(to.getTime())
      mine.name.push(name)
      byHost.set(host, mine)
    }
    return { loads: loads.map((raw) => LoadBin.parse(raw)), holds: byHost }
  })
}

/**
 * When an agent was at work on which machine: the Overview's own `working` stretches, each cut to the lead attempts it
 * ran under (`lead_attempts.host`, null: the mini). The first attempt reaches back to the start; no lead, no stretch.
 */
export async function readAgentSpans(sql: SQL, { now, origin }: { now: Date; origin: Date }) {
  return boundedRead(sql, 5_000, async (tx) => {
    const working = (await readStateIntervals(tx, { now, origin })).filter((row) => row.state === 'working')
    const issues = [...new Set(working.map((row) => row.issue))]
    const rows: unknown[] = await tx`
      SELECT issue_id AS issue, coalesce(host, ${MINI}) AS host, first_try_at AS since
      FROM factory.lead_attempts WHERE issue_id = ANY(${tx.array(issues, 'TEXT')}) ORDER BY issue_id, attempt`
    const attempts = Map.groupBy(
      rows.map((raw) => Attempt.parse(raw)),
      (attempt) => attempt.issue,
    )
    const spans = working.flatMap(({ issue, from, to }) => {
      const mine = attempts.get(issue) ?? []
      return mine.flatMap(({ host, since }, i) => {
        const start = i === 0 || since < from ? from : since
        const next = mine[i + 1]?.since
        const end = next && (to === null || next < to) ? next : to
        return end === null || start < end ? [{ host, from: start, to: end }] : []
      })
    })
    return Map.groupBy(spans, (span) => span.host)
  })
}

const round = (value: number): number => Math.round(value * 100) / 100

/** One machine's figures per point; a point with no stored minute of it is a gap in load and checks alike. */
export function machineOf(
  points: readonly Point[],
  rows: Awaited<ReturnType<typeof readMachineRows>>,
  { key, name }: { key: string; name: string },
) {
  const bins = new Map(rows.loads.filter((row) => row.host === key).map((row) => [row.bin.getTime(), row]))
  const loads = points.map(({ from, to }) => {
    let sum = 0
    let n = 0
    let most = 0
    for (let at = from; at < to; at += BIN_MINUTES * MINUTE_MS) {
      const bin = bins.get(at)
      if (!bin) continue
      sum += bin.sum
      n += bin.n
      most = Math.max(most, bin.most)
    }
    return n === 0 ? null : { mean: round(sum / n), most: round(most) }
  })
  const held = rows.holds.get(key)
  const checks = levelsOf(points, edgesOf(held?.from ?? [], held?.to ?? []))
  return {
    key,
    name,
    load: loads.map((load) => load?.mean ?? null),
    loadMost: loads.map((load) => load?.most ?? null),
    checks: checks.map((level, i) => (loads[i] ? level.mean : null)),
    checksMost: checks.map((level, i) => (loads[i] ? level.most : null)),
  }
}

export function seriesOf(input: {
  now: Date
  window: keyof typeof NOW_SERIES
  windowMs: number
  working: readonly { from: Date; to: Date | null }[]
  queued: readonly { from: Date; to: Date | null }[]
  rows: Awaited<ReturnType<typeof readMachineRows>>
  hosts: readonly SeriesHost[]
}): NowSeries {
  const { now, window, windowMs, rows, hosts } = input
  const points = seriesPoints(now, window, windowMs)
  const atWork = levelsOf(points, intervalEdges(input.working))
  const queued = levelsOf(points, intervalEdges(input.queued))
  return {
    hours: NOW_SERIES[window].hours,
    points: points.map((point, i) => ({
      at: new Date(point.at).toISOString(),
      atWork: atWork[i]?.mean ?? 0,
      atWorkMost: atWork[i]?.most ?? 0,
      queued: queued[i]?.mean ?? 0,
      queuedMost: queued[i]?.most ?? 0,
    })),
    machines: [
      { key: MINI, name: OWNER_WORDS[MINI] ?? MINI },
      ...hosts.map((host) => ({
        key: host.name,
        name: host.kind === 'runner-mode' ? MACBOOK : (OWNER_WORDS[host.name] ?? host.name),
      })),
    ].map((machine) => machineOf(points, rows, machine)),
  }
}

export const hasSeries = (window: NowWindow): window is keyof typeof NOW_SERIES => window in NOW_SERIES
