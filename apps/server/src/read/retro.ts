import type { SQL } from 'bun'
import * as z from 'zod'
import {
  type FrictionModel,
  type KpiModel,
  RETRO_MARKER,
  type RetroCapacity,
  type RetroCapacityFigure,
  type RetroLedgerEntry,
  type RetroModel,
  type RetroSample,
  type RetroSession,
  type RetroThroughput,
} from '@software-factory/contract'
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
import { REGRESSION_CAUSES, regressionCause } from './kpis-flow.ts'
import { windowOf } from './stats.ts'
import { plain } from './words.ts'

/** Issues listed per sample. */
const SAMPLE_SIZE = 10

/** A number within this share of `before` has not moved. */
const FLAT_WITHIN = 0.05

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
      SELECT DISTINCT ON (issue_id) issue_id, wait->>'reason' AS why, NULL::float8 AS ms FROM factory.issue_events
      WHERE result = 'applied' AND to_state = 'waiting' AND wait->>'reason' IN ('wall', 'unreported', 'blocked', 'lead_gone', 'regressed')
        AND at >= ${w.from} AND at < ${w.to}
      ORDER BY issue_id, at DESC LIMIT ${SAMPLE_SIZE}`,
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
  if (Math.abs(change) <= FLAT_WITHIN) return 'flat'
  return change > 0 === (direction === 'up') ? 'better' : 'worse'
}

/**
 * Marker keys that name a friction count, not a KPI or capacity figure, and the count each one reads: a retro signal
 * writes `kpi=unreviewed_ship` for the ships with no review and `kpi=regression_cause` for the regressed Watches. The
 * figure is the count per closed Issue (`perIssue`), so a 7-day and a 30-day window compare; a `before=` of that kind is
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
 * The figure a marker's `kpi=` key reads now: a KPI, a part of one or a figure beside one (a figure that was a KPI of its own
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
  const counted = FRICTION_MARKER_KEYS[key]
  return counted === undefined ? null : (sources.friction?.counts.find((c) => c.key === counted)?.perIssue ?? null)
}

/** The retro signals the factory has seen (`RETRO_MARKER` in their text), against the KPIs as they are now. */
async function ledgerOf(
  sql: SQL,
  kpis: KpiModel,
  capacity: readonly RetroCapacityFigure[] = [],
  friction: FrictionModel | null = null,
): Promise<RetroLedgerEntry[]> {
  const rows: unknown[] = await sql`
    SELECT s.id, s.title, s.text, s.received_at, s.issue_id, i.state, i.outcome,
      (SELECT max(e.at) FROM factory.issue_events e
        WHERE e.issue_id = s.issue_id AND e.kind = 'shipped' AND e.result = 'applied') AS shipped_at,
      f.measured AS loop_after
    FROM factory.intake_signals s LEFT JOIN factory.issues i ON i.id = s.issue_id
      LEFT JOIN factory.loop_findings f ON f.signal_id = s.id AND f.loop = 'throughput'
    WHERE s.text ~ 'Retro: [0-9]{4}-[0-9]{2}-[0-9]{2} kpi=[a-z0-9_]+ before=' ORDER BY s.received_at`
  const windowFrom = new Date(kpis.window.from).getTime()
  const entries: RetroLedgerEntry[] = []
  for (const raw of rows) {
    const row = z
      .object({
        id: z.string(),
        title: z.string(),
        text: z.string(),
        received_at: z.coerce.date(),
        issue_id: z.string().nullable(),
        state: z.string().nullable(),
        outcome: z.string().nullable(),
        shipped_at: z.coerce.date().nullable(),
        loop_after: z.coerce.number().nullable(),
      })
      .parse(raw)
    const marker = RETRO_MARKER.exec(row.text)
    if (!marker) continue
    const [, , key, rawBefore, direction] = marker
    const before = rawBefore === 'none' ? null : Number(rawBefore)
    // A throughput finding carries its own after, read over the 3 days past its ship: that is a clean window, the KPI table has no such figure.
    const now = row.loop_after ?? figureOf(key ?? '', { kpis, capacity, friction })
    const measured =
      row.shipped_at === null
        ? 'not_shipped'
        : before === null || now === null
          ? 'unknown'
          : row.loop_after !== null || row.shipped_at.getTime() <= windowFrom
            ? 'after'
            : 'partial'
    entries.push({
      signal: row.id,
      title: row.title,
      filedAt: row.received_at.toISOString(),
      issue: row.issue_id,
      state: row.state,
      outcome: row.outcome,
      shippedAt: row.shipped_at?.toISOString() ?? null,
      kpi: key ?? '',
      before,
      direction: direction === 'up' ? 'up' : 'down',
      now,
      measured,
      moved:
        (measured === 'after' || measured === 'partial') && before !== null && now !== null
          ? movedOf(before, now, direction === 'up' ? 'up' : 'down')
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
  options: { now: Date; days: number; epoch: Date | null; queue: QueueReasons | null },
): Promise<RetroThroughput> {
  const hours = Math.min(THROUGHPUT_MAX_HOURS, options.days * 24)
  const model = await readThroughput(sql, { now: options.now, hours, epoch: options.epoch, queue: options.queue })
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
  const heaviest = loop.leadCosts[0] ?? null
  const memoryShare =
    loop.idleAllowanceHours.total > 0 ? loop.idleAllowanceHoursMemory.total / loop.idleAllowanceHours.total : 0
  return {
    figures,
    tune: tuneConstant(figures, loop.constants, {
      memoryShare,
      trigger: loop.idleAllowanceHoursMemory.swapUsed > loop.idleAllowanceHoursMemory.swapout ? 'swapUsed' : 'swapout',
      heaviest: heaviest && { repo: heaviest.repo, peakMibP80: heaviest.peakMibP80 },
    }),
    loop,
  }
}

/**
 * What the weekly retro reads from the database over the last `days` days: the KPI table (with its history, so the window
 * before is in it), the friction counts, the lead sessions with their transcript paths (the CLI reads those), samples of
 * the Issues worth reading, the owner's caps that bound while seats idled, the ledger of the earlier retro signals and the owner's taste (his verdict notes and annotations). `redact` (the read token) drops transcript paths
 * and the words of the samples: a work repository's words never leave it.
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
  const model: RetroModel = {
    at: now.toISOString(),
    days,
    window: { from: w.from.toISOString(), to: w.to.toISOString() },
    kpis,
    friction,
    sessions,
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
    throughput: await throughputOf(sql, { now, days, epoch: options.epoch ?? null, queue: options.queue ?? null }),
    settings: await readRetroSettings(sql, w, options.epoch ?? null),
    waste: await readWaste(sql, options.epoch && options.epoch > w.from ? { from: options.epoch, to: w.to } : w),
  }
  if (!options.redact) return model
  const bare = (list: RetroSample[]): RetroSample[] => list.map((s) => ({ ...s, why: '' }))
  return {
    ...model,
    sessions: sessions.map((s) => ({ ...s, transcriptPath: null })),
    samples: {
      regressed: bare(model.samples.regressed),
      stalled: bare(model.samples.stalled),
      slowest: bare(model.samples.slowest),
      refused: bare(model.samples.refused),
      dropped: bare(model.samples.dropped),
    },
    ledger: model.ledger.map((e) => ({ ...e, title: '' })),
    taste: {
      verdicts: model.taste.verdicts.map((v) => ({ ...v, title: '', note: null })),
      decisions: model.taste.decisions.map((d) => ({ ...d, question: '', recommendation: '', answer: '' })),
      annotations: model.taste.annotations.map((a) => ({
        ...a,
        title: '',
        quote: '',
        comment: '',
        dispositionNote: null,
      })),
    },
  }
}
