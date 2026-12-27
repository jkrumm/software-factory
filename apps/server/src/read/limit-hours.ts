import { LIMIT_KINDS, type LimitKind, LimitParts, type LimitHourView } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { HourInput, SampleSet } from '../domains/improve/limit-hour.ts'
import { boundedRead } from './bounded.ts'
import { overlapOf } from './throughput-account.ts'

const TIMEOUT_MS = 5_000
const HOUR_MS = 3_600_000

const Row = z.object({
  hour: z.date(),
  kind: z.enum(LIMIT_KINDS),
  figure: z.number().nullable(),
  unit: z.string().nullable(),
  threshold: z.number().nullable(),
  since: z.date().nullable(),
  share: z.number().nullable(),
  second_kind: z.enum(LIMIT_KINDS).nullable(),
  parts: LimitParts.nullable(),
  rule_version: z.number().int().nullable(),
  corrected_kind: z.enum(LIMIT_KINDS).nullable(),
  corrected_why: z.string().nullable(),
  corrected_by: z.string().nullable(),
  corrected_at: z.date().nullable(),
})

function viewOf(hour: Date, row: z.infer<typeof Row> | undefined): LimitHourView {
  const judged = row !== undefined && row.rule_version !== null
  return {
    hour: hour.toISOString(),
    judged,
    kind: judged ? row.kind : null,
    figure: row?.figure ?? null,
    unit: row?.unit ?? null,
    threshold: row?.threshold ?? null,
    since: row?.since?.toISOString() ?? null,
    share: row?.share ?? null,
    second: row?.second_kind ?? null,
    parts: row?.parts ?? null,
    ruleVersion: row?.rule_version ?? null,
    corrected:
      row?.corrected_kind && row.corrected_why !== null && row.corrected_by !== null && row.corrected_at
        ? { kind: row.corrected_kind, why: row.corrected_why, by: row.corrected_by, at: row.corrected_at.toISOString() }
        : null,
  }
}

const rowsFrom = async (tx: SQL, from: Date, to: Date): Promise<Map<number, z.infer<typeof Row>>> => {
  const rows: unknown[] = await tx`SELECT * FROM factory.limit_hours WHERE hour >= ${from} AND hour < ${to}`
  return new Map(
    z
      .array(Row)
      .parse(rows)
      .map((row) => [row.hour.getTime(), row]),
  )
}

const startOfHour = (ms: number): number => Math.floor(ms / HOUR_MS) * HOUR_MS

/** The last `hours` hours that have ended, newest first, each as stored or as not judged yet. */
export async function readLimitHours(sql: SQL, options: { now: Date; hours: number }): Promise<LimitHourView[]> {
  const end = startOfHour(options.now.getTime())
  const from = end - options.hours * HOUR_MS
  const rows = await boundedRead(sql, TIMEOUT_MS, (tx) => rowsFrom(tx, new Date(from), new Date(end)))
  return Array.from({ length: options.hours }, (_, i) => {
    const hour = end - (i + 1) * HOUR_MS
    return viewOf(new Date(hour), rows.get(hour))
  })
}

/** The verdict of each judged hour a stretch touches, oldest first; a correction stands over the rule's. */
export async function readLimitKinds(sql: SQL, from: Date, to: Date): Promise<LimitKind[]> {
  const rows = await boundedRead(sql, TIMEOUT_MS, (tx) => rowsFrom(tx, new Date(startOfHour(from.getTime())), to))
  return [...rows.values()]
    .toSorted((a, b) => a.hour.getTime() - b.hour.getTime())
    .flatMap((row) => row.corrected_kind ?? (row.rule_version === null ? [] : row.kind))
}

export async function readLimitHour(sql: SQL, hour: Date): Promise<LimitHourView> {
  const to = new Date(hour.getTime() + HOUR_MS)
  const rows = await boundedRead(sql, TIMEOUT_MS, (tx) => rowsFrom(tx, hour, to))
  return viewOf(hour, rows.get(hour.getTime()))
}

/**
 * The hours the rule still owes, oldest first: every hour from the first one the samples cover whole that ended
 * `afterMs` ago and has no verdict. The samples are kept 30 days, so no older hour is judged.
 */
export async function readDueHours(
  sql: SQL,
  { now, limit, afterMs }: { now: Date; limit: number; afterMs: number },
): Promise<Date[]> {
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const [first] = (await tx`SELECT min(at) AS at FROM factory.wait_samples`) as unknown[]
    const oldest = z.object({ at: z.date().nullable() }).parse(first).at
    if (!oldest) return []
    const from = Math.ceil(oldest.getTime() / HOUR_MS) * HOUR_MS
    const to = startOfHour(now.getTime() - afterMs)
    const rows = await rowsFrom(tx, new Date(from), new Date(to))
    const due: Date[] = []
    for (let hour = from; hour < to && due.length < limit; hour += HOUR_MS)
      if ((rows.get(hour)?.rule_version ?? null) === null) due.push(new Date(hour))
    return due
  })
}

const SampleRow = z.object({
  at: z.date(),
  kind: z.string(),
  project: z.string(),
  first_count: z.number().int(),
  any_count: z.number().int(),
})
const WindowRow = z.object({
  project: z.string(),
  requested_at: z.date(),
  acquired_at: z.date().nullable(),
  released_at: z.date(),
})
const SpanRow = z.object({ s: z.date(), e: z.date() })

/** A full lane says its name in the wait's message (`domains/capacity/lanes.ts`). */
const LANE = /^lane (.+) is full /

const LoadRow = z.object({ at: z.date(), load: z.number().nullable(), load_ceiling: z.number().nullable() })
/** The oldest host sample that still speaks for a set: one a minute is stored. */
const LOAD_AGE_MS = 2 * 60_000

/** The host's minute samples from `from` (with the one before the first set) to `to`. */
export const loadSamples = async (tx: SQL, from: Date, to: Date): Promise<unknown[]> =>
  await tx`
    SELECT at, load, load_ceiling FROM factory.host_samples
    WHERE at >= ${new Date(from.getTime() - LOAD_AGE_MS)} AND at < ${to} ORDER BY at`

/** The sets of samples in the rows of `factory.wait_samples`, in the rows' order, each with the load of its minute. */
export function setsOf(samples: unknown[], hostRows: unknown[]): SampleSet[] {
  const loads = z.array(LoadRow).parse(hostRows)
  const overAt = (at: Date): boolean => {
    const sample = loads.findLast((row) => row.at <= at)
    if (!sample || at.getTime() - sample.at.getTime() > LOAD_AGE_MS) return false
    return sample.load !== null && sample.load_ceiling !== null && sample.load > sample.load_ceiling
  }
  const sets = new Map<number, SampleSet & { rows: SampleSet['rows'][number][] }>()
  for (const row of z.array(SampleRow).parse(samples)) {
    const set = sets.get(row.at.getTime()) ?? {
      at: row.at,
      total: 0,
      quiet: false,
      rows: [],
      loadOver: overAt(row.at),
    }
    if (row.kind === 'total') set.total = row.first_count
    else if (row.kind === 'quiet') set.quiet = true
    else set.rows.push({ kind: row.kind, project: row.project, first: row.first_count, any: row.any_count })
    sets.set(row.at.getTime(), set)
  }
  return [...sets.values()]
}

/** What the rule judges an hour from: stored rows only, the verdict of the hour before among them. */
export async function readHourInput(sql: SQL, hour: Date, ciCap: number): Promise<HourInput> {
  const to = new Date(hour.getTime() + HOUR_MS)
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const samples: unknown[] = await tx`
      SELECT at, kind, project, first_count, any_count FROM factory.wait_samples
      WHERE at >= ${hour} AND at < ${to} ORDER BY at`
    const windows: unknown[] = await tx`
      SELECT project, requested_at, acquired_at, released_at FROM factory.merge_windows
      WHERE released_at > ${hour} AND requested_at < ${to}`
    const spans: unknown[] = await tx`
      SELECT (span ->> 0)::timestamptz AS s, (span ->> 1)::timestamptz AS e
      FROM factory.ci_runs r, jsonb_array_elements(r.job_spans) AS span
      WHERE r.finished_at > ${hour} AND NOT coalesce(r.self_hosted, false)
        AND (span ->> 0)::timestamptz < ${to} AND (span ->> 1)::timestamptz > ${hour}`
    const [unread] = (await tx`
      SELECT count(*)::int AS runs FROM factory.ci_runs
      WHERE jobs_read_at IS NULL AND finished_at > ${hour} AND started_at < ${to}`) as unknown[]
    const lanes: unknown[] = await tx`
      SELECT DISTINCT message FROM factory.queue_intervals
      WHERE kind = 'lane' AND from_at < ${to} AND (to_at IS NULL OR to_at > ${hour})`
    // the owner's cap, from its change: the sweep drops the override once it ends, the change ends at the same time
    const caps: unknown[] = await tx`
      SELECT DISTINCT project FROM factory.machine_changes
      WHERE source = 'queue places' AND kind = 'order' AND by IN ('owner', 'owner:hermes')
        AND at < ${to} AND coalesce(ended_at, 'infinity'::timestamptz) > ${hour}`
    const beforeHour = new Date(hour.getTime() - HOUR_MS)
    const before = (await rowsFrom(tx, beforeHour, hour)).get(beforeHour.getTime())

    return {
      hour,
      sets: setsOf(samples, await loadSamples(tx, hour, to)),
      windows: z
        .array(WindowRow)
        .parse(windows)
        .map((w) => ({
          project: w.project,
          requestedAt: w.requested_at,
          acquiredAt: w.acquired_at,
          releasedAt: w.released_at,
        })),
      ci: {
        minutesAtCap: overlapOf(z.array(SpanRow).parse(spans), { from: hour, to }, ciCap).minutesAtCap,
        capJobs: ciCap,
        unreadRuns: z.object({ runs: z.number().int() }).parse(unread).runs,
      },
      lanes: z
        .array(z.object({ message: z.string() }))
        .parse(lanes)
        .flatMap(({ message }) => LANE.exec(message)?.[1] ?? []),
      ownCaps: z
        .array(z.object({ project: z.string() }))
        .parse(caps)
        .map((row) => row.project),
      before: before && before.rule_version !== null ? { kind: before.kind, since: before.since } : null,
    }
  })
}
