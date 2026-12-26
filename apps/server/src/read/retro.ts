import type { SQL } from 'bun'
import * as z from 'zod'
import {
  type FrictionModel,
  type KpiModel,
  type RetroCapacity,
  type RetroCapacityFigure,
  type RetroLedgerEntry,
  type RetroModel,
  type RetroSample,
  type RetroSession,
  type RetroThroughput,
  type RetroToolErrors,
  THRESHOLDS,
} from '@software-factory/contract'
import { isFlat } from '../kernel/flat.ts'
import type { CiTimes } from '../domains/improve/ports.ts'
import { transcriptPathNow } from '../kernel/transcript-archive.ts'
import { apiBlockedMinutes } from './api-errors.ts'
import { capacityFigures, tuneConstant } from './capacity-tuning.ts'
import { type CapacityConstants, readCapacityLoop } from './capacity-loop.ts'
import { readFriction } from './friction.ts'
import type { QueueReasons } from './flow.ts'
import { readThroughput } from './throughput.ts'
import { readKpis, type Window } from './kpis.ts'
import { readRetroBuild } from './retro-build.ts'
import { readRetroSettings } from './retro-settings.ts'
import { readWaste } from './retro-waste.ts'
import { readTaste } from './retro-taste.ts'
import { readWorkers } from './retro-workers.ts'
import { isWorkRepo, loadOpenProjects, type OpenProject, REDACTED_REPO } from './work.ts'
import { redactKpis } from './kpis-redact.ts'
import { redactCapacityLoop, redactThroughput } from './throughput-redact.ts'
import { REGRESSION_CAUSES, regressionCause } from './kpis-flow.ts'
import { windowOf } from './stats.ts'
import { boundedRead } from './bounded.ts'
import { reportCauseOnce } from './report-cause.ts'
import { USAGE_TIMEOUT_MS } from './usage.ts'
import { plain } from './words.ts'

/** Issues listed per sample. */
const SAMPLE_SIZE = 10

const Ref = z.object({ issue_id: z.string() })

const sessionsOf = async (sql: SQL, w: Window, archiveDir?: string): Promise<RetroSession[]> => {
  const rows: unknown[] = await sql`
    SELECT DISTINCT ON (issue_id, attempt, payload->>'transcriptPath') issue_id, attempt,
      payload->>'model' AS model, payload->>'account' AS account, payload->>'transcriptPath' AS path
    FROM factory.lead_hook_events
    WHERE kind = 'session_started' AND at >= ${w.from} AND at < ${w.to}
    ORDER BY issue_id, attempt, payload->>'transcriptPath', at`
  return rows.map((raw) => {
    const row = z
      .object({
        issue_id: z.string(),
        attempt: z.coerce.number().int(),
        model: z.string().nullable(),
        account: z.string().nullable(),
        path: z.string().nullable(),
      })
      .parse(raw)
    return {
      issue: row.issue_id,
      attempt: row.attempt,
      model: row.model,
      account: row.account,
      transcriptPath: row.path
        ? transcriptPathNow(archiveDir, {
            issue: Number(row.issue_id.slice('issue_'.length)),
            attempt: row.attempt,
            path: row.path,
          })
        : null,
    }
  })
}

const Sample = z.object({ issue_id: z.string(), why: z.string().nullable(), ms: z.coerce.number().nullable() })
const samples = (rows: unknown[]): RetroSample[] =>
  rows.map((raw) => {
    const row = Sample.parse(raw)
    return { issue: row.issue_id, why: row.why ?? '', ms: row.ms }
  })

/** First watches that regressed in the window, by cause. */
async function regressed(sql: SQL, w: Window): Promise<RetroSample[]> {
  const rows: unknown[] = await sql`
    SELECT k.issue_id,
      (SELECT array_agg((c->>'name') || '|' || coalesce(c->>'detail', ''))
        FROM (SELECT x.checks FROM factory.quality_checks x WHERE x.watch_key = k.key ORDER BY x.n DESC LIMIT 1) l,
        jsonb_array_elements(l.checks) c
        WHERE (c->>'ok')::boolean = false AND coalesce((c->>'inherited')::boolean, false) = false) AS failed
    FROM factory.quality_watches k
    WHERE k.watch = 1 AND k.answer = 'regressed' AND k.answered_at >= ${w.from} AND k.answered_at < ${w.to}
    ORDER BY k.answered_at DESC LIMIT ${SAMPLE_SIZE}`
  return rows.map((raw) => {
    const row = Ref.extend({ failed: z.array(z.string()).nullable() }).parse(raw)
    const cause = regressionCause(row.failed ?? [])
    return { issue: row.issue_id, why: REGRESSION_CAUSES.find(([key]) => key === cause)?.[1] ?? cause, ms: null }
  })
}

const stalled = async (sql: SQL, w: Window) =>
  samples(
    await sql`
      SELECT issue_id, why, NULL::float8 AS ms FROM (
        SELECT DISTINCT ON (issue_id) issue_id, wait->>'reason' AS why, at FROM factory.issue_events
        WHERE result = 'applied' AND to_state = 'waiting' AND wait->>'reason' IN ('wall', 'unreported', 'blocked', 'lead_gone', 'regressed')
          AND at >= ${w.from} AND at < ${w.to}
        ORDER BY issue_id, at DESC) s
      ORDER BY at DESC, issue_id LIMIT ${SAMPLE_SIZE}`,
  )

const slowest = async (sql: SQL, w: Window) =>
  samples(
    await sql`
      SELECT c.issue_id, 'cycle' AS why, extract(epoch FROM (c.at - f.at)) * 1000 AS ms
      FROM factory.issue_events c
      JOIN factory.issue_events f ON f.issue_id = c.issue_id AND f.kind = 'filed' AND f.version = 1
      WHERE c.result = 'applied' AND c.to_state = 'closed' AND c.outcome = 'done' AND c.at >= ${w.from} AND c.at < ${w.to}
      ORDER BY ms DESC LIMIT ${SAMPLE_SIZE}`,
  )

const refused = async (sql: SQL, w: Window) =>
  samples(
    await sql`
      SELECT issue_id, plain_detail AS why, NULL::float8 AS ms FROM (
        SELECT DISTINCT ON (issue_id) issue_id, kind || ': ' || coalesce(detail, 'no reason given') AS plain_detail, at
        FROM factory.issue_events WHERE result = 'refused' AND at >= ${w.from} AND at < ${w.to}
        ORDER BY issue_id, at DESC) r
      ORDER BY at DESC LIMIT ${SAMPLE_SIZE}`,
  ).map((s) => ({ ...s, why: plain(s.why, 160) }))

const dropped = async (sql: SQL, w: Window) =>
  samples(
    await sql`
      SELECT c.issue_id, c.outcome || ': ' || coalesce(c.payload->>'reason', '') AS why, NULL::float8 AS ms
      FROM factory.issue_events c
      WHERE c.result = 'applied' AND c.to_state = 'closed' AND c.outcome IN ('dropped', 'cancelled')
        AND c.at >= ${w.from} AND c.at < ${w.to}
        AND EXISTS (SELECT 1 FROM factory.issue_events a WHERE a.issue_id = c.issue_id AND a.kind = 'admitted' AND a.result = 'applied')
      ORDER BY c.at DESC LIMIT ${SAMPLE_SIZE}`,
  ).map((s) => ({ ...s, why: plain(s.why, 160) }))

/** Better, worse or flat against `before`, in the direction the signal wanted the number to go. */
export function movedOf(before: number, now: number, direction: 'up' | 'down'): 'better' | 'worse' | 'flat' {
  const change = before === 0 ? (now === 0 ? 0 : Math.sign(now)) : (now - before) / Math.abs(before)
  if (isFlat(change)) return 'flat'
  return change > 0 === (direction === 'up') ? 'better' : 'worse'
}

/**
 * Subjects that name a friction count, not a KPI or capacity figure, and the count each one reads: a retro finding
 * names `unreviewed_ship` for the ships with no review and `regression_cause` for the regressed Watches. The
 * figure is the count per closed Issue (`perIssue`), so a 7-day and a 30-day window compare; a `--figure` of that kind is
 * the same rate.
 */
export const FRICTION_MARKER_KEYS: Readonly<Record<string, string>> = {
  unreviewed_ship: 'unreviewed_ship',
  unstated_acceptance: 'unstated_acceptance',
  unproven_ci: 'unproven_ci',
  regression: 'regression',
  regression_cause: 'regression',
}

/**
 * A friction count's rate per closed Issue, by its key. An `api_refused:<operation>` with no status is the sum over the
 * operation's statuses. A refusal count exists only while the window holds one, so an absent `api_refused` key reads 0
 * once an Issue closed: the refusals stopped.
 */
function frictionFigure(key: string, friction: FrictionModel): number | null {
  const counted = friction.counts.find((c) => c.key === key)
  if (counted !== undefined) return counted.perIssue
  if (!key.startsWith('api_refused:') || friction.closed === 0) return null
  return friction.counts.filter((c) => c.key.startsWith(`${key}:`)).reduce((sum, c) => sum + (c.perIssue ?? 0), 0)
}

/**
 * The figure a finding's subject reads now: a KPI, a part of one or a figure beside one (a figure that was a KPI of its own
 * keeps its key there), a capacity figure, or a friction count per closed Issue; null when none holds it.
 */
export function figureOf(
  key: string,
  sources: { kpis: KpiModel; capacity?: readonly RetroCapacityFigure[]; friction?: FrictionModel | null },
): number | null {
  const kpi = sources.kpis.kpis.find((k) => k.key === key)?.value
  if (kpi !== undefined && kpi !== null) return kpi
  const part = sources.kpis.kpis.flatMap((k) => [...k.parts, ...k.beside]).find((p) => p.key === key)?.value
  if (part !== undefined) return part
  const figure = sources.capacity?.find((f) => f.key === key)?.value
  if (figure !== undefined && figure !== null) return figure
  // a subject is free text: `constructor` must not find the marker map's prototype
  const counted = Object.hasOwn(FRICTION_MARKER_KEYS, key) ? (FRICTION_MARKER_KEYS[key] ?? key) : key
  return sources.friction ? frictionFigure(counted, sources.friction) : null
}

/**
 * The findings of the retro and of the throughput loop (rows of `loop_findings`), against the figures as they are now: the
 * figure each was filed against, whether its Issue shipped, and what the figure did.
 */
async function ledgerOf(
  sql: SQL,
  kpis: KpiModel,
  capacity: readonly RetroCapacityFigure[] = [],
  friction: FrictionModel | null = null,
): Promise<RetroLedgerEntry[]> {
  const rows: unknown[] = await sql`
    SELECT lf.issue_id, lf.loop, lf.class, lf.key, lf.figure, lf.direction, lf.filed_at, lf.signal_id,
      CASE WHEN lf.loop = 'throughput' THEN lf.measured END AS loop_after,
      s.title, i.state, i.outcome,
      (SELECT max(e.at) FROM factory.issue_events e
        WHERE e.issue_id = lf.issue_id AND e.kind = 'shipped' AND e.result = 'applied') AS shipped_at
    FROM factory.loop_findings lf LEFT JOIN factory.issues i ON i.id = lf.issue_id
      LEFT JOIN factory.intake_signals s ON s.id = lf.signal_id
    WHERE lf.loop IN ('retro', 'throughput') AND lf.signal_id IS NOT NULL ORDER BY lf.filed_at, lf.issue_id`
  const windowFrom = new Date(kpis.window.from).getTime()
  const entries: RetroLedgerEntry[] = []
  for (const raw of rows) {
    const row = z
      .object({
        issue_id: z.string(),
        loop: z.string(),
        class: z.string(),
        key: z.string(),
        figure: z.coerce.number().nullable(),
        direction: z.enum(['up', 'down']).nullable(),
        filed_at: z.coerce.date(),
        signal_id: z.string().nullable(),
        loop_after: z.coerce.number().nullable(),
        title: z.string().nullable(),
        state: z.string().nullable(),
        outcome: z.string().nullable(),
        shipped_at: z.coerce.date().nullable(),
      })
      .parse(raw)
    const direction = row.direction ?? 'down'
    // A throughput finding carries its own after, read over the 3 days past its ship: that is a clean window, the KPI table has no such figure.
    const now =
      row.loop_after ??
      figureOf(row.key, { kpis, capacity, friction }) ??
      figureOf(row.class, { kpis, capacity, friction })
    const measured =
      row.shipped_at === null
        ? 'not_shipped'
        : row.figure === null || now === null
          ? 'unknown'
          : row.loop_after !== null || row.shipped_at.getTime() <= windowFrom
            ? 'after'
            : 'partial'
    entries.push({
      signal: row.signal_id ?? row.issue_id,
      title: row.title ?? '',
      filedAt: row.filed_at.toISOString(),
      issue: row.issue_id,
      state: row.state,
      outcome: row.outcome,
      shippedAt: row.shipped_at?.toISOString() ?? null,
      kpi: row.class,
      before: row.figure,
      direction,
      now,
      measured,
      moved:
        (measured === 'after' || measured === 'partial') && row.figure !== null && now !== null
          ? movedOf(row.figure, now, direction)
          : null,
    })
  }
  return entries
}

/** Hours the throughput read goes back at most: the per-minute rows are kept 14 days. */
const THROUGHPUT_MAX_HOURS = 336

/** The throughput figures of the retro's window (capped at 14 days): the host's classes, pressure and swap, the lead split, the scorecard, the improvements. */
async function throughputOf(
  sql: SQL,
  options: {
    now: Date
    days: number
    epoch: Date | null
    queue: QueueReasons | null
    ciCapJobs: number | undefined
    /** the open projects when the read is redacted: the names of work repos and tenants go */
    open: readonly OpenProject[] | null
  },
): Promise<RetroThroughput> {
  const hours = Math.min(THROUGHPUT_MAX_HOURS, options.days * 24)
  const read = await readThroughput(sql, {
    now: options.now,
    hours,
    epoch: options.epoch,
    queue: options.queue,
    ...(options.ciCapJobs === undefined ? {} : { ciCapJobs: options.ciCapJobs }),
  })
  const model = options.open ? redactThroughput(read, options.open) : read
  const { minutes, signals, byCause } = model.host
  const { issues: _issues, ...lead } = model.lead
  return {
    hours,
    epoch: model.epoch,
    answers: model.answers,
    host: { minutes, signals, byCause },
    lead,
    project: model.project,
    runners: model.runners,
    improvements: model.improvements,
  }
}

/** The capacity loop over the window, its per-day figures and the one setting the fixed rules would change first. */
async function capacityOf(
  sql: SQL,
  options: {
    now: Date
    days: number
    constants: CapacityConstants
    build: readonly RetroCapacityFigure[]
    epoch: Date | null
  },
): Promise<RetroCapacity> {
  const loop = await readCapacityLoop(sql, options)
  // the window the loop counted: the epoch may have cut it, and the figure is per counted day
  const window = { from: new Date(loop.window.from), to: new Date(loop.window.to) }
  const apiBlocked: RetroCapacityFigure = {
    key: 'api_blocked_minutes_per_day',
    label: 'Minutes a day leads spent blocked on API errors',
    value: (await apiBlockedMinutes(sql, window)) / Math.max(1, loop.days),
    unit: 'minutes',
  }
  const figures = [...capacityFigures(loop), apiBlocked, ...options.build]
  return {
    figures,
    tune: tuneConstant(figures),
    loop,
  }
}

const ToolOutcomeRow = z.object({
  lane: z.string(),
  outcome: z.string().nullable(),
  kind: z.string().nullable(),
  n: z.coerce.number(),
})

/** The calls of a set of tool outcomes, their errors by kind and their calls and errors per lane. */
function summarizeToolErrors(rows: readonly z.infer<typeof ToolOutcomeRow>[]): RetroToolErrors {
  const kinds = new Map<string, number>()
  const lanes = new Map<string, { calls: number; errors: number }>()
  let calls = 0
  let errors = 0
  for (const row of rows) {
    if (row.outcome === null) continue
    const lane = lanes.get(row.lane) ?? { calls: 0, errors: 0 }
    lanes.set(row.lane, lane)
    lane.calls += row.n
    calls += row.n
    if (row.outcome !== 'error') continue
    const kind = row.kind ?? 'other'
    lane.errors += row.n
    errors += row.n
    kinds.set(kind, (kinds.get(kind) ?? 0) + row.n)
  }
  return {
    calls,
    errors,
    kinds: [...kinds].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count),
    byLane: [...lanes].map(([lane, counts]) => ({ lane, ...counts })).sort((a, b) => b.calls - a.calls),
  }
}

/**
 * The tool calls of the window and how many errored, from the usage side's tool outcomes (usage.tool_outcomes): every lead
 * session, its subagents and the interactive ones, which the transcripts never held. A call with no result is not counted.
 * Null when the view is not in this database, the role may not read it or the read runs past its timeout: unmeasured, never zero.
 */
export async function toolErrorsOf(sql: SQL, w: Window): Promise<RetroToolErrors | null> {
  try {
    return await boundedRead(sql, USAGE_TIMEOUT_MS, async (tx) => {
      // inside the try: `to_regclass` raises "permission denied for schema usage" when the factory's role has no USAGE on it
      const [present] = await tx`SELECT to_regclass('usage.tool_outcomes') IS NOT NULL AS present`
      if (!z.object({ present: z.boolean() }).parse(present).present) return null
      const rows = await tx`
        SELECT coalesce(lane, 'unknown') AS lane, outcome,
          CASE WHEN outcome = 'error' THEN coalesce(error_kind, 'other') END AS kind,
          count(*) AS n
        FROM usage.tool_outcomes
        WHERE ts >= ${w.from} AND ts < ${w.to}
        GROUP BY 1, 2, 3`
      return summarizeToolErrors(z.array(ToolOutcomeRow).parse(rows))
    })
  } catch (error) {
    reportCauseOnce('retro.tool_errors', error, { 'limit.ms': USAGE_TIMEOUT_MS })
    return null
  }
}

/**
 * What the weekly retro reads from the database over the last `days` days: the KPI table (with its history, so the window
 * before is in it), the friction counts, the lead sessions with their transcript paths (the CLI reads those), samples of
 * the Issues worth reading, the owner's caps that bound, the ledger of the earlier retro signals and the owner's taste (his verdict notes and annotations). `redact` (the read token) drops transcript paths
 * and the words of the samples: a work repository's words and name never leave it.
 */
export async function readRetro(
  sql: SQL,
  options: {
    now: Date
    days: number
    redact?: boolean
    capacityConstants?: CapacityConstants
    ciTimes?: CiTimes
    /** the statement timeout of the build's check reads, 10 s when absent */
    checkReadTimeoutMs?: number
    /** the counting epoch: the throughput, capacity and friction parts count nothing before it */
    epoch?: Date | null
    /** why each queued Issue stays queued now */
    queue?: QueueReasons | null
    /** the hosted CI jobs at once the account allows; absent, the default */
    ciCapJobs?: number
    /** the transcript archive: a session whose own transcript is gone reads from it */
    archiveDir?: string
  },
): Promise<RetroModel> {
  const { now, days } = options
  const w = windowOf(now, days)
  const kpis = await readKpis(sql, { now, days, epoch: options.epoch ?? null })
  const friction: FrictionModel = await readFriction(sql, { now, days, epoch: options.epoch ?? null })
  const sessions = await sessionsOf(sql, w, options.archiveDir)
  const build = await readRetroBuild(sql, {
    now,
    days,
    ...(options.ciTimes ? { ciTimes: options.ciTimes } : {}),
    ...(options.checkReadTimeoutMs ? { checkReadTimeoutMs: options.checkReadTimeoutMs } : {}),
  })
  const capacity = options.capacityConstants
    ? await capacityOf(sql, {
        now,
        days,
        constants: options.capacityConstants,
        build: build.figures,
        epoch: options.epoch ?? null,
      })
    : null
  const open = options.redact ? await loadOpenProjects(sql) : null
  const model: RetroModel = {
    at: now.toISOString(),
    days,
    window: { from: w.from.toISOString(), to: w.to.toISOString() },
    kpis,
    friction,
    sessions,
    checkouts: (await loadOpenProjects(sql)).toSorted((a, b) => a.name.localeCompare(b.name)),
    samples: {
      regressed: await regressed(sql, w),
      stalled: await stalled(sql, w),
      slowest: await slowest(sql, w),
      refused: await refused(sql, w),
      dropped: await dropped(sql, w),
    },
    ledger: await ledgerOf(sql, kpis, capacity?.figures ?? build.figures, friction),
    taste: await readTaste(sql, w),
    capacity,
    build,
    toolErrors: await toolErrorsOf(sql, w),
    throughput: await throughputOf(sql, {
      now,
      days,
      epoch: options.epoch ?? null,
      queue: options.queue ?? null,
      ciCapJobs: options.ciCapJobs,
      open,
    }),
    settings: await readRetroSettings(sql, w, options.epoch ?? null),
    ...(await readWaste(sql, options.epoch && options.epoch > w.from ? { from: options.epoch, to: w.to } : w)),
    workers: await readWorkers(sql, { now, epoch: options.epoch ?? null, ...(options.redact ? { redact: true } : {}) }),
    workersMinAnswers: THRESHOLDS.judges.minAnswers,
    workersDays: THRESHOLDS.judges.windowDays,
  }
  if (!open) return model
  const named = (repo: string): boolean => !isWorkRepo(repo, open)
  const repoOf = <T extends { repo: string }>(row: T): T => (named(row.repo) ? row : { ...row, repo: REDACTED_REPO })
  const bare = (list: RetroSample[]): RetroSample[] => list.map((s) => ({ ...s, why: '' }))
  return {
    ...model,
    kpis: redactKpis(model.kpis, open),
    capacity: model.capacity && { ...model.capacity, loop: redactCapacityLoop(model.capacity.loop, open) },
    settings: model.settings.filter((row) => named(row.project)),
    drain: { ...model.drain, repos: model.drain.repos.filter(named) },
    build: {
      ...model.build,
      repos: model.build.repos.filter((row) => named(row.repo)),
      unreadable: model.build.unreadable.filter((row) => named(row.repo)),
    },
    sessions: sessions.map((s) => ({ ...s, transcriptPath: null })),
    checkouts: [],
    samples: {
      regressed: bare(model.samples.regressed),
      stalled: bare(model.samples.stalled),
      slowest: bare(model.samples.slowest),
      refused: bare(model.samples.refused),
      dropped: bare(model.samples.dropped),
    },
    ledger: model.ledger.map((e) => ({ ...e, title: '' })),
    taste: {
      verdicts: model.taste.verdicts.map((v) => ({ ...repoOf(v), title: '', note: null })),
      decisions: model.taste.decisions.map((d) => ({ ...repoOf(d), question: '', recommendation: '', answer: '' })),
      annotations: model.taste.annotations.map((a) => ({
        ...repoOf(a),
        title: '',
        quote: '',
        comment: '',
        dispositionNote: null,
      })),
    },
  }
}
