import type { SQL } from 'bun'
import * as z from 'zod'
import { OWNER_PLAN_KINDS } from '@software-factory/contract'

/** The span a read looks at; an interval still open runs to `to`. */
export interface QueueSpan {
  from: Date
  to: Date
}

/** The queued time of one Issue under one reason in one repo, clipped to the window. */
export interface QueuedHours {
  issue: string
  project: string
  /** `queue_intervals.kind`: what held the Issue */
  kind: string
  hours: number
  /** how many intervals the hours are the sum of */
  intervals: number
}

const Row = z.object({
  issue_id: z.string(),
  project: z.string(),
  kind: z.string(),
  hours: z.coerce.number().nullable(),
  intervals: z.coerce.number().int(),
})

/**
 * The one definition of queue time: the intervals of `factory.queue_intervals` that touch the window, clipped to it (an open
 * interval runs to the window's end), summed per Issue, project and reason. Every read of queued time (the KPI's parts, the
 * capacity loop, the retro's waste, the throughput loop's waits) is a fold of these rows, so they agree for one window.
 */
export async function queuedHours(
  sql: SQL,
  w: QueueSpan,
  /** only the stretches one rule held the Issue by itself (`factory.queue_alone`), kept by the same pass */
  options: { alone?: boolean } = {},
): Promise<QueuedHours[]> {
  const rows: unknown[] = await sql`
    SELECT issue_id, project, kind, count(*) AS intervals,
      sum(extract(epoch FROM least(coalesce(to_at, ${w.to}::timestamptz), ${w.to}::timestamptz) - greatest(from_at, ${w.from}::timestamptz)))::float8 / 3600 AS hours
    FROM ${sql.unsafe(options.alone ? 'factory.queue_alone' : 'factory.queue_intervals')}
    WHERE from_at < ${w.to}::timestamptz AND coalesce(to_at, ${w.to}::timestamptz) > ${w.from}::timestamptz
    GROUP BY issue_id, project, kind`
  return rows.map((raw) => {
    const r = Row.parse(raw)
    return { issue: r.issue_id, project: r.project, kind: r.kind, hours: r.hours ?? 0, intervals: r.intervals }
  })
}

export interface QueuedDayHours {
  kind: string
  /** the UTC date, `YYYY-MM-DD` */
  day: string
  hours: number
}

const DayRow = z.object({ kind: z.string(), day: z.string(), hours: z.coerce.number() })

/** `queuedHours` split at UTC midnight and summed per reason and day, clipped to the window the same way. */
export async function queuedHoursByDay(sql: SQL, w: QueueSpan): Promise<QueuedDayHours[]> {
  const rows: unknown[] = await sql`
    SELECT q.kind, to_char(d.day, 'YYYY-MM-DD') AS day,
      sum(extract(epoch FROM
        least(q.to_at, ${w.to}::timestamptz, (d.day + interval '1 day') AT TIME ZONE 'UTC')
        - greatest(q.from_at, ${w.from}::timestamptz, d.day AT TIME ZONE 'UTC')))::float8 / 3600 AS hours
    FROM factory.queue_intervals q
    CROSS JOIN LATERAL generate_series(
      date_trunc('day', greatest(q.from_at, ${w.from}::timestamptz) AT TIME ZONE 'UTC'),
      date_trunc('day', least(q.to_at, ${w.to}::timestamptz) AT TIME ZONE 'UTC'),
      interval '1 day') AS d(day)
    WHERE q.from_at < ${w.to}::timestamptz AND coalesce(q.to_at, ${w.to}::timestamptz) > ${w.from}::timestamptz
    GROUP BY 1, 2`
  return rows.map((raw) => DayRow.parse(raw))
}

/**
 * Whether queued time is a wait: an Issue held for its filed date (`issue new --not-before`, kind `date`) is queued for as
 * long as its filer asked, one held by a gate (kind `gate`: a date or a pull request outside the chain) waits for the
 * world outside the factory, and one of a paused or later plan waits for its owner's word, so the KPI's parts and the
 * retro's waste leave them out.
 */
export const isWait = (span: QueuedHours): boolean =>
  !(['date', 'gate', ...OWNER_PLAN_KINDS] as readonly string[]).includes(span.kind)

const Admission = z.object({ repo: z.string(), at: z.date(), ms: z.coerce.number() })

/**
 * Each admission in the span and how long it waited: from the Issue's last filing or reopening, and no earlier than the date
 * it was filed to wait for (`notBefore` on its `filed` event), to the lead's start.
 */
export async function admissionWaits(sql: SQL, w: QueueSpan): Promise<z.infer<typeof Admission>[]> {
  const rows: unknown[] = await sql`
    SELECT i.repo, a.at,
      extract(epoch FROM greatest(a.at - greatest(s.at, (f.payload->>'notBefore')::timestamptz), interval '0')) * 1000 AS ms
    FROM factory.issue_events a
    JOIN factory.issues i ON i.id = a.issue_id
    JOIN factory.issue_events f ON f.issue_id = a.issue_id AND f.kind = 'filed' AND f.version = 1
    JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = a.issue_id AND x.result = 'applied' AND x.kind IN ('filed', 'reopened') AND x.version < a.version
      ORDER BY x.version DESC LIMIT 1
    ) s ON true
    WHERE a.kind = 'admitted' AND a.result = 'applied' AND a.at >= ${w.from} AND a.at < ${w.to}`
  return rows.map((raw) => Admission.parse(raw))
}

/** Queue reasons (`queue_intervals.kind`) in the four groups the owner reads, and the rest (`other`). */
export const QUEUE_GROUPS: ReadonlyArray<readonly [key: string, label: string, kinds: readonly string[]]> = [
  ['capacity', 'Capacity', ['memory', 'memory_fit', 'disk', 'claim', 'lane', 'window', 'cap', 'load', 'boot', 'aim']],
  ['chain', 'An after edge', ['chain']],
  ['drain', 'Draining: the queue or a project', ['drain']],
  ['production_red', 'Production red', ['line']],
]

/** The kinds that count as capacity: what the KPI's `capacity` part and the capacity loop's capacity share both sum. */
export const CAPACITY_KINDS: readonly string[] = QUEUE_GROUPS[0]?.[2] ?? []

/** The hours per kind, folded from `queuedHours`. */
export function hoursByKind(spans: readonly QueuedHours[]): Map<string, number> {
  const byKind = new Map<string, number>()
  for (const s of spans) byKind.set(s.kind, (byKind.get(s.kind) ?? 0) + s.hours)
  return byKind
}
