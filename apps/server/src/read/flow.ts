import type { SQL } from 'bun'
import * as z from 'zod'
import {
  addIssue,
  drainLapsed,
  isPaused,
  emptyWorkCounts,
  ISSUE_KINDS,
  ISSUE_ORIGINS,
  ISSUE_OUTCOMES,
  OPEN_ISSUE_STATES,
  type WorkCounts,
  type FlowIssue,
  type FlowModel,
  type QueueReason as QueueReasonSchema,
} from '@software-factory/contract'
import { RECOVERED_SQL } from './planning.ts'
import { type SeatTable, readLeadSeats } from './seats.ts'
import { changeTitle } from './plain.ts'
import { shortOf } from './short-name.ts'
import { isWorkRepo, loadOpenProjects, REDACTED_REPO, REDACTED_TITLE } from './work.ts'

/** Why each queued Issue stays queued, by Issue id; the capacity use case knows (it reads the host), so the caller passes it. */
export type QueueReasons = ReadonlyMap<
  string,
  z.infer<typeof QueueReasonSchema> & {
    /** every admission rule that holds it, `kind` first; absent: none was asked */
    kinds?: string[]
  }
>

/** The queue kind of an Issue for `reasonOf`: null when the capacity read gave none (nothing keeps it out, or it is unknown). */
export const queueKindOf =
  (queue: QueueReasons | undefined) =>
  (id: string): string | null =>
    queue?.get(id)?.kind ?? null

const Open = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.enum(OPEN_ISSUE_STATES),
  wait_reason: z.string().nullable(),
  title: z.string(),
  name: z.string().nullable(),
  origin: z.enum(ISSUE_ORIGINS),
  kind: z.string().nullable(),
  since: z.date(),
  recovered: z.boolean(),
})

const Closed = z.object({
  id: z.string(),
  repo: z.string(),
  outcome: z.enum(ISSUE_OUTCOMES),
  title: z.string(),
  name: z.string().nullable(),
  origin: z.enum(ISSUE_ORIGINS),
  kind: z.string().nullable(),
  closed_at: z.date(),
})

const TrendState = z.object({ n: z.number().int(), state: z.enum(OPEN_ISSUE_STATES), count: z.number().int() })
const TrendShipped = z.object({ bucket: z.number().int(), count: z.number().int() })

const DAY_MS = 24 * 3_600_000

/** the settled kind, else the filed one, as `open-issues.ts` reads it; an absent or unknown kind reads as a chore */
const kindOf = (kind: string | null): FlowIssue['kind'] => ISSUE_KINDS.find((known) => known === kind) ?? 'chore'

export const QueueRow = z.object({
  project: z.string(),
  state: z.enum(['run', 'drain']),
  prio: z.number().int(),
  set_at: z.date(),
  set_by: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
  reason: z.string().nullable(),
  until: z.date().nullable(),
  paused: z.boolean(),
})

/** A queue row as read at `now`: a drain past its end reads as `run` and is `lapsed` (nothing is written). */
export const liveQueueRows = (rows: readonly z.infer<typeof QueueRow>[], now: Date) =>
  rows.map((row) => {
    const lapsed = drainLapsed(row, now)
    return { ...row, state: lapsed ? ('run' as const) : row.state, lapsed }
  })

const RECENT_MS = 24 * 3_600_000

/** The switches somebody set, as `QueueStatesView` has them: a `run` row with no setter exists for a priority alone. */
export const switchesOf = (
  rows: readonly (z.infer<typeof QueueRow> & { lapsed: boolean })[],
): FlowModel['queueStates']['switches'] => {
  const set = rows
    .filter((row) => row.state !== 'run' || row.set_by !== null)
    .map(
      (row) =>
        [
          row.project,
          {
            state: row.state,
            setAt: row.set_at.toISOString(),
            setBy: row.set_by,
            reason: row.reason,
            until: row.until?.toISOString() ?? null,
            lapsed: row.lapsed,
            paused: isPaused(row),
          },
        ] as const,
    )
  return {
    queue: set.find(([project]) => project === '')?.[1] ?? null,
    projects: Object.fromEntries(set.filter(([project]) => project !== '')),
  }
}

type OpenRow = z.infer<typeof Open>

/** Every open Issue with its stored state, its wait, its filed words and since when it is in that state. The Flow and the Pulse read it. */
export async function readOpenIssueRows(sql: SQL): Promise<OpenRow[]> {
  const rows: unknown[] = await sql`
    SELECT i.id, i.repo, i.state, i.wait_reason, f.payload->>'title' AS title, i.name,
      f.payload->>'origin' AS origin,
      COALESCE((SELECT k.payload->>'kind' FROM factory.issue_events k WHERE k.issue_id = i.id AND k.kind = 'settled' AND k.result = 'applied' ORDER BY k.version DESC LIMIT 1), f.payload->>'kind') AS kind, COALESCE(s.at, f.at) AS since,
      ${sql.unsafe(RECOVERED_SQL)} AS recovered
    FROM factory.issues i
    JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    LEFT JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state IS DISTINCT FROM x.from_state
      ORDER BY x.version DESC LIMIT 1
    ) s ON true
    WHERE i.state <> 'closed'
    ORDER BY since, i.id`
  return rows.map((raw) => Open.parse(raw))
}

/** Issues closed done or healed in 168 hourly windows that end at `now` (index 0 the oldest, 167 the last hour). The Flow trend and the Pulse read it. */
export async function readShippedHourly(sql: SQL, now: Date): Promise<number[]> {
  const rows: unknown[] = await sql`
    SELECT (167 - floor(extract(epoch FROM ${now}::timestamptz - c.at) / 3600))::int AS bucket, count(*)::int AS count
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed'
      ORDER BY x.version DESC LIMIT 1
    ) c ON true
    WHERE i.state = 'closed' AND i.outcome IN ('done', 'healed')
      AND c.at > ${now}::timestamptz - interval '168 hours' AND c.at <= ${now}
    GROUP BY bucket`
  const hourly = Array<number>(168).fill(0)
  for (const raw of rows) {
    const row = TrendShipped.parse(raw)
    if (row.bucket >= 0 && row.bucket < 168) hourly[row.bucket] = row.count
  }
  return hourly
}

/** The Issues by state, what closed in the last day, the 7-day trend, the counts per project and the queue state per scope. Read-only SQL. */
export async function readFlow(
  sql: SQL,
  options: {
    now: Date
    /** limits `states`, `closedRecently` and `perProject` to one repo; `work`, `trend` and the queue states stay the factory's */
    repo?: string
    queue?: QueueReasons
    /** the read token: a work repo's words go */ redact?: boolean
    /** the role table's lead row, for the seat of an Issue with no lead yet */ seatTable?: SeatTable
  },
): Promise<FlowModel> {
  const { now } = options
  const openProjects = options.redact ? await loadOpenProjects(sql) : []
  const hidden = (repo: string): boolean => options.redact === true && isWorkRepo(repo, openProjects)
  const repoOf = (repo: string): string => (hidden(repo) ? REDACTED_REPO : repo)
  const titleOf = (repo: string, title: string): string => (hidden(repo) ? REDACTED_TITLE : changeTitle(title))
  const shortFor = (row: { repo: string; title: string; name: string | null }): string =>
    hidden(row.repo) ? REDACTED_TITLE : shortOf(row.name, row.title, row.repo)
  // matched on the name the answer shows, so the read token cannot ask for a work repo by its own name
  const wanted = (repo: string): boolean => options.repo === undefined || repoOf(repo) === options.repo
  const open = await readOpenIssueRows(sql)
  const closedRows: unknown[] = await sql`
    SELECT i.id, i.repo, i.outcome, f.payload->>'title' AS title, i.name, f.payload->>'origin' AS origin,
      COALESCE((SELECT k.payload->>'kind' FROM factory.issue_events k WHERE k.issue_id = i.id AND k.kind = 'settled' AND k.result = 'applied' ORDER BY k.version DESC LIMIT 1), f.payload->>'kind') AS kind, c.at AS closed_at
    FROM factory.issues i
    JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed'
      ORDER BY x.version DESC LIMIT 1
    ) c ON true
    WHERE i.state = 'closed' AND c.at >= ${new Date(now.getTime() - RECENT_MS)}
    ORDER BY c.at DESC, i.id DESC`
  const closed = closedRows.map((raw) => Closed.parse(raw)).filter((row) => wanted(row.repo))
  const samples = Array.from({ length: 8 }, (_, i) => new Date(now.getTime() - (7 - i) * DAY_MS))
  const first = samples[0] ?? now
  const before = new Date(first.getTime() - 7 * DAY_MS)
  // the state of an Issue at T is the to_state of its latest applied event at or before T; sample n is now - (7 - n) days
  const trendStates: unknown[] = await sql`
    SELECT g.n, s.to_state AS state, count(*)::int AS count
    FROM generate_series(0, 7) g(n)
    CROSS JOIN factory.issues i
    CROSS JOIN LATERAL (
      SELECT x.to_state FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.at <= ${now}::timestamptz - (7 - g.n) * interval '1 day'
      ORDER BY x.version DESC LIMIT 1
    ) s
    WHERE s.to_state = ANY(${sql.array([...OPEN_ISSUE_STATES], 'TEXT')})
    GROUP BY g.n, s.to_state`
  // daily windows (before, before + 1 d], ...: 0-6 the week before the samples, 7-13 the week they cover
  const trendShipped: unknown[] = await sql`
    SELECT (ceil(extract(epoch FROM c.at - ${before}::timestamptz) / 86400) - 1)::int AS bucket, count(*)::int AS count
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed'
      ORDER BY x.version DESC LIMIT 1
    ) c ON true
    WHERE i.state = 'closed' AND i.outcome IN ('done', 'healed') AND c.at > ${before} AND c.at <= ${now}
    GROUP BY bucket`
  // the same count in windows that end at `now`: 168 hourly ones (bucket 0 the oldest) and 30 daily ones
  const trendHourly = await readShippedHourly(sql, now)
  const trendDaily30: unknown[] = await sql`
    SELECT (29 - floor(extract(epoch FROM ${now}::timestamptz - c.at) / 86400))::int AS bucket, count(*)::int AS count
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed'
      ORDER BY x.version DESC LIMIT 1
    ) c ON true
    WHERE i.state = 'closed' AND i.outcome IN ('done', 'healed')
      AND c.at > ${now}::timestamptz - interval '30 days' AND c.at <= ${now}
    GROUP BY bucket`
  const scopes: unknown[] = await sql`
    SELECT project, state, prio, set_at, set_by, reason, until, paused FROM factory.capacity_queue_states`

  const seats = await readLeadSeats(
    sql,
    [...open.filter((row) => wanted(row.repo)), ...closed].map((row) => row.id),
    options.seatTable,
  )
  const columns: FlowModel['states'] = {
    settling: { count: 0, issues: [] },
    queued: { count: 0, issues: [] },
    working: { count: 0, issues: [] },
    waiting: { count: 0, issues: [] },
    watching: { count: 0, issues: [] },
  }
  const perProject = new Map<string, { open: number; work: WorkCounts }>()
  const work = emptyWorkCounts()
  for (const row of open) {
    // the three counts of the whole factory, whatever the answer is limited to
    const placed = { state: row.state, waitReason: row.wait_reason, queueKind: options.queue?.get(row.id)?.kind }
    addIssue(work, placed)
    if (!wanted(row.repo)) continue
    const issue: FlowIssue = {
      id: row.id,
      repo: repoOf(row.repo),
      title: titleOf(row.repo, row.title),
      short: shortFor(row),
      origin: row.origin,
      kind: kindOf(row.kind),
      since: row.since.toISOString(),
      waitReason: row.wait_reason,
      queue: row.state === 'queued' && !hidden(row.repo) ? (options.queue?.get(row.id) ?? null) : null,
      seat: seats.get(row.id) ?? null,
      ...(row.recovered && kindOf(row.kind) === 'incident' ? { recovered: true as const } : {}),
    }
    const column = columns[row.state]
    column.count++
    column.issues.push(issue)
    const counts = perProject.get(repoOf(row.repo)) ?? { open: 0, work: emptyWorkCounts() }
    counts.open++
    // the one definition of the three counts, their reasons (`reasonOf`): they add up to `open`; a hidden repo still counts by its real queue reason
    addIssue(counts.work, placed)
    perProject.set(repoOf(row.repo), counts)
  }

  const trend: FlowModel['trend'] = {
    at: samples.map((sample) => sample.toISOString()),
    states: {
      settling: Array<number>(8).fill(0),
      queued: Array<number>(8).fill(0),
      working: Array<number>(8).fill(0),
      waiting: Array<number>(8).fill(0),
      watching: Array<number>(8).fill(0),
    },
    shipped: Array<number>(7).fill(0),
    shippedBefore: 0,
    shippedHourly: Array<number>(168).fill(0),
    shippedDaily30: Array<number>(30).fill(0),
  }
  for (const raw of trendStates) {
    const row = TrendState.parse(raw)
    trend.states[row.state][row.n] = row.count
  }
  for (const raw of trendShipped) {
    const row = TrendShipped.parse(raw)
    if (row.bucket < 7) trend.shippedBefore += row.count
    else trend.shipped[row.bucket - 7] = row.count
  }
  trend.shippedHourly = trendHourly
  for (const raw of trendDaily30) {
    const row = TrendShipped.parse(raw)
    if (row.bucket >= 0 && row.bucket < 30) trend.shippedDaily30[row.bucket] = row.count
  }

  const states = liveQueueRows(
    scopes.map((raw) => QueueRow.parse(raw)),
    now,
  )
  return {
    at: now.toISOString(),
    states: columns,
    closedRecently: closed.map((row) => ({
      id: row.id,
      repo: repoOf(row.repo),
      title: titleOf(row.repo, row.title),
      short: shortFor(row),
      origin: row.origin,
      kind: kindOf(row.kind),
      outcome: row.outcome,
      closedAt: row.closed_at.toISOString(),
      seat: seats.get(row.id) ?? null,
    })),
    perProject: [...perProject]
      .map(([repo, counts]) => ({ repo, ...counts }))
      .sort((a, b) => a.repo.localeCompare(b.repo)),
    work,
    trend,
    queueStates: {
      global: states.find((row) => row.project === '')?.state ?? 'run',
      switches: switchesOf(states.filter((row) => row.project === '' || !hidden(row.project))),
      // a work project's name is its words: under the read token its scope is not listed
      projects: Object.fromEntries(
        states.filter((row) => row.project !== '' && !hidden(row.project)).map((row) => [row.project, row.state]),
      ),
      prios: Object.fromEntries(
        states
          .filter((row) => row.project !== '' && row.prio !== 0 && !hidden(row.project))
          .map((row) => [row.project, row.prio]),
      ),
    },
  }
}
