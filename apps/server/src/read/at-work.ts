import {
  AT_WORK_STATIONS,
  type AtWork,
  type AtWorkAgent,
  type AtWorkStation,
  type SpanKind,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { MergeStandings } from '../domains/improve/ports.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { leadKeyOf } from './sessions.ts'
import { boundedRead } from './bounded.ts'
import { readOpenIssueRows } from './flow.ts'
import { mergeSpans, placing, type Rows, stationOf, stepSpans, turnSpans } from './issue-spans.ts'
import { readProductRows } from './now.ts'
import { type SeatTable, readLeadSeats } from './seats.ts'
import { REDACTED_TITLE } from './work.ts'

/**
 * Every change with an agent at work and the station it stands at (`GET /v1/at-work`): the station rule of
 * `issue-spans.ts`, over sources read once for all of them. Its rows are the open rows the now read counts, so the two
 * agree. A work repo's change carries no words. Read-only SQL; the host is asked outside the transaction.
 */

const TIMEOUT_MS = 5_000
const LINE_TIMEOUT_MS = 2_000
const DAY_MS = 86_400_000
/** How far back the finished periods of a station are read, and how many it takes to say what is usual. */
const SAMPLE_DAYS = 7
const SAMPLE_MIN = 10
/** A slot wait under this is a grant at once, not a stay at the station. */
const WAITED_MS = 1_000

const date = z.coerce.date()
const nullDate = z.coerce.date().nullable()
const AttemptRow = z.object({
  issue_id: z.string(),
  attempt: z.coerce.number(),
  branch: z.string().nullable(),
  worktree: z.string().nullable(),
  started_at: nullDate,
  first_try_at: date,
  gone_at: nullDate,
})
const HookRow = z.object({
  issue_id: z.string(),
  session: z.string(),
  attempt: z.coerce.number(),
  kind: z.string(),
  at: date,
})
const SlotRow = z.object({
  name: z.string(),
  requested_at: date,
  granted_at: nullDate,
  slot: z.coerce.number().nullable(),
  leased_until: nullDate,
  seen_at: date,
  host: z.string().nullable(),
  cwd: z.string().nullable(),
})
const PlanRow = z.object({ id: z.string(), plan: z.string().nullable() })
const WatchRow = z.object({ issue_id: z.string(), started_at: date, window_ms: z.coerce.number() })
const SampleRow = z.object({
  station: z.enum(AT_WORK_STATIONS),
  n: z.coerce.number(),
  p50: z.coerce.number(),
  p90: z.coerce.number(),
})

type Sample = z.infer<typeof SampleRow>
type Attempt = z.infer<typeof AttemptRow>
type OpenRow = Awaited<ReturnType<typeof readOpenIssueRows>>[number]

/** What each station usually takes, in seconds: the finished turns, steps, slot waits, lands and reviews since `from`. */
async function readSamples(tx: SQL, from: Date): Promise<Map<AtWorkStation, Sample>> {
  const rows: unknown[] = await tx`
    WITH samples AS (
      SELECT 'building' AS station, seconds FROM (
        SELECT kind, extract(epoch FROM lead(at) OVER (PARTITION BY session ORDER BY at, seq) - at) AS seconds
        FROM factory.lead_hook_events
        WHERE at >= ${from} AND (kind IN ('turn_started', 'turn_ended', 'api_error', 'session_ended', 'pane_gone')
          OR (kind = 'session_started' AND coalesce(payload->>'source', '') <> 'compact'))
      ) turns WHERE kind = 'turn_started' AND seconds IS NOT NULL
      UNION ALL
      SELECT 'checking', s.ms / 1000.0 FROM factory.step_costs c
        CROSS JOIN LATERAL (VALUES (c.duration_ms, 0), (c.wait_ms, ${WAITED_MS})) s (ms, least)
        WHERE c.at >= ${from} AND c.cwd LIKE '%/.claude/worktrees/factory-%' AND s.ms >= s.least
      UNION ALL
      SELECT 'landing', extract(epoch FROM released_at - requested_at) FROM factory.merge_windows
        WHERE released_at >= ${from} AND acquired_at IS NOT NULL AND exit_code = 0
      UNION ALL
      SELECT 'reviewing', (thread->>'wallMs')::numeric / 1000 FROM (
        SELECT DISTINCT ON (thread->>'job') thread FROM factory.quality_evidence e
          CROSS JOIN LATERAL jsonb_array_elements(e.payload->'threads') thread
          WHERE e.kind = 'review' AND e.at >= ${from} AND jsonb_typeof(e.payload->'threads') = 'array'
      ) reviews WHERE thread->>'wallMs' IS NOT NULL
    )
    SELECT station, count(*) AS n,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) AS p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY seconds) AS p90
    FROM samples GROUP BY station`
  return new Map(rows.map((row) => SampleRow.parse(row)).map((row) => [row.station, row]))
}

async function readRows(tx: SQL) {
  const open = (await readOpenIssueRows(tx)).filter((row) => ['working', 'waiting', 'watching'].includes(row.state))
  const ids = open.map((row) => row.id)
  if (ids.length === 0) return { open, attempts: [], hooks: [], slots: [], plans: [], watches: [] }
  const attempts: unknown[] = await tx`
    SELECT issue_id, attempt, branch, worktree_path AS worktree, started_at, first_try_at, gone_at
    FROM factory.lead_attempts WHERE issue_id IN ${tx(ids)} ORDER BY issue_id, attempt`
  const working = open.filter((row) => row.state === 'working').map((row) => row.id)
  // by whole sessions: a turn ends at its session's next event
  const hooks: unknown[] =
    working.length === 0
      ? []
      : await tx`
          SELECT issue_id, session, attempt, kind, at FROM factory.lead_hook_events
          WHERE session IN (SELECT session FROM factory.lead_hook_events WHERE issue_id IN ${tx(working)})
            AND (kind IN ('turn_started', 'turn_ended', 'api_error', 'session_ended', 'pane_gone')
              OR (kind = 'session_started' AND coalesce(payload->>'source', '') <> 'compact'))
          ORDER BY session, at, seq`
  const slots: unknown[] = await tx`
    SELECT name, requested_at, granted_at, slot, leased_until, seen_at, host, cwd FROM factory.capacity_slots`
  const plans: unknown[] = await tx`SELECT id, plan FROM factory.issues WHERE id IN ${tx(ids)}`
  const watches: unknown[] = await tx`
    SELECT DISTINCT ON (issue_id) issue_id, started_at, window_ms FROM factory.quality_watches
    WHERE issue_id IN ${tx(ids)} AND answered_at IS NULL ORDER BY issue_id, watch DESC`
  return {
    open,
    attempts: attempts.map((row) => AttemptRow.parse(row)),
    hooks: hooks.map((row) => HookRow.parse(row)),
    slots: slots.map((row) => SlotRow.parse(row)),
    plans: plans.map((row) => PlanRow.parse(row)),
    watches: watches.map((row) => WatchRow.parse(row)),
  }
}

type Standing = { askedAt: Date | null; heldSince: Date | null; deployingSince: Date | null }

async function standingsWithin(
  port: MergeStandings,
  worktrees: readonly string[],
  ms: number,
): Promise<ReadonlyMap<string, Standing> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  const answer = port.standings(worktrees).then((found) => {
    if (found.ok) return found.value
    reportLine('warn', `the at-work read has no merge line: ${found.error.detail}`, 'read.at_work_line_failed')
    return null
  })
  try {
    return await Promise.race([answer, late])
  } finally {
    clearTimeout(timer)
  }
}

const STATION_OF: Partial<Record<SpanKind, AtWorkStation>> = {
  owner: 'building',
  agent: 'building',
  check: 'checking',
  slot_wait: 'checking',
  review: 'reviewing',
  merge_line: 'landing',
  merge_window: 'landing',
}

interface Found {
  station: AtWorkStation
  since: string | null
  on: string
}

/** Each change's own hook events: by whole sessions, as `issue-spans.ts` reads them. */
function hooksByIssue(hooks: readonly z.infer<typeof HookRow>[]): (issue: string) => z.infer<typeof HookRow>[] {
  const bySession = Map.groupBy(hooks, (hook) => hook.session)
  const sessions = Map.groupBy(hooks, (hook) => hook.issue_id)
  return (issue) =>
    [...new Set(sessions.get(issue)?.map((hook) => hook.session))].flatMap((session) => bySession.get(session) ?? [])
}

/** The station of one change in work. */
function stationAt(
  row: OpenRow,
  attempts: readonly Attempt[],
  sources: { hooks: z.infer<typeof HookRow>[]; slots: z.infer<typeof SlotRow>[] },
  line: Standing | null | undefined,
  now: Date,
): Found {
  if (line?.deployingSince && !line.heldSince)
    return { station: 'going_live', since: line.deployingSince.toISOString(), on: 'its call holds a deploy lock' }
  const rows: Pick<Rows, 'issue' | 'attempts' | 'events' | 'hooks' | 'slots' | 'steps' | 'windows'> = {
    issue: { repo: row.repo, state: row.state, wait: row.wait_reason },
    attempts: [...attempts],
    events: [],
    hooks: sources.hooks,
    // its own slots, by the rule of `issue-spans.ts`: named after it, or run in one of its worktrees
    slots: sources.slots.filter(
      (slot) =>
        slot.name.startsWith(`factory-${row.id.slice('issue_'.length)}-`) ||
        attempts.some((a) => a.worktree && (slot.cwd === a.worktree || slot.cwd?.startsWith(`${a.worktree}/`))),
    ),
    steps: [],
    windows: [],
  }
  const place = placing(rows.attempts)
  const spans = [...turnSpans(rows), ...stepSpans(rows, place, now), ...mergeSpans(rows, place, line ?? null)]
  spans.sort((a, b) => a.from.getTime() - b.from.getTime())
  // no line asked (no worktree) is not one that failed to answer
  const found = stationOf(rows, spans, line !== null)
  if (!found) return { station: 'unknown', since: null, on: 'the Issue is closed' }
  const { kind, since, on } = found
  if (kind !== 'unknown') return { station: STATION_OF[kind] ?? 'unknown', since, on }
  // a turn that ended by itself leaves CI or the merge; one cut by an error or a lost lead says nothing
  const last = spans.findLast((s) => s.kind === 'agent' && s.attempt === attempts.at(-1)?.attempt)
  if (last?.why === 'turn_ended') return { station: 'landing', since, on }
  return {
    station: 'unknown',
    since,
    on: `no open turn, step or merge line${last?.why ? `, the last turn ended by ${last.why}` : ''}`,
  }
}

/** The session key of the last attempt's lead, the address of its own page. */
const agentOf = (issue: string, attempt: Attempt | undefined): string | null =>
  attempt ? leadKeyOf(issue, attempt.attempt) : null

/** The samples of the last seven days, none before the counting epoch. */
export function readStationSamples(
  sql: SQL,
  { now, epoch }: { now: Date; epoch?: Date | null | undefined },
): Promise<Map<AtWorkStation, Sample>> {
  const since = new Date(now.getTime() - SAMPLE_DAYS * DAY_MS)
  return boundedRead(sql, TIMEOUT_MS, (tx) => readSamples(tx, epoch && epoch > since ? epoch : since))
}

export interface AtWorkOptions {
  /** the samples as a caller keeps them; absent, they are read with this answer */
  samples?: (() => ReturnType<typeof readStationSamples>) | undefined
  now: Date
  productsFile: string
  seatTable?: SeatTable | undefined
  /** the counting epoch: no sample before it is read */
  epoch?: Date | null | undefined
  /** the live merge line; absent, it did not answer */
  mergeLine?: MergeStandings | undefined
  lineTimeoutMs?: number
}

export async function readAtWork(sql: SQL, options: AtWorkOptions): Promise<AtWork> {
  const { now, mergeLine, lineTimeoutMs = LINE_TIMEOUT_MS } = options
  // the samples are the slowest part and need nothing of the rows: read beside them
  const [products, rows, samples] = await Promise.all([
    readProductRows(sql, options.productsFile),
    boundedRead(sql, TIMEOUT_MS, readRows),
    options.samples ? options.samples() : readStationSamples(sql, options),
  ])
  const attemptsOf = Map.groupBy(rows.attempts, (a) => a.issue_id)
  const worktreeOf = (id: string) => attemptsOf.get(id)?.at(-1)?.worktree ?? null
  const working = rows.open.filter((row) => row.state === 'working')
  const worktrees = working.flatMap((row) => worktreeOf(row.id) ?? [])
  // outside the transaction: the line is asked of the host, and the seats call the role table's port
  const seats = await readLeadSeats(
    sql,
    working.map((row) => row.id),
    options.seatTable,
  )
  const lines = mergeLine ? await standingsWithin(mergeLine, worktrees, lineTimeoutMs) : null
  const plans = new Map(rows.plans.map((p) => [p.id, p.plan]))
  const watches = new Map(rows.watches.map((w) => [w.issue_id, w]))

  const change = (row: OpenRow) => {
    const product = products.rowOf(row.repo)
    // the now read's rule: a work repo, or one of no known project, is in other, without words
    const other = !product
    return {
      issue: row.id,
      title: other ? REDACTED_TITLE : row.title,
      product: other ? null : product,
      plan: other ? null : (plans.get(row.id) ?? null),
      startedAt: attemptsOf.get(row.id)?.at(-1)?.started_at?.toISOString() ?? null,
    }
  }

  const hooksOf = hooksByIssue(rows.hooks)
  const agents = working.map((row): AtWorkAgent => {
    const worktree = worktreeOf(row.id)
    const line = worktree ? (lines ? lines.get(worktree) : null) : undefined
    const found = stationAt(row, attemptsOf.get(row.id) ?? [], { hooks: hooksOf(row.id), slots: rows.slots }, line, now)
    const sample = samples.get(found.station)
    const usual = sample && sample.n >= SAMPLE_MIN ? sample : null
    const at = change(row)
    return {
      ...at,
      station: found.station,
      since: found.since,
      usualMinutes: usual ? Math.round(usual.p50 / 6) / 10 : null,
      stuck: usual !== null && found.since !== null && (now.getTime() - Date.parse(found.since)) / 1000 > usual.p90,
      // a step's name is the repo's own words
      on: at.product === null && found.station === 'checking' ? 'a test slot' : found.on,
      agent: agentOf(row.id, attemptsOf.get(row.id)?.at(-1)),
      seat: seats.get(row.id) ?? null,
    }
  })

  return {
    at: now.toISOString(),
    agents,
    proving: rows.open
      .filter((row) => row.state === 'watching')
      .map((row) => {
        const watch = watches.get(row.id)
        return {
          ...change(row),
          since: row.since.toISOString(),
          until: watch ? new Date(watch.started_at.getTime() + watch.window_ms).toISOString() : null,
        }
      }),
    aside: rows.open
      .filter((row) => row.state === 'waiting')
      .map((row) => ({ ...change(row), since: row.since.toISOString(), reason: row.wait_reason ?? 'unknown' })),
  }
}
