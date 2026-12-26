import type { SQL } from 'bun'
import * as z from 'zod'
import { type KpiPart, PROOF_PART_PREFIX } from '@software-factory/contract'
import { MIN_SAMPLES, percentile, shareOf } from './stats.ts'
import { ciUnreadCode, isCiUnread } from './ci-unread.ts'
import type { Window } from './kpis.ts'

/**
 * The figures the event log, the checkpoint tables and the delivery log answer by themselves, read as parts of a KPI or beside
 * one: how much capacity sat idle behind a non-empty queue, how an Issue's time divides by state, what was spent on Issues that
 * were dropped, what the screen did with the Errands, how long a first watch took and why one regressed. Each is read-only SQL
 * over one window, so each can be checked by SQL over the same window (`apps/server/test/read-models/kpis-flow.test.ts`).
 */

/** An open-ended edge or interval: later than any window. */
const NEVER = new Date('9999-01-01T00:00:00Z')

/** A first watch whose failing check says what the regression was; the first that matches names the cause. */
export const REGRESSION_CAUSES = [
  ['ci', 'The default branch’s CI failed or did not finish'],
  ['verify', 'The project’s verify went red'],
  ['not_deployed', 'The deployed version does not hold the landed commit'],
  ['no_version_probe', 'The project has no version probe'],
  ['checkout', 'The checkout could not be read'],
  ['other', 'A probe or another check failed'],
] as const

/** Why a passed first watch saw no CI, by the code its `ci` check stored (`UnreadCode`). */
const UNREAD_CODES = [
  ['read_error', 'the read failed'],
  ['no_run', 'no run found for the commit'],
  ['no_token', 'no token'],
] as const

/** An account has room while its five-hour window is below this share and the week is not nearly used. */
const ROOM_FIVE_HOUR_BELOW = 50
const ROOM_WEEKLY_BELOW = 90

const part = (key: string, label: string, value: number, unit: KpiPart['unit']): KpiPart => ({
  key,
  label,
  value,
  unit,
})

/**
 * Hours of the window when an Issue no `after` edge held sat queued while an account had room, and the hours an Issue like
 * that was queued at all; in all, and per repo (an hour counts once for each repo with such an Issue in it). Read at the top of each hour: the Issue's state then, the best account's readings in that hour. An hour with no capacity reading at all (the readings are kept a week, or the server was down) is not counted either way, so a window older than the readings is unmeasured, not zero.
 */
async function idleHours(
  sql: SQL,
  w: Window,
): Promise<{ hours: number; idle: number; byRepo: Array<{ repo: string; idle: number }> }> {
  const rows: unknown[] = await sql`
    WITH hrs AS (
      SELECT h FROM generate_series(date_trunc('hour', ${w.from}::timestamptz) + interval '1 hour',
        date_trunc('hour', ${w.to}::timestamptz) - interval '1 hour', interval '1 hour') AS h),
    ev AS (
      SELECT issue_id, to_state, at, lead(at) OVER (PARTITION BY issue_id ORDER BY version) AS nxt
      FROM factory.issue_events WHERE result = 'applied'),
    -- an Issue filed with a date (notBefore) is not queued for the allowance before it
    nb AS (
      SELECT issue_id, (payload->>'notBefore')::timestamptz AS at FROM factory.issue_events
      WHERE kind = 'filed' AND version = 1 AND payload->>'notBefore' IS NOT NULL),
    q AS (
      SELECT ev.issue_id, greatest(ev.at, coalesce(nb.at, ev.at)) AS s, coalesce(ev.nxt, ${NEVER}) AS e
      FROM ev LEFT JOIN nb ON nb.issue_id = ev.issue_id WHERE ev.to_state = 'queued'),
    b AS (
      SELECT issue_id, min(created_at) AS b0, max(coalesce(satisfied_at, ${NEVER})) AS b1
      FROM factory.planning_edges WHERE kind IN ('after', 'needs') GROUP BY issue_id),
    seen AS (
      SELECT DISTINCT date_trunc('hour', read_at) AS h FROM factory.capacity_readings
      WHERE read_at >= ${w.from} AND read_at < ${w.to}),
    free AS (
      SELECT DISTINCT hrs.h, i.repo FROM hrs
      JOIN seen ON seen.h = hrs.h
      JOIN q ON q.s <= hrs.h AND hrs.h < q.e
      JOIN factory.issues i ON i.id = q.issue_id
      LEFT JOIN b ON b.issue_id = q.issue_id
      WHERE b.issue_id IS NULL OR NOT (b.b0 <= hrs.h AND hrs.h < b.b1)),
    room AS (
      SELECT DISTINCT date_trunc('hour', read_at) AS h FROM factory.capacity_readings
      WHERE enabled AND auth_ok AND exhausted_until IS NULL
        AND five_hour_used < ${ROOM_FIVE_HOUR_BELOW} AND coalesce(weekly_used, 0) < ${ROOM_WEEKLY_BELOW}
        AND read_at >= ${w.from} AND read_at < ${w.to})
    -- the empty grouping set is the window's own total: an hour counts once there, whatever the number of repos in it
    SELECT free.repo, count(DISTINCT free.h) AS hours, count(DISTINCT room.h) AS idle
    FROM free LEFT JOIN room ON room.h = free.h
    GROUP BY GROUPING SETS ((free.repo), ())`
  const Row = z.object({ repo: z.string().nullable(), hours: z.coerce.number(), idle: z.coerce.number() })
  const parsed = rows.map((row) => Row.parse(row))
  const total = parsed.find((row) => row.repo === null)
  return {
    hours: total?.hours ?? 0,
    idle: total?.idle ?? 0,
    byRepo: parsed.flatMap((row) => (row.repo === null || row.idle === 0 ? [] : [{ repo: row.repo, idle: row.idle }])),
  }
}

const StateReasonRow = z.object({ state: z.string(), reason: z.string(), ms: z.coerce.number(), n: z.coerce.number() })

/** What Issues spent in each state or wait reason, for the intervals that ended in the window. */
async function stateTime(sql: SQL, w: Window): Promise<{ ms: Map<string, number>; n: number }> {
  const rows: unknown[] = await sql`
    WITH ev AS (
      SELECT to_state, wait->>'reason' AS reason, at, lead(at) OVER (PARTITION BY issue_id ORDER BY version) AS nxt
      FROM factory.issue_events WHERE result = 'applied')
    SELECT to_state AS state, coalesce(reason, '') AS reason, sum(extract(epoch FROM nxt - at)) * 1000 AS ms, count(*) AS n
    FROM ev WHERE to_state IN ('working', 'waiting', 'watching') AND nxt >= ${w.from} AND nxt < ${w.to}
    GROUP BY to_state, reason`
  const ms = new Map<string, number>()
  let n = 0
  for (const raw of rows) {
    const row = StateReasonRow.parse(raw)
    ms.set(row.state === 'waiting' ? `waiting:${row.reason}` : row.state, row.ms)
    n += row.n
  }
  return { ms, n }
}

/** Issues that closed in the window after a lead had started on them: how many ended dropped or cancelled. */
async function closedWithLead(sql: SQL, w: Window) {
  const [row] = await sql`
    WITH closed AS (
      SELECT DISTINCT ON (issue_id) issue_id, outcome FROM factory.issue_events
      WHERE result = 'applied' AND to_state = 'closed' AND at >= ${w.from} AND at < ${w.to}
      ORDER BY issue_id, version)
    SELECT count(*) AS n,
      count(*) FILTER (WHERE outcome = 'dropped') AS dropped,
      count(*) FILTER (WHERE outcome = 'cancelled') AS cancelled
    FROM closed WHERE EXISTS (
      SELECT 1 FROM factory.issue_events a
      WHERE a.issue_id = closed.issue_id AND a.kind = 'admitted' AND a.result = 'applied')`
  return z.object({ n: z.coerce.number(), dropped: z.coerce.number(), cancelled: z.coerce.number() }).parse(row)
}

/** Errands raised in the window, by what the screen did before the owner saw them. */
async function errandCounts(sql: SQL, w: Window) {
  const [row] = await sql`
    SELECT count(*) AS n,
      count(*) FILTER (WHERE turned_away_at IS NOT NULL AND screen_by = 'rule') AS rule,
      count(*) FILTER (WHERE turned_away_at IS NOT NULL AND screen_by = 'judge') AS judge
    FROM factory.errands WHERE issue_id IS NOT NULL AND raised_at >= ${w.from} AND raised_at < ${w.to}`
  return z.object({ n: z.coerce.number(), rule: z.coerce.number(), judge: z.coerce.number() }).parse(row)
}

const LastRun = z.array(
  z.object({
    name: z.string(),
    ok: z.boolean(),
    detail: z.string().optional(),
    inherited: z.boolean().optional(),
    unread: z.boolean().optional(),
    unreadCode: z.string().optional(),
  }),
)

const FirstWatchRow = z.object({
  answer: z.enum(['passed', 'regressed']),
  ms: z.coerce.number(),
  checks: z.string().nullable(),
})

/**
 * First watches that ended in the window: how long each took, what failed in its last run (`name|detail`), and whether
 * that run saw no CI.
 */
export async function firstWatches(sql: SQL, w: Window & { issues?: readonly string[] }) {
  if (w.issues?.length === 0) return []
  const rows: unknown[] = await sql`
    SELECT w.answer, extract(epoch FROM w.answered_at - w.started_at) * 1000 AS ms,
      (SELECT k.checks::text FROM factory.quality_checks k WHERE k.watch_key = w.key ORDER BY k.n DESC LIMIT 1) AS checks
    FROM factory.quality_watches w
    WHERE w.watch = 1 AND w.answer IN ('passed', 'regressed') AND w.answered_at >= ${w.from} AND w.answered_at < ${w.to}
      AND ${w.issues === undefined ? sql`true` : sql`w.issue_id IN ${sql([...w.issues])}`}`
  return rows.map((raw) => {
    const row = FirstWatchRow.parse(raw)
    const checks = row.checks === null ? [] : LastRun.parse(JSON.parse(row.checks))
    return {
      answer: row.answer,
      ms: row.ms,
      failed: checks
        .filter((check) => !check.ok && !check.inherited)
        .map((check) => `${check.name}|${check.detail ?? ''}`),
      ciUnread: checks.some(isCiUnread),
      ciUnreadCode: checks.map(ciUnreadCode).find((code) => code !== null) ?? null,
      // what the last run saw. A passed run's red `make` check is inherited: it ran when it has an exit, not when it timed
      // out or could not be started
      verifyRan: checks.some(
        (check) => check.name.startsWith('make ') && (check.ok || check.detail?.startsWith('exit ') === true),
      ),
      versionHeld: checks.some((check) => check.name === 'deployed version' && check.ok),
      ciGreen: checks.some((check) => check.name === 'ci' && check.ok && !isCiUnread(check)),
    }
  })
}

export type FirstWatch = Awaited<ReturnType<typeof firstWatches>>[number]

/** The numerator of `first_verification_passes`: it passed and its last run read CI. */
export const passedWithCiRead = (watch: FirstWatch): boolean => watch.answer === 'passed' && !watch.ciUnread

/** What a passed first watch can have proved, strongest first; each counts once, under the first that holds. */
const PASS_PROOFS: ReadonlyArray<readonly [string, string, (watch: FirstWatch) => boolean]> = [
  ['verify', 'the project’s verify ran', (watch) => watch.verifyRan],
  ['version', 'the deployed version holds the landed commit', (watch) => watch.versionHeld],
  ['ci_green', 'CI was read green', (watch) => watch.ciGreen],
  ['ci_unread', 'CI was not read', (watch) => watch.ciUnread],
  ['none', 'no verify, deployed version or green CI', () => true],
]

/** All five proofs, as shares of the first watches that passed (CI read or not); none when no watch passed. */
function proofParts(watches: readonly FirstWatch[]): KpiPart[] {
  const passed = watches.filter((watch) => watch.answer === 'passed')
  if (passed.length === 0) return []
  const proven = passed.map((watch) => PASS_PROOFS.find(([, , holds]) => holds(watch))?.[0])
  return PASS_PROOFS.map(([key, label]) => {
    const count = proven.filter((one) => one === key).length
    return {
      ...part(`${PROOF_PART_PREFIX}${key}`, `Pass proof: ${label}`, count / passed.length, 'share'),
      count,
      n: passed.length,
    }
  })
}

/** A pass with a full proof: the verify ran or the deployed version held, and no CI check went unread. */
const fullyProven = (watch: FirstWatch): boolean =>
  watch.answer === 'passed' && (watch.verifyRan || watch.versionHeld) && !watch.ciUnread

/** Later watches (an Issue's second on) that regressed in the window, and those of them whose Issue's first watch passed. */
async function laterRegressions(sql: SQL, w: Window): Promise<KpiPart[]> {
  const [row] = await sql`
    SELECT count(*) AS n, count(*) FILTER (WHERE EXISTS (
      SELECT 1 FROM factory.quality_watches f
      WHERE f.issue_id = w.issue_id AND f.watch = 1 AND f.answer = 'passed')) AS after_pass
    FROM factory.quality_watches w
    WHERE w.watch > 1 AND w.answer = 'regressed' AND w.answered_at >= ${w.from} AND w.answered_at < ${w.to}`
  const found = z.object({ n: z.coerce.number(), after_pass: z.coerce.number() }).parse(row)
  return [
    part('later_regressions', 'Later watches that regressed', found.n, 'count'),
    part('regressed_after_first_pass', 'Of those, after a first watch that passed', found.after_pass, 'count'),
  ]
}

/** The cause class of a regression from the names and details of the checks that failed in its last run. */
export function regressionCause(failed: readonly string[]): (typeof REGRESSION_CAUSES)[number][0] {
  const has = (test: (name: string, detail: string) => boolean) =>
    failed.some((entry) => {
      const cut = entry.indexOf('|')
      return test(entry.slice(0, cut), entry.slice(cut + 1))
    })
  if (has((name) => name === 'ci')) return 'ci'
  if (has((name) => name === 'make verify' || name.startsWith('make '))) return 'verify'
  if (has((name, detail) => name === 'deployed version' && detail.startsWith('no `make version` target')))
    return 'no_version_probe'
  if (has((name) => name === 'deployed version')) return 'not_deployed'
  if (has((name) => name === 'checkout')) return 'checkout'
  return 'other'
}

/**
 * The parts of `first_verification_passes`: why first watches that ended did not count as passed, as shares of all of
 * them, then what the passed ones proved (`proofParts`). Of the misses, those that regressed by cause (one that failed several checks counts under the first in
 * `REGRESSION_CAUSES`), and those that passed with CI unread, by the code of why (`passed_ci_unread:<code>`). Every part carries its `count` of `n`, so the friction loop
 * ranks the misses by it. Which of them was the change's fault is for a reader of the sample.
 */
export function verificationParts(watches: readonly FirstWatch[]): KpiPart[] {
  const counts = new Map<string, number>()
  for (const watch of watches) {
    if (passedWithCiRead(watch)) continue
    const cause =
      watch.answer === 'regressed'
        ? regressionCause(watch.failed)
        : `passed_ci_unread:${watch.ciUnreadCode ?? 'read_error'}`
    counts.set(cause, (counts.get(cause) ?? 0) + 1)
  }
  const labels: ReadonlyArray<readonly [string, string]> = [
    ...REGRESSION_CAUSES.map(([key, label]) => [key, `Regressed: ${label}`] as const),
    ...UNREAD_CODES.map(([code, label]) => [`passed_ci_unread:${code}`, `Passed, CI unread: ${label}`] as const),
  ]
  const misses = labels.flatMap(([key, label]) => {
    const count = counts.get(key)
    return count ? [{ ...part(key, label, count / watches.length, 'share'), count, n: watches.length }] : []
  })
  return [...misses, ...proofParts(watches)]
}

/** The flow figures of one window, as parts and beside-figures of the KPIs they explain. */
export interface FlowFigures {
  /** cycle_p50's parts: the ms Issues spent in each state and wait reason, largest first */
  cycleParts: KpiPart[]
  /** beside cycle_p50: the working share and the dropped-after-lead share */
  cycleBeside: KpiPart[]
  /** beside queue_wait_p90: the share of queued hours in which an account had room, and those hours per repo */
  queueBeside: KpiPart[]
  /** beside errands_reached: the share of raised Errands the screen turned away */
  errandsBeside: KpiPart[]
  /** beside first_verification_passes: the first watches' median dwell, the full proofs and later regressions */
  passBeside: KpiPart[]
}

/** A share as a part, or nothing under `MIN_SAMPLES`: a part with no reading is not shown. */
const sharePart = (key: string, label: string, count: number, n: number): KpiPart[] => {
  const value = shareOf(count, n)
  return value === null ? [] : [part(key, label, value, 'share')]
}

/** The flow figures of one window. The keys of the beside-figures are the KPI keys they had, so a retro finding naming one still reads it. */
export async function flowFigures(sql: SQL, w: Window): Promise<FlowFigures> {
  const idle = await idleHours(sql, w)
  const time = await stateTime(sql, w)
  const states = time.ms
  const closed = await closedWithLead(sql, w)
  const errands = await errandCounts(sql, w)
  const watches = await firstWatches(sql, w)

  const later = await laterRegressions(sql, w)
  const passed = watches.filter((x) => x.answer === 'passed')

  const working = states.get('working') ?? 0
  const waiting = [...states].filter(([key]) => key.startsWith('waiting:')).reduce((sum, [, ms]) => sum + ms, 0)
  const dwell = percentile(
    watches.map((x) => x.ms),
    0.5,
  )

  return {
    cycleParts: [...states]
      .toSorted((a, b) => b[1] - a[1])
      .map(([key, ms]) =>
        part(key, key.startsWith('waiting:') ? `Waiting: ${key.slice('waiting:'.length)}` : key, ms, 'ms'),
      ),
    cycleBeside: [
      ...(time.n < MIN_SAMPLES || working + waiting === 0
        ? []
        : [part('working_share', 'Working, of working and waiting', working / (working + waiting), 'share')]),
      ...sharePart(
        'dropped_after_lead',
        'Closed dropped or cancelled after a lead started',
        closed.dropped + closed.cancelled,
        closed.n,
      ),
    ],
    queueBeside: [
      ...sharePart('idle_capacity', 'Queued hours with an account that had room', idle.idle, idle.hours),
      ...idle.byRepo
        .toSorted((a, b) => b.idle - a.idle || a.repo.localeCompare(b.repo))
        .map((row) =>
          part(`room_wait:${row.repo}`, `Waited for room, not started: ${row.repo}`, row.idle * 3_600_000, 'ms'),
        ),
    ],
    errandsBeside: sharePart(
      'errands_turned_away',
      'Raised Errands the screen turned away',
      errands.rule + errands.judge,
      errands.n,
    ),
    passBeside: [
      ...(dwell === null || watches.length < MIN_SAMPLES
        ? []
        : [part('first_watch_dwell_p50', 'First watch dwell, median', dwell, 'ms')]),
      ...sharePart(
        'full_proof',
        'Passes with a full proof: verify or version, and CI read where checked',
        passed.filter(fullyProven).length,
        passed.length,
      ),
      ...later,
    ],
  }
}
