import type { SQL } from 'bun'
import * as z from 'zod'
import type { LeadSplit, ThroughputModel } from '@software-factory/contract'
import { COUNTED_RUN, newestAttempt } from './ci-attempts.ts'
import { REPO_OF_STEP } from './retro-build.ts'
import { NO_MERGE_LOCK, readMergeLock } from './throughput-merge-lock.ts'
import { NO_HEADS_OR_CHECKS, readHeadsAndChecks, type Window, windowsOf } from './throughput-heads.ts'

/** The Issues of the lead part's list. */
const TOP_ISSUES = 50

const num = z.coerce.number()
const nullNum = z.coerce.number().nullable()

const round = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals

/** The tier of a step: `<project> check-fast` is `fast`, `<project> check` is `full`, any other step its own last word. */
const TIER_OF_STEP = `CASE regexp_replace(name, '^.* ', '')
  WHEN 'check-fast' THEN 'fast' WHEN 'check' THEN 'full' ELSE regexp_replace(name, '^.* ', '') END`

const IssueRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  closed_at: z.coerce.date(),
  wall: num,
  owner: num,
  step: num,
  slot: num,
  lock: num,
  ci: num,
  turn: num,
  idle: num,
})

const ProjectStepRow = z.object({
  repo: z.string(),
  steps: num,
  minutes: num,
  wait_minutes: num,
  wait_p50: nullNum,
  wait_p90: nullNum,
  wait_max: nullNum,
  peak: nullNum,
  failed_steps: num,
  failed_minutes: num,
})
const PeakRow = z.object({
  repo: z.string(),
  name: z.string(),
  mib: num,
  host: z.string().nullable(),
  branch: z.string().nullable(),
  commit: z.string().nullable(),
  at: z.coerce.date(),
})
const TierRow = z.object({ repo: z.string(), tier: z.string(), runs: num, p50: num, p90: num, total: num })
const CiRow = z.object({
  repo: z.string(),
  runs: num,
  minutes: num,
  queue_minutes: num,
  p50: nullNum,
  p90: nullNum,
  failed_runs: num,
  failed_minutes: num,
})
const WaitRow = z.object({ wait_p50: nullNum, wait_p90: nullNum })
const RunnerRow = WaitRow.extend({ repo: z.string(), stood_in: num, read: num, job_minutes: num })
const SpanRow = z.object({ run: z.string(), s: z.coerce.date(), e: z.coerce.date() })
const ClosedRow = z.object({ repo: z.string(), closed: num })

const zeroSplit = (): LeadSplit => ({
  ownerSeconds: 0,
  stepSeconds: 0,
  slotWaitSeconds: 0,
  mergeLockSeconds: 0,
  ciSeconds: 0,
  turnSeconds: 0,
  idleSeconds: 0,
})

const addSplit = (into: LeadSplit, add: LeadSplit): void => {
  into.ownerSeconds += add.ownerSeconds
  into.stepSeconds += add.stepSeconds
  into.slotWaitSeconds += add.slotWaitSeconds
  into.mergeLockSeconds += add.mergeLockSeconds
  into.ciSeconds += add.ciSeconds
  into.turnSeconds += add.turnSeconds
  into.idleSeconds += add.idleSeconds
}

const roundSplit = (split: LeadSplit): LeadSplit => ({
  ownerSeconds: round(split.ownerSeconds, 1),
  stepSeconds: round(split.stepSeconds, 1),
  slotWaitSeconds: round(split.slotWaitSeconds, 1),
  mergeLockSeconds: round(split.mergeLockSeconds, 1),
  ciSeconds: round(split.ciSeconds, 1),
  turnSeconds: round(split.turnSeconds, 1),
  idleSeconds: round(split.idleSeconds, 1),
})

/** The seconds a multirange covers. */
const SECONDS = (column: string) =>
  `(SELECT coalesce(sum(extract(epoch FROM upper(r) - lower(r))), 0) FROM unnest(${column}) AS r)`

/**
 * Splits the wall time of every Issue closed in `[from, to)` into the places it went. Each place is built as a set of
 * time ranges inside the wall (a multirange), and takes only the time the places before it did not, in this order: the
 * owner, a step, a slot wait, the merge lock, CI, a turn; what none of them covers is idle. The places are therefore
 * exclusive and add up to the wall. The wall is the time from the start of the first lead after the Issue's previous
 * close to its close.
 *
 * The planner expects one wall where a day has hundreds, so every set joined onto `walls` is MATERIALIZED: without it
 * the set is built again for each wall, and the read outlasts its statement timeout. The events and hooks are read for the
 * Issues closed in the window only, the hooks by whole sessions: a turn ends at its session's next event.
 */
async function readLeadSplits(tx: SQL, from: Date, to: Date) {
  // a plan kept for any window expects one wall and nests every join: 12 s over 336 hours, where a plan of its own takes under 1 s
  await tx`SELECT set_config('plan_cache_mode', 'force_custom_plan', true)`
  const rows: unknown[] = await tx`
    WITH closed AS MATERIALIZED (
      SELECT DISTINCT issue_id FROM factory.issue_events
      WHERE result = 'applied' AND to_state = 'closed' AND at >= ${from} AND at < ${to}),
    closings AS (
      SELECT issue_id, at AS closed_at, lag(at) OVER (PARTITION BY issue_id ORDER BY version) AS prev_closed
      FROM factory.issue_events WHERE result = 'applied' AND to_state = 'closed' AND issue_id IN (SELECT issue_id FROM closed)),
    walls AS (
      SELECT c.issue_id, i.repo, c.closed_at, tstzrange(min(a.started_at), c.closed_at, '[)') AS wall
      FROM closings c
        JOIN factory.issues i ON i.id = c.issue_id
        JOIN factory.lead_attempts a ON a.issue_id = c.issue_id AND a.started_at IS NOT NULL AND a.started_at < c.closed_at
          AND (c.prev_closed IS NULL OR a.started_at > c.prev_closed)
      WHERE c.closed_at >= ${from} AND c.closed_at < ${to}
      GROUP BY c.issue_id, i.repo, c.closed_at),
    states AS MATERIALIZED (
      SELECT issue_id, at AS s, lead(at) OVER (PARTITION BY issue_id ORDER BY version) AS e, to_state, wait->>'reason' AS reason
      FROM factory.issue_events WHERE result = 'applied' AND issue_id IN (SELECT issue_id FROM closed)),
    owner AS MATERIALIZED (
      SELECT w.issue_id, w.closed_at, range_agg(tstzrange(s.s, greatest(s.s, s.e), '[)') * w.wall) AS mr
      FROM walls w JOIN states s ON s.issue_id = w.issue_id AND s.to_state = 'waiting' AND s.e IS NOT NULL
        AND s.reason IN ('decision', 'review', 'errand', 'external')
      GROUP BY w.issue_id, w.closed_at),
    cwds AS (
      SELECT cwd FROM factory.step_costs WHERE at >= (SELECT min(lower(wall)) FROM walls) AND cwd IS NOT NULL
      UNION
      SELECT cwd FROM factory.merge_windows WHERE released_at >= (SELECT min(lower(wall)) FROM walls) AND cwd IS NOT NULL),
    cwd_issue AS MATERIALIZED (
      -- each directory and its parents, so the match with a worktree is an equality a hash join can take
      SELECT DISTINCT ON (c.cwd) c.cwd, a.issue_id
      FROM cwds c
        CROSS JOIN LATERAL string_to_array(c.cwd, '/') AS p(parts)
        CROSS JOIN LATERAL generate_series(1, cardinality(p.parts)) AS n
        JOIN factory.lead_attempts a ON a.worktree_path = array_to_string(p.parts[1:n], '/')
      ORDER BY c.cwd, a.attempt DESC),
    step_issue AS (
      SELECT s.at, s.duration_ms, s.wait_ms, coalesce(
        ci.issue_id,
        CASE WHEN s.name ~ '^factory-[0-9]+-[0-9]+ ' THEN 'issue_' || substring(s.name FROM '^factory-([0-9]+)-') END) AS issue_id
      FROM factory.step_costs s LEFT JOIN cwd_issue ci ON ci.cwd = s.cwd
      WHERE s.at >= (SELECT min(lower(wall)) FROM walls)),
    stepped AS MATERIALIZED (
      SELECT w.issue_id, w.closed_at,
        range_agg(tstzrange(s.at - s.duration_ms * interval '1 millisecond', s.at, '[)') * w.wall) AS step_mr,
        range_agg(tstzrange(s.at - (s.duration_ms + s.wait_ms) * interval '1 millisecond',
                            s.at - s.duration_ms * interval '1 millisecond', '[)') * w.wall) AS slot_mr
      FROM walls w JOIN step_issue s ON s.issue_id = w.issue_id
      GROUP BY w.issue_id, w.closed_at),
    lock_issue AS (
      SELECT m.requested_at, coalesce(m.acquired_at, m.released_at) AS got, coalesce(ci.issue_id, '') AS issue_id
      FROM factory.merge_windows m LEFT JOIN cwd_issue ci ON ci.cwd = m.cwd
      WHERE m.released_at >= (SELECT min(lower(wall)) FROM walls)),
    locked AS MATERIALIZED (
      SELECT w.issue_id, w.closed_at, range_agg(tstzrange(m.requested_at, m.got, '[)') * w.wall) AS mr
      FROM walls w JOIN lock_issue m ON m.issue_id = w.issue_id
      GROUP BY w.issue_id, w.closed_at),
    ci AS MATERIALIZED (
      SELECT w.issue_id, w.closed_at, range_agg(tstzrange(r.queued_at, r.finished_at, '[)') * w.wall) AS mr
      FROM walls w
        JOIN factory.lead_attempts a ON a.issue_id = w.issue_id
        JOIN factory.ci_runs r ON r.repo = w.repo AND r.head_branch = a.branch AND ${tx.unsafe(newestAttempt('r'))}
      GROUP BY w.issue_id, w.closed_at),
    hook AS MATERIALIZED (
      SELECT issue_id, session, kind, at, lead(at) OVER (PARTITION BY session ORDER BY at, seq) AS e
      FROM factory.lead_hook_events
      WHERE session IN (SELECT session FROM factory.lead_hook_events WHERE issue_id IN (SELECT issue_id FROM closed))
        AND (kind IN ('turn_started', 'turn_ended', 'api_error', 'session_ended', 'pane_gone')
          OR (kind = 'session_started' AND coalesce(payload->>'source', '') <> 'compact'))),
    turned AS MATERIALIZED (
      SELECT w.issue_id, w.closed_at,
        range_agg(tstzrange(h.at, greatest(h.at, coalesce(h.e, upper(w.wall))), '[)') * w.wall) AS mr
      FROM walls w JOIN hook h ON h.issue_id = w.issue_id AND h.kind = 'turn_started'
      GROUP BY w.issue_id, w.closed_at),
    sets AS (
      SELECT w.issue_id, w.repo, w.closed_at, w.wall,
        coalesce(o.mr, '{}'::tstzmultirange) AS o, coalesce(s.step_mr, '{}'::tstzmultirange) AS st,
        coalesce(s.slot_mr, '{}'::tstzmultirange) AS sl, coalesce(l.mr, '{}'::tstzmultirange) AS lk,
        coalesce(c.mr, '{}'::tstzmultirange) AS ci, coalesce(t.mr, '{}'::tstzmultirange) AS tu
      FROM walls w
        LEFT JOIN owner o USING (issue_id, closed_at) LEFT JOIN stepped s USING (issue_id, closed_at)
        LEFT JOIN locked l USING (issue_id, closed_at) LEFT JOIN ci c USING (issue_id, closed_at)
        LEFT JOIN turned t USING (issue_id, closed_at)),
    parts AS (
      SELECT issue_id, repo, closed_at, wall, o,
        st - o AS st, sl - (o + st) AS sl, lk - (o + st + sl) AS lk, ci - (o + st + sl + lk) AS ci,
        tu - (o + st + sl + lk + ci) AS tu,
        tstzmultirange(wall) - (o + st + sl + lk + ci + tu) AS idle
      FROM sets)
    SELECT issue_id, repo, closed_at, ${tx.unsafe(SECONDS('tstzmultirange(wall)'))}::float8 AS wall,
      ${tx.unsafe(SECONDS('o'))}::float8 AS owner, ${tx.unsafe(SECONDS('st'))}::float8 AS step,
      ${tx.unsafe(SECONDS('sl'))}::float8 AS slot, ${tx.unsafe(SECONDS('lk'))}::float8 AS lock,
      ${tx.unsafe(SECONDS('ci'))}::float8 AS ci, ${tx.unsafe(SECONDS('tu'))}::float8 AS turn,
      ${tx.unsafe(SECONDS('idle'))}::float8 AS idle
    FROM parts ORDER BY closed_at, issue_id`
  return rows.map((raw) => IssueRow.parse(raw))
}

/** The Issue's number, for sorting: `issue_12` is 12. */
const numberOf = (issue: string): number => Number(issue.slice('issue_'.length))

type Lead = ThroughputModel['lead']
type Project = ThroughputModel['project']
type Runners = ThroughputModel['runners']

/** GitHub's documented limit of jobs at once on hosted runners, Free plan: the line `runners.minutesAtCap` counts against. */
const FREE_CAP_JOBS = 20
const MINUTE_MS = 60_000

/**
 * The hosted jobs running at once, from when each job started and completed, clipped to the window.
 * The peak, the time-weighted 90th percentile over the time any ran, and the minutes at the cap.
 */
export function overlapOf(
  jobs: readonly { s: Date; e: Date }[],
  window: { from: Date; to: Date },
  cap: number = FREE_CAP_JOBS,
): Pick<Runners, 'peak' | 'p90' | 'minutesAtCap'> {
  const edges: [number, number][] = []
  for (const job of jobs) {
    const s = Math.max(job.s.getTime(), window.from.getTime())
    const e = Math.min(job.e.getTime(), window.to.getTime())
    if (e <= s) continue
    edges.push([s, 1], [e, -1])
  }
  // at one instant an ended job leaves before a starting one arrives
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const held = new Map<number, number>()
  let running = 0
  let peak = 0
  let atCap = 0
  for (const [i, [at, delta]] of edges.entries()) {
    running += delta
    peak = Math.max(peak, running)
    const next = edges[i + 1]?.[0]
    if (running <= 0 || next === undefined || next <= at) continue
    held.set(running, (held.get(running) ?? 0) + (next - at))
    if (running >= cap) atCap += next - at
  }
  const total = [...held.values()].reduce((sum, ms) => sum + ms, 0)
  let seen = 0
  let p90: number | null = null
  for (const [atOnce, ms] of [...held].sort((a, b) => a[0] - b[0])) {
    seen += ms
    if (seen >= 0.9 * total) {
      p90 = atOnce
      break
    }
  }
  return { peak, p90, minutesAtCap: round(atCap / MINUTE_MS, 2) }
}

/**
 * The lead part and the project scorecards over `[from, to)`: every figure is SQL over the stored rows (`issue_events`,
 * `lead_attempts`, `lead_hook_events`, `step_costs`, `merge_windows`, `ci_runs`); only the sums over Issues and the
 * rounding happen here.
 */
export async function readAccount(
  tx: SQL,
  from: Date,
  to: Date,
  options: { hours: number; epoch: Date | null },
): Promise<{ lead: Lead; project: Project; runners: Runners }> {
  const issues = await readLeadSplits(tx, from, to)
  const perIssue = issues.map((row) => ({
    issue: row.issue_id,
    repo: row.repo,
    closedAt: row.closed_at.toISOString(),
    wallSeconds: row.wall,
    split: {
      ownerSeconds: row.owner,
      stepSeconds: row.step,
      slotWaitSeconds: row.slot,
      mergeLockSeconds: row.lock,
      ciSeconds: row.ci,
      turnSeconds: row.turn,
      idleSeconds: row.idle,
    } satisfies LeadSplit,
  }))

  const total = zeroSplit()
  let wall = 0
  const byRepo = new Map<string, { closed: number; wall: number; split: LeadSplit }>()
  for (const issue of perIssue) {
    addSplit(total, issue.split)
    wall += issue.wallSeconds
    const own = byRepo.get(issue.repo) ?? { closed: 0, wall: 0, split: zeroSplit() }
    own.closed++
    own.wall += issue.wallSeconds
    addSplit(own.split, issue.split)
    byRepo.set(issue.repo, own)
  }

  const lead: Lead = {
    closed: perIssue.length,
    wallSeconds: round(wall, 1),
    split: roundSplit(total),
    issues: [...perIssue]
      .sort((a, b) => b.wallSeconds - a.wallSeconds || numberOf(a.issue) - numberOf(b.issue))
      .slice(0, TOP_ISSUES)
      .map((i) => ({ ...i, wallSeconds: round(i.wallSeconds, 1), split: roundSplit(i.split) })),
  }

  // closed Issues, one check and one head's CI, for the asked window and the ones before it
  const readWindow = async (window: Window) => {
    const closedRows: unknown[] = await tx`
      SELECT i.repo, count(DISTINCT e.issue_id) AS closed
      FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
      WHERE e.result = 'applied' AND e.to_state = 'closed' AND e.at >= ${window.from} AND e.at < ${window.to}
      GROUP BY i.repo`
    return {
      window,
      closed: new Map(closedRows.map((raw) => ClosedRow.parse(raw)).map((r) => [r.repo, r.closed])),
      spans: await readHeadsAndChecks(tx, window, { until: to, counted: COUNTED_RUN, floor: options.epoch }),
    }
  }
  const [asked, ...earlier] = windowsOf({ from, to }, options.hours, options.epoch)
  const current = await readWindow(asked)
  const before: Awaited<ReturnType<typeof readWindow>>[] = []
  for (const window of earlier) before.push(await readWindow(window))
  const stepRows: unknown[] = await tx`
    SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, count(*) AS steps, sum(duration_ms)::float8 / 60000 AS minutes,
      sum(wait_ms)::float8 / 60000 AS wait_minutes,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms)::float8 AS wait_p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY wait_ms)::float8 AS wait_p90, max(wait_ms)::float8 AS wait_max,
      max(peak_rss_mib) AS peak,
      count(*) FILTER (WHERE exit_code IS NOT NULL AND exit_code <> 0) AS failed_steps,
      coalesce(sum(duration_ms) FILTER (WHERE exit_code IS NOT NULL AND exit_code <> 0), 0)::float8 / 60000 AS failed_minutes
    FROM factory.step_costs WHERE repo IS NOT NULL AND at >= ${from} AND at < ${to} GROUP BY 1`
  // the step behind each repo's `peakMib`: the newest of equal peaks
  const peakRows: unknown[] = await tx`
    SELECT DISTINCT ON (1) ${tx.unsafe(REPO_OF_STEP)} AS repo, name, peak_rss_mib AS mib, host, branch,
      vcs_ref_head_revision AS commit, at
    FROM factory.step_costs WHERE repo IS NOT NULL AND peak_rss_mib IS NOT NULL AND at >= ${from} AND at < ${to}
    ORDER BY 1, peak_rss_mib DESC, at DESC`
  const tierRows: unknown[] = await tx`
    SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, ${tx.unsafe(TIER_OF_STEP)} AS tier, count(*) AS runs,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms)::float8 AS p90, sum(duration_ms)::float8 AS total
    FROM factory.step_costs WHERE repo IS NOT NULL AND at >= ${from} AND at < ${to} GROUP BY 1, 2`
  const ciRows: unknown[] = await tx`
    WITH counted AS (
      SELECT repo, conclusion, extract(epoch FROM finished_at - started_at) AS secs,
        extract(epoch FROM started_at - queued_at) AS queue_secs, ${tx.unsafe(newestAttempt('ci_runs'))} AS newest
      FROM factory.ci_runs
      WHERE ${tx.unsafe(COUNTED_RUN)} AND finished_at >= ${from} AND finished_at < ${to})
    -- a run counts once, as its newest attempt, for its number and duration; every failed attempt counts as a failure
    SELECT repo, count(*) FILTER (WHERE newest) AS runs,
      coalesce(sum(secs) FILTER (WHERE newest), 0)::float8 / 60 AS minutes,
      coalesce(sum(queue_secs) FILTER (WHERE newest), 0)::float8 / 60 AS queue_minutes,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY secs / 60) FILTER (WHERE newest)::float8 AS p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY secs / 60) FILTER (WHERE newest)::float8 AS p90,
      count(*) FILTER (WHERE conclusion <> 'success') AS failed_runs,
      coalesce(sum(secs) FILTER (WHERE conclusion <> 'success'), 0)::float8 / 60 AS failed_minutes
    FROM counted GROUP BY repo`
  // what the runs' jobs say: the stand-ins, the job minutes, and the longest wait of a hosted run (hosted only: a self-hosted
  // runner has no shared limit to wait for); every figure is over the runs whose jobs were read
  const runnerRows: unknown[] = await tx`
    SELECT repo, count(*) FILTER (WHERE coalesce(stood_in, false)) AS stood_in, count(job_count) AS read,
      coalesce(sum(job_minutes) FILTER (WHERE NOT coalesce(stood_in, false)), 0)::float8 AS job_minutes,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY runner_wait_seconds / 60)
        FILTER (WHERE NOT coalesce(stood_in, false) AND NOT coalesce(self_hosted, false) AND runner_wait_seconds IS NOT NULL)::float8 AS wait_p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY runner_wait_seconds / 60)
        FILTER (WHERE NOT coalesce(stood_in, false) AND NOT coalesce(self_hosted, false) AND runner_wait_seconds IS NOT NULL)::float8 AS wait_p90
    FROM factory.ci_runs
    WHERE conclusion IN ('success', 'failure', 'timed_out') AND finished_at >= ${from} AND finished_at < ${to} GROUP BY repo`
  const accountWait: unknown[] = await tx`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY runner_wait_seconds / 60)::float8 AS wait_p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY runner_wait_seconds / 60)::float8 AS wait_p90
    FROM factory.ci_runs
    WHERE conclusion IN ('success', 'failure', 'timed_out') AND finished_at >= ${from} AND finished_at < ${to}
      AND NOT coalesce(stood_in, false) AND NOT coalesce(self_hosted, false) AND runner_wait_seconds IS NOT NULL`
  // every run that held hosted runners in the window, whatever its conclusion (a cancelled run held them too)
  const spanRows: unknown[] = await tx`
    SELECT r.repo || ' ' || r.run_id AS run, (span ->> 0)::timestamptz AS s, (span ->> 1)::timestamptz AS e
    FROM factory.ci_runs r, jsonb_array_elements(r.job_spans) AS span
    WHERE r.finished_at > ${from} AND NOT coalesce(r.self_hosted, false)
      AND (span ->> 0)::timestamptz < ${to} AND (span ->> 1)::timestamptz > ${from}`
  const locks = await readMergeLock(tx, from, to)

  const { closed } = current
  const steps = new Map(stepRows.map((raw) => ProjectStepRow.parse(raw)).map((r) => [r.repo, r]))
  const peaks = new Map(peakRows.map((raw) => PeakRow.parse(raw)).map((r) => [r.repo, r]))
  const ci = new Map(ciRows.map((raw) => CiRow.parse(raw)).map((r) => [r.repo, r]))
  const runnerOf = new Map(runnerRows.map((raw) => RunnerRow.parse(raw)).map((r) => [r.repo, r]))
  const tiers = new Map<string, z.infer<typeof TierRow>[]>()
  for (const raw of tierRows) {
    const row = TierRow.parse(raw)
    tiers.set(row.repo, [...(tiers.get(row.repo) ?? []), row])
  }

  const repos = [
    ...new Set([
      ...closed.keys(),
      ...steps.keys(),
      ...ci.keys(),
      ...runnerOf.keys(),
      ...locks.keys(),
      ...byRepo.keys(),
    ]),
  ]
  const project: Project = repos
    .map((repo) => {
      const s = steps.get(repo)
      const peak = peaks.get(repo)
      const c = ci.get(repo)
      const jobs = runnerOf.get(repo)
      const own = byRepo.get(repo)
      const closedIssues = closed.get(repo) ?? 0
      const spans = current.spans.get(repo) ?? NO_HEADS_OR_CHECKS
      const localMinutes = s?.minutes ?? 0
      const ciMinutes = c?.minutes ?? 0
      return {
        repo,
        closedIssues,
        slot: {
          steps: s?.steps ?? 0,
          minutes: round(localMinutes, 2),
          minutesPerClosedIssue: closedIssues > 0 && s ? round(localMinutes / closedIssues, 2) : null,
          waitMinutes: round(s?.wait_minutes ?? 0, 2),
          waitP50Ms: s?.wait_p50 ?? null,
          waitP90Ms: s?.wait_p90 ?? null,
          waitMaxMs: s?.wait_max ?? null,
          peakMib: s?.peak ?? null,
          peakStep: peak
            ? {
                name: peak.name,
                host: peak.host ?? 'mini',
                branch: peak.branch,
                commit: peak.commit,
                at: peak.at.toISOString(),
              }
            : null,
          failedSteps: s?.failed_steps ?? 0,
          failedMinutes: round(s?.failed_minutes ?? 0, 2),
        },
        check: {
          tiers: [...(tiers.get(repo) ?? [])]
            .sort((a, b) => b.total - a.total || a.tier.localeCompare(b.tier))
            .map((t) => ({ tier: t.tier, runs: t.runs, p50Ms: t.p50, p90Ms: t.p90 })),
          run: { runs: spans.checkRuns, p50Ms: spans.checkP50Ms, p90Ms: spans.checkP90Ms },
        },
        ci: {
          runs: c?.runs ?? 0,
          minutes: round(ciMinutes, 2),
          queueMinutes: round(c?.queue_minutes ?? 0, 2),
          p50Minutes: c?.p50 ?? null,
          p90Minutes: c?.p90 ?? null,
          heads: spans.heads,
          headP50Minutes: spans.headP50Minutes,
          headP90Minutes: spans.headP90Minutes,
          reruns: spans.reruns,
          failedRuns: c?.failed_runs ?? 0,
          failedMinutes: round(c?.failed_minutes ?? 0, 2),
          stoodIn: jobs?.stood_in ?? 0,
          jobMinutes: round(jobs?.job_minutes ?? 0, 2),
          jobMinutesPerClosedIssue:
            closedIssues > 0 && jobs && jobs.read > 0 ? round(jobs.job_minutes / closedIssues, 2) : null,
          runnerWaitP50Minutes: jobs?.wait_p50 === null || jobs === undefined ? null : round(jobs.wait_p50 ?? 0, 2),
          runnerWaitP90Minutes: jobs?.wait_p90 === null || jobs === undefined ? null : round(jobs.wait_p90 ?? 0, 2),
        },
        localToCi: {
          localMinutes: round(localMinutes, 2),
          ciMinutes: round(ciMinutes, 2),
          localShare: localMinutes + ciMinutes > 0 ? round(localMinutes / (localMinutes + ciMinutes), 4) : null,
        },
        mergeLock: locks.get(repo) ?? NO_MERGE_LOCK,
        leadTime: {
          closed: own?.closed ?? 0,
          wallSeconds: round(own?.wall ?? 0, 1),
          split: roundSplit(own?.split ?? zeroSplit()),
        },
        history: before.map((was) => ({
          from: was.window.from.toISOString(),
          to: was.window.to.toISOString(),
          closedIssues: was.closed.get(repo) ?? 0,
          ...(was.spans.get(repo) ?? NO_HEADS_OR_CHECKS),
        })),
      }
    })
    .sort((a, b) => b.slot.minutes - a.slot.minutes || a.repo.localeCompare(b.repo))

  const hosted = spanRows.map((raw) => SpanRow.parse(raw))
  const account = WaitRow.parse(accountWait[0])
  const runners: Runners = {
    runs: new Set(hosted.map((job) => job.run)).size,
    ...overlapOf(hosted, { from, to }),
    capJobs: FREE_CAP_JOBS,
    waitP50Minutes: account.wait_p50 === null ? null : round(account.wait_p50, 2),
    waitP90Minutes: account.wait_p90 === null ? null : round(account.wait_p90, 2),
  }

  return { lead, project, runners }
}
