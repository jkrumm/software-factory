import type { SQL } from 'bun'
import * as z from 'zod'
import type { ThroughputModel } from '@software-factory/contract'
import { boundedRead } from './bounded.ts'
import { readDeployDays } from './deploy-log.ts'
import { countedFrom, epochNote } from '../kernel/epoch.ts'
import { DEFAULT_CI_CAP_JOBS } from '../kernel/hosted-ci.ts'
import { DEFAULT_TENANT_BUDGET_MIB, DEFAULT_TENANT_PROJECT } from '../kernel/throughput-limits.ts'
import type { QueueReasons } from './flow.ts'
import { REPO_OF_STEP } from './retro-build.ts'
import { readAccount } from './throughput-account.ts'
import { answersOf, readAnswerFacts } from './throughput-answers.ts'
import { readSeries } from './throughput-series.ts'
import { admittedNames } from './work.ts'
import { BASELINE_WINDOW_MS, pressureThreshold } from '../kernel/remote-pressure.ts'
import { activeBench, BENCH_LOOKBACK_MS, hostBenchOf, type LedgerEvent, NO_BENCH } from '../kernel/remote-bench.ts'
import { LEGACY_HOST, MINI, MINI_PLACEMENT_REASONS } from '../kernel/step-hosts.ts'

/** Whether a placement went off the mini: its reason is then the step host's name. */
const isAway = (reason: string): boolean => !MINI_PLACEMENT_REASONS.includes(reason)

/**
 * The bench of a step that ends last among the hosts' benches (a bench holds a step off the host it disagreed on only);
 * the one bench when there is one host. A branch's own hold counts as a bench.
 */
function latestBench(rows: readonly z.infer<typeof HoldRow>[], now: Date): ReturnType<typeof hostBenchOf> {
  const events: LedgerEvent[] = rows.map((e) => ({
    at: e.at,
    host: e.host,
    kind: e.disagreed ? 'disagreed' : 'green',
    ...(e.image_revision === null ? {} : { imageRevision: e.image_revision }),
    ...(e.wrote ? { wrote: e.wrote } : {}),
    ...(e.offline ? { offline: e.offline } : {}),
    ...(e.branch ? { branch: e.branch } : {}),
    ...(e.tests?.length ? { tests: e.tests } : {}),
  }))
  const states = [...new Set(events.map((e) => e.host))].map((host) => hostBenchOf(events, { host, now }))
  return states.sort((a, b) => (b.until?.getTime() ?? 0) - (a.until?.getTime() ?? 0))[0] ?? NO_BENCH
}

/**
 * The projects that declare a step remote or are admitted to the step host, each with both facts and where the placements
 * of its steps went (a placement's name is `<project> <kind>`): an unadmitted project with remote steps shows here.
 */
function remoteProjects(input: {
  declared: readonly z.infer<typeof DeclaredRow>[]
  admitted: readonly string[]
  placements: readonly z.infer<typeof PlacementRow>[]
}): ThroughputModel['tests']['remote']['projects'] {
  const declared = new Map(input.declared.map((row) => [row.name, row.steps]))
  return [...new Set([...declared.keys(), ...input.admitted])].sort().map((project) => {
    const placed = input.placements.filter((p) => p.name.startsWith(`${project} `))
    const count = (offMini: boolean) =>
      placed.filter((p) => isAway(p.reason) === offMini).reduce((sum, p) => sum + p.n, 0)
    return {
      project,
      admitted: input.admitted.includes(project),
      declared: declared.get(project) ?? [],
      placedVps: count(true),
      placedMini: count(false),
    }
  })
}

/** The steps off the mini of the window as the read shows them: their runs and placements, the hold and the pressure line. */
function remoteOf(input: {
  now: Date
  runs: readonly z.infer<typeof RemoteRunRow>[]
  placements: readonly z.infer<typeof PlacementRow>[]
  events: readonly z.infer<typeof HoldRow>[]
  last: readonly z.infer<typeof DisagreementRow>[]
  baseline: z.infer<typeof BaselineRow>
  declared: readonly z.infer<typeof DeclaredRow>[]
  admitted: readonly string[]
}): ThroughputModel['tests']['remote'] {
  const { now, baseline } = input
  const found =
    baseline.n > 0 && baseline.span_ms !== null && baseline.memory_p99 !== null && baseline.io_p99 !== null
      ? {
          samples: baseline.n,
          spanMs: Math.round(baseline.span_ms),
          memoryP99: baseline.memory_p99,
          ioP99: baseline.io_p99,
        }
      : null
  const threshold = pressureThreshold(found)
  const names = [...new Set([...input.runs.map((r) => r.name), ...input.placements.map((p) => p.name)])].sort()
  return {
    projects: remoteProjects(input),
    pressure: {
      memoryPct: threshold.memory,
      ioPct: threshold.io,
      from: threshold.from,
      baseline:
        found === null
          ? null
          : {
              samples: found.samples,
              spanHours: round(found.spanMs / 3_600_000, 1),
              memoryP99: round(found.memoryP99, 2),
              ioP99: round(found.ioP99, 2),
            },
    },
    steps: names.map((step) => {
      const runs = (host: string) => input.runs.find((r) => r.name === step && r.host === host)?.runs ?? 0
      const placed = (reason: string) => input.placements.find((p) => p.name === step && p.reason === reason)?.n ?? 0
      const state = latestBench(
        input.events.filter((e) => e.name === step),
        now,
      )
      const running = activeBench(state, now)
      const last = input.last.find((d) => d.name === step)
      return {
        step,
        miniRuns: runs(MINI),
        vpsRuns: input.runs.filter((r) => r.name === step && r.host !== MINI).reduce((sum, r) => sum + r.runs, 0),
        placed: {
          vps: input.placements.filter((p) => p.name === step && isAway(p.reason)).reduce((sum, p) => sum + p.n, 0),
          free: placed('free'),
          noRoom: placed('no_room'),
          notSooner: placed('not_sooner'),
          benched: placed('held'),
        },
        bench:
          state.until === null || state.lastDisagreementAt === null
            ? null
            : {
                active: running !== null,
                benchMs: state.until.getTime() - state.lastDisagreementAt.getTime(),
                until: state.until.toISOString(),
                disagreements: state.disagreements,
              },
        lastDisagreement: last?.disagreement
          ? { at: last.at.toISOString(), tests: last.disagreement.tests, tail: last.disagreement.tail }
          : null,
      }
    }),
  }
}

const TOP_KEYS = 20
const TOP_PROCESSES = 15
const TOP_FLAKY = 20
const TOP_FINDINGS = 50
export const CLASSES = ['lead', 'step', 'tenant', 'factory', 'system', 'owner', 'other', 'unseen'] as const

const num = z.coerce.number()
const nullNum = z.coerce.number().nullable()

const Signals = z.object({
  normal: num,
  warning: num,
  critical: num,
  unread: num,
  load_p50: nullNum,
  load_max: nullNum,
  idle_p50: nullNum,
  idle_min: nullNum,
  user_p50: nullNum,
  user_max: nullNum,
  sys_p50: nullNum,
  sys_max: nullNum,
  busy_p50: nullNum,
  busy_max: nullNum,
  mem_p50: nullNum,
  mem_max: nullNum,
  swapb_p50: nullNum,
  swapb_max: nullNum,
  compressor_p50: nullNum,
  compressor_max: nullNum,
  swap_p50: nullNum,
  swap_max: nullNum,
  processes_p50: nullNum,
  processes_max: nullNum,
  vm_min: nullNum,
  vm_last: nullNum,
  collector_minutes: num,
  collector_ms: nullNum,
  busy_cores: nullNum,
  starts_p50: nullNum,
  starts_max: nullNum,
})
const ClassRow = z.object({ class: z.string(), fp: num, peak: num, cpu: nullNum, procs: num })
const RepoRow = z.object({ repo: z.string(), fp: num, peak: num, cpu: nullNum, lead: num, step: num })
const TenantRow = z.object({ tenant: z.string(), fp: num, peak: num, cpu: nullNum })
const ProcessRow = z.object({
  name: z.string(),
  class: z.string(),
  repo: z.string().nullable(),
  tenant: z.string().nullable(),
  peak: num,
  cpu: nullNum,
  minutes: num,
  grown: nullNum,
})

const RunRow = z.object({
  repo: z.string(),
  runs: num,
  failed_runs: num,
  run_ms: num,
  failed_ms: num,
  stopped_runs: num,
  stopped_ms: num,
  results: num,
  flaky_tests: num,
})
const HostRow = z.object({
  host: z.string(),
  runs: num,
  failed: num,
  run_ms: num,
  wait_p50: nullNum,
  wait_p90: nullNum,
  duration_p50: nullNum,
  disagreed: num,
})
const RemoteRunRow = z.object({ name: z.string(), host: z.string(), runs: num })
const PlacementRow = z.object({ name: z.string(), reason: z.string(), n: num })
const DeclaredRow = z.object({ name: z.string(), steps: z.array(z.string()) })
const HoldRow = z.object({
  name: z.string(),
  at: z.coerce.date(),
  disagreed: z.boolean(),
  host: z.string(),
  image_revision: nullNum,
  wrote: z.array(z.string()).nullish(),
  offline: z.string().nullish(),
  tests: z.array(z.string()).nullish(),
  branch: z.string().nullish(),
})
const DisagreementRow = z.object({
  name: z.string(),
  at: z.coerce.date(),
  disagreement: z
    .object({
      tests: z.array(z.object({ name: z.string(), durationMs: num, timeoutMs: nullNum })),
      tail: z.string().nullable(),
    })
    .nullable(),
})
const BaselineRow = z.object({ n: num, span_ms: nullNum, memory_p99: nullNum, io_p99: nullNum })
const FlakyRow = z.object({
  repo: z.string(),
  file: z.string().nullable(),
  suite: z.string(),
  name: z.string(),
  flaky_commits: num,
  runs: num,
  failures: num,
  first_flake: z.coerce.date(),
  last_flake: z.coerce.date(),
})

const TimelineRow = z.object({
  at: z.coerce.date(),
  level: z.coerce.number().nullable(),
  swap: nullNum,
  busy: nullNum,
  mem: nullNum,
  swapb: nullNum,
  load: nullNum,
})
const RecentRow = z.object({
  at: z.coerce.date(),
  busy: nullNum,
  mem: nullNum,
  swapb: nullNum,
  load: nullNum,
})
/** How far back the host cards' short trend reads: one point per sampled minute. */
const RECENT_MINUTES = 15
const NowRow = z.object({
  at: z.coerce.date(),
  busy: nullNum,
  load: nullNum,
  ceiling: nullNum,
  ram: nullNum,
  mem: nullNum,
  swapb: nullNum,
  swaptotal: nullNum,
  level: z.coerce.number().nullable(),
})

/*
 * The host queries below read `m` (the window's `host_samples` with the amounts as `mem_b` and `swap_b`, and `busy`, the
 * CPU user plus system, else 100 minus idle). Written out in each: a query is one template, not a composed fragment.
 */

const FindingRow = z.object({
  id: z.string(),
  project: z.string(),
  kpi: z.string(),
  subject: z.string(),
  before: num,
  target: num,
  after: nullNum,
  direction: z.enum(['up', 'down']),
  unit: z.string(),
  cost_minutes: num,
  status: z.string(),
  issue_id: z.string().nullable(),
  filed_at: z.coerce.date(),
  shipped_at: z.coerce.date().nullable(),
  after_at: z.coerce.date().nullable(),
})

/** The timeline's bucket: 5 minutes up to a day, 15 up to three days, else an hour. */
const bucketMinutesOf = (hours: number): number => (hours <= 24 ? 5 : hours <= 72 ? 15 : 60)

const round = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals

/** Why a finding the epoch left unjudged reads `unmeasured`. */
const BEFORE_EPOCH = 'filed before the counting epoch'

/**
 * Where the host's memory and CPU went over the last `hours` hours, over the window `[now - hours, now)` (starting at the
 * epoch when that is later, which the model says: `epoch.cut`, `window.from`): sums and peaks
 * come from SQL over the per-minute class rows, the means divide by the window's snapshot minutes here. A key's
 * per-minute total is the sum of its rows at that minute, so a minute the key is absent counts 0 in its mean. The test
 * restates every figure in plain SQL over seeded rows.
 */
export async function readThroughput(
  sql: SQL,
  options: {
    now: Date
    hours: number
    dataDir?: string
    tenantBudget?: { project: string; budgetMib: number }
    /** the host's cores: named beside the load, which is threads wanting a core; absent, the model leaves them null */
    cores?: number
    /** the counting epoch: nothing before it counts; absent, everything does */
    epoch?: Date | null
    /** why each queued Issue stays queued now; absent, the host answer names no waiting Issue */
    queue?: QueueReasons | null
    /** the projects the owner admitted to a step host; absent, none */
    stepRemoteProjects?: readonly string[]
    /** the step hosts by name, in list order: the pressure line shown is the first's; absent, `vps` */
    stepHosts?: readonly string[]
    /** the hosted CI jobs at once the account allows; absent, the default */
    ciCapJobs?: number
  },
): Promise<ThroughputModel> {
  const { now, hours } = options
  const epoch = options.epoch ?? null
  const asked = new Date(now.getTime() - hours * 3_600_000)
  const from = countedFrom(asked, epoch)
  const to = now

  const body = await boundedRead(sql, 10_000, async (tx) => {
    const [minutesRow] = await tx`
      SELECT count(DISTINCT at) AS n FROM factory.host_class_samples WHERE at >= ${from} AND at < ${to}`
    const minutes = num.parse(minutesRow?.n)
    const mean = (sum: number, decimals = 0) => (minutes === 0 ? 0 : round(sum / minutes, decimals))

    const [signalsRow] = await tx`
      WITH m AS (
        SELECT h.*,
          CASE WHEN h.cpu_user_pct IS NOT NULL AND h.cpu_sys_pct IS NOT NULL THEN h.cpu_user_pct + h.cpu_sys_pct
            ELSE 100 - h.cpu_idle_pct END AS busy,
          h.memory_used_bytes::float8 AS mem_b, h.swap_used_bytes::float8 AS swap_b,
          factory.share_pct(h.swap_used_bytes, h.ram_bytes) AS swap_pct
        FROM factory.host_samples h WHERE h.at >= ${from} AND h.at < ${to})
      SELECT
        count(*) FILTER (WHERE pressure_level = 1) AS normal,
        count(*) FILTER (WHERE pressure_level = 2) AS warning,
        count(*) FILTER (WHERE pressure_level = 4) AS critical,
        count(*) FILTER (WHERE pressure_level IS NULL) AS unread,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY load)::float8 AS load_p50, max(load)::float8 AS load_max,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY cpu_idle_pct)::float8 AS idle_p50, min(cpu_idle_pct)::float8 AS idle_min,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY cpu_user_pct)::float8 AS user_p50, max(cpu_user_pct)::float8 AS user_max,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY cpu_sys_pct)::float8 AS sys_p50, max(cpu_sys_pct)::float8 AS sys_max,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY busy)::float8 AS busy_p50, max(busy)::float8 AS busy_max,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY mem_b)::float8 AS mem_p50, max(mem_b)::float8 AS mem_max,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY swap_b)::float8 AS swapb_p50, max(swap_b)::float8 AS swapb_max,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY compressor_mib)::float8 AS compressor_p50, max(compressor_mib)::float8 AS compressor_max,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY swap_pct)::float8 AS swap_p50, max(swap_pct) AS swap_max,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY processes)::float8 AS processes_p50, max(processes)::float8 AS processes_max,
        min(vm_free_gib)::float8 AS vm_min,
        (array_agg(vm_free_gib ORDER BY at DESC) FILTER (WHERE vm_free_gib IS NOT NULL))[1]::float8 AS vm_last,
        count(collector_cpu_ms) AS collector_minutes, sum(collector_cpu_ms) AS collector_ms,
        sum(cpu_busy_seconds)::float8 / nullif(count(cpu_busy_seconds) * 60, 0) AS busy_cores,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY process_starts_per_s)::float8 AS starts_p50,
        max(process_starts_per_s)::float8 AS starts_max
      FROM m`
    const signals = Signals.parse(signalsRow)

    const classRows: unknown[] = await tx`
      WITH m AS (
        SELECT at, class, sum(footprint_mib) AS fp, sum(cpu_ms) AS cpu, sum(procs) AS procs
        FROM factory.host_class_samples WHERE at >= ${from} AND at < ${to} GROUP BY at, class)
      SELECT class, sum(fp) AS fp, max(fp) AS peak, sum(cpu) AS cpu, sum(procs) AS procs FROM m GROUP BY class`
    const repoRows: unknown[] = await tx`
      WITH m AS (
        SELECT at, repo, sum(footprint_mib) AS fp, sum(cpu_ms) AS cpu,
          sum(footprint_mib) FILTER (WHERE class = 'lead') AS lead, sum(footprint_mib) FILTER (WHERE class = 'step') AS step
        FROM factory.host_class_samples
        WHERE class IN ('lead', 'step') AND repo IS NOT NULL AND at >= ${from} AND at < ${to} GROUP BY at, repo)
      SELECT repo, sum(fp) AS fp, max(fp) AS peak, sum(cpu) AS cpu, coalesce(sum(lead), 0) AS lead, coalesce(sum(step), 0) AS step
      FROM m GROUP BY repo ORDER BY sum(fp) DESC, repo LIMIT ${TOP_KEYS}`
    const tenantRows: unknown[] = await tx`
      WITH m AS (
        SELECT at, tenant, sum(footprint_mib) AS fp, sum(cpu_ms) AS cpu
        FROM factory.host_class_samples
        WHERE class = 'tenant' AND tenant IS NOT NULL AND at >= ${from} AND at < ${to} GROUP BY at, tenant)
      SELECT tenant, sum(fp) AS fp, max(fp) AS peak, sum(cpu) AS cpu
      FROM m GROUP BY tenant ORDER BY sum(fp) DESC, tenant LIMIT ${TOP_KEYS}`
    const processRows: unknown[] = await tx`
      SELECT name, class, repo, tenant, max(footprint_mib) AS peak, sum(cpu_ms) AS cpu, count(*) AS minutes,
        max(grown_mib) AS grown
      FROM factory.host_process_samples WHERE at >= ${from} AND at < ${to}
      GROUP BY name, class, repo, tenant
      ORDER BY max(footprint_mib) DESC, name, class, repo NULLS FIRST, tenant NULLS FIRST LIMIT ${TOP_PROCESSES}`

    // Runs are `step_costs` rows by their end (`at`), each with the number of its results: counting `test_results` itself
    // reads millions of rows and outlasts the statement timeout. A test (file, suite, name) per run is one result: failed
    // when any of its results failed, else retried when one is `flaky` (passed after a failed attempt). A (test, commit) pair is flaky
    // when a clean-tree run of that commit retried it, or its runs have both a pass and a fail; a retried run is no pass.
    // So only a pair with a failed or retried row (`hit`, the partial indexes `test_results_hit` and `test_notable_hit`) can
    // be flaky, and only its rows are read back, by the indexes on the commit under each path the project ran from (`raw`).
    // Its passes at the first try are in the lists of its commit's runs: each wanted case is looked for in those few lists.
    // Opening the lists into rows instead ran past the timeout on a week of runs.
    const runRows: unknown[] = await tx`
      WITH runs AS (
        SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, count(*) AS runs, count(*) FILTER (WHERE exit_code IS NOT NULL AND exit_code <> 0) AS failed_runs,
          sum(duration_ms) AS run_ms,
          coalesce(sum(duration_ms) FILTER (WHERE exit_code IS NOT NULL AND exit_code <> 0), 0) AS failed_ms,
          count(*) FILTER (WHERE stopped) AS stopped_runs,
          coalesce(sum(duration_ms) FILTER (WHERE stopped), 0) AS stopped_ms,
          sum(test_results) AS results
        FROM factory.step_costs WHERE repo IS NOT NULL AND at >= ${from} AND at < ${to} GROUP BY 1),
      hit AS MATERIALIZED (
        SELECT DISTINCT ${tx.unsafe(REPO_OF_STEP)} AS project, test_case_file AS file, test_suite_name AS suite,
          test_case_name AS name, vcs_ref_head_revision AS rev
        FROM factory.test_result_rows
        WHERE (test_case_result_status IN ('fail', 'flaky') OR attempts > 1) AND repo IS NOT NULL
          AND vcs_ref_head_revision IS NOT NULL AND dirty = false AND at >= ${from} AND at < ${to}),
      raw AS (
        SELECT DISTINCT repo AS path, ${tx.unsafe(REPO_OF_STEP)} AS project FROM factory.step_costs
        WHERE repo IS NOT NULL AND at >= ${from} AND at < ${to}),
      wanted AS MATERIALIZED (
        SELECT h.*, c.id FROM hit h JOIN raw USING (project)
        JOIN factory.test_cases c ON c.key = factory.test_case_key(raw.path, h.file, h.suite, h.name)),
      seen AS (
        SELECT h.project AS repo, h.file, h.suite, h.name, h.rev, t.step_cost_id, t.status
        FROM hit h JOIN raw USING (project)
        CROSS JOIN LATERAL (
          SELECT x.step_cost_id, x.test_case_result_status AS status FROM factory.test_result_rows x
          WHERE x.repo = raw.path AND x.test_suite_name = h.suite AND x.test_case_name = h.name
            AND x.vcs_ref_head_revision = h.rev AND x.test_case_file IS NOT DISTINCT FROM h.file AND x.dirty = false
            AND x.test_case_result_status IN ('pass', 'fail', 'flaky') AND x.at >= ${from} AND x.at < ${to}
          OFFSET 0) t
        UNION ALL
        SELECT w.project, w.file, w.suite, w.name, w.rev, p.step_cost_id, 'pass'
        FROM wanted w JOIN factory.test_passes p ON p.vcs_ref_head_revision = w.rev AND w.id = ANY(p.passed)
        WHERE p.dirty = false AND p.at >= ${from} AND p.at < ${to}),
      per_run AS (
        SELECT repo, file, suite, name, rev, step_cost_id, bool_or(status = 'fail') AS failed,
          bool_or(status = 'flaky') AS retried
        FROM seen GROUP BY repo, file, suite, name, rev, step_cost_id),
      per_pair AS (
        SELECT repo, file, suite, name FROM per_run GROUP BY repo, file, suite, name, rev
        HAVING bool_or(retried) OR (bool_or(failed) AND bool_or(NOT failed AND NOT retried))),
      flakes AS (
        SELECT repo, count(DISTINCT (file, suite, name)) AS flaky_tests FROM per_pair GROUP BY repo)
      SELECT runs.repo, runs.runs, runs.failed_runs, runs.run_ms, runs.failed_ms,
        runs.stopped_runs, runs.stopped_ms, runs.results, coalesce(flakes.flaky_tests, 0) AS flaky_tests
      FROM runs LEFT JOIN flakes USING (repo)
      ORDER BY runs.repo`
    const hostRows: unknown[] = await tx`
      SELECT coalesce(host, 'mini') AS host, count(*) AS runs, count(*) FILTER (WHERE exit_code IS NOT NULL AND exit_code <> 0) AS failed,
        coalesce(sum(duration_ms), 0) AS run_ms,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_ms)::float8 AS wait_p50,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY wait_ms)::float8 AS wait_p90,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS duration_p50,
        count(*) FILTER (WHERE disagreed) AS disagreed
      FROM factory.step_costs WHERE at >= ${from} AND at < ${to} GROUP BY 1 ORDER BY 1`
    // steps off the mini (issue 2028): runs, placements, the hold and the baseline the pressure line comes from
    const remoteRunRows: unknown[] = await tx`
      SELECT name, coalesce(host, 'mini') AS host, count(*) AS runs FROM factory.step_costs
      WHERE at >= ${from} AND at < ${to} AND name IN (
        SELECT name FROM factory.step_placements
        WHERE at >= ${from} AND at < ${to} AND reason NOT IN ('stays', 'back')
        UNION SELECT name FROM factory.step_costs WHERE host <> ${MINI} AND at >= ${from} AND at < ${to})
      GROUP BY 1, 2`
    const placementRows: unknown[] = await tx`
      SELECT name, reason, count(*) AS n FROM factory.step_placements
      WHERE at >= ${from} AND at < ${to} AND reason NOT IN ('stays', 'back') GROUP BY 1, 2`
    const holdRows: unknown[] = await tx`
      SELECT name, at, coalesce(disagreed, false) AS disagreed,
        CASE WHEN disagreed THEN coalesce(disagreed_with, ${LEGACY_HOST}) ELSE host END AS host,
        CASE WHEN disagreed THEN (disagreement->>'imageRevision')::int END AS image_revision,
        CASE WHEN disagreed THEN disagreement->'wrote' END AS wrote,
        CASE WHEN disagreed THEN disagreement->>'offline' END AS offline,
        CASE WHEN disagreed THEN jsonb_path_query_array(disagreement, '$.tests[*].name') END AS tests,
        CASE WHEN disagreed THEN branch END AS branch
      FROM factory.step_costs
      WHERE at >= ${new Date(to.getTime() - BENCH_LOOKBACK_MS)} AND at < ${to}
        AND (disagreed OR (host <> ${MINI} AND exit_code = 0))`
    const disagreementRows: unknown[] = await tx`
      SELECT DISTINCT ON (name) name, at, disagreement FROM factory.step_costs
      WHERE disagreed AND at < ${to} ORDER BY name, at DESC`
    const declaredRows: unknown[] = await tx`
      SELECT p.name, array_agg(s.key ORDER BY s.key) AS steps
      FROM factory.planning_projects p, jsonb_each(coalesce(p.project -> 'steps', '{}'::jsonb)) AS s
      WHERE s.value ->> 'remote' = 'true'
      GROUP BY p.name`
    const baselineRows: unknown[] = await tx`
      SELECT count(*) AS n, extract(epoch FROM max(at) - min(at)) * 1000 AS span_ms,
        percentile_cont(0.99) WITHIN GROUP (ORDER BY memory_pressure)::float8 AS memory_p99,
        percentile_cont(0.99) WITHIN GROUP (ORDER BY io_pressure)::float8 AS io_p99
      FROM factory.remote_samples
      WHERE host = ${options.stepHosts?.[0] ?? LEGACY_HOST}
        AND steps_running = 0 AND memory_pressure IS NOT NULL AND io_pressure IS NOT NULL
        AND at >= ${new Date(to.getTime() - BASELINE_WINDOW_MS)} AND at < ${to}`
    // the same candidates as above, here by the path itself: a listed pair has both signs under one path
    const flakyRows: unknown[] = await tx`
      WITH hit AS MATERIALIZED (
        SELECT DISTINCT repo, test_case_file AS file, test_suite_name AS suite, test_case_name AS name,
          vcs_ref_head_revision AS rev
        FROM factory.test_result_rows
        WHERE (test_case_result_status IN ('fail', 'flaky') OR attempts > 1) AND repo IS NOT NULL
          AND vcs_ref_head_revision IS NOT NULL AND dirty = false AND at >= ${from} AND at < ${to}),
      wanted AS MATERIALIZED (
        SELECT h.*, c.id FROM hit h
        JOIN factory.test_cases c ON c.key = factory.test_case_key(h.repo, h.file, h.suite, h.name)),
      seen AS (
        SELECT h.repo, h.file, h.suite, h.name, h.rev, t.step_cost_id, t.at, t.status
        FROM hit h
        CROSS JOIN LATERAL (
          SELECT x.step_cost_id, x.at, x.test_case_result_status AS status FROM factory.test_result_rows x
          WHERE x.repo = h.repo AND x.test_suite_name = h.suite AND x.test_case_name = h.name
            AND x.vcs_ref_head_revision = h.rev AND x.test_case_file IS NOT DISTINCT FROM h.file AND x.dirty = false
            AND x.test_case_result_status IN ('pass', 'fail', 'flaky') AND x.at >= ${from} AND x.at < ${to}
          OFFSET 0) t
        UNION ALL
        SELECT w.repo, w.file, w.suite, w.name, w.rev, p.step_cost_id, p.at, 'pass'
        FROM wanted w JOIN factory.test_passes p ON p.vcs_ref_head_revision = w.rev AND w.id = ANY(p.passed)
        WHERE p.dirty = false AND p.at >= ${from} AND p.at < ${to}),
      per_run AS (
        SELECT repo, file, suite, name, rev, step_cost_id, min(at) AS at, bool_or(status = 'fail') AS failed,
          bool_or(status = 'flaky') AS retried
        FROM seen GROUP BY repo, file, suite, name, rev, step_cost_id),
      per_pair AS (
        SELECT repo, file, suite, name, rev, count(*) AS runs, count(*) FILTER (WHERE failed OR retried) AS failures,
          -- least skips a NULL: either sign alone dates the flake
          least(min(at) FILTER (WHERE retried),
            CASE WHEN bool_or(failed) AND bool_or(NOT failed AND NOT retried)
              THEN greatest(min(at) FILTER (WHERE failed), min(at) FILTER (WHERE NOT failed AND NOT retried)) END) AS flaked_at
        FROM per_run GROUP BY repo, file, suite, name, rev
        HAVING bool_or(retried) OR (bool_or(failed) AND bool_or(NOT failed AND NOT retried)))
      SELECT repo, file, suite, name, count(*) AS flaky_commits, sum(runs) AS runs, sum(failures) AS failures,
        min(flaked_at) AS first_flake, max(flaked_at) AS last_flake
      FROM per_pair GROUP BY repo, file, suite, name
      ORDER BY count(*) DESC, max(flaked_at) DESC, repo, suite, name, file LIMIT ${TOP_FLAKY}`

    const bucketMinutes = bucketMinutesOf(hours)
    const bucketSeconds = bucketMinutes * 60
    const timelineRows: unknown[] = await tx`
      WITH m AS (
        SELECT h.*,
          CASE WHEN h.cpu_user_pct IS NOT NULL AND h.cpu_sys_pct IS NOT NULL THEN h.cpu_user_pct + h.cpu_sys_pct
            ELSE 100 - h.cpu_idle_pct END AS busy,
          h.memory_used_bytes::float8 AS mem_b, h.swap_used_bytes::float8 AS swap_b,
          factory.share_pct(h.swap_used_bytes, h.ram_bytes) AS swap_pct
        FROM factory.host_samples h WHERE h.at >= ${from} AND h.at < ${to})
      SELECT to_timestamp(floor(extract(epoch FROM at) / ${bucketSeconds}::int) * ${bucketSeconds}::int) AS at,
        max(pressure_level) AS level, max(swap_pct) AS swap, max(busy)::float8 AS busy,
        max(mem_b)::float8 AS mem, max(swap_b)::float8 AS swapb, max(load)::float8 AS load
      FROM m GROUP BY 1 ORDER BY 1`
    const nowRows: unknown[] = await tx`
      WITH ram AS (SELECT ram_bytes::float8 AS r FROM factory.host_samples WHERE ram_bytes IS NOT NULL ORDER BY at DESC LIMIT 1),
      m AS (
        SELECT h.*,
          CASE WHEN h.cpu_user_pct IS NOT NULL AND h.cpu_sys_pct IS NOT NULL THEN h.cpu_user_pct + h.cpu_sys_pct
            ELSE 100 - h.cpu_idle_pct END AS busy,
          h.memory_used_bytes::float8 AS mem_b, h.swap_used_bytes::float8 AS swap_b
        FROM factory.host_samples h WHERE h.at >= ${from} AND h.at < ${to})
      SELECT at, busy::float8 AS busy, load::float8 AS load, load_ceiling::float8 AS ceiling,
        (SELECT r FROM ram) AS ram, mem_b::float8 AS mem, swap_b::float8 AS swapb, swap_total_bytes::float8 AS swaptotal,
        pressure_level AS level
      FROM m ORDER BY at DESC LIMIT 1`
    // the short trend of the host cards: the last minutes of the window, the epoch still the floor
    const recentFrom = new Date(Math.max(from.getTime(), to.getTime() - RECENT_MINUTES * 60_000))
    const recentRows: unknown[] = await tx`
      WITH m AS (
        SELECT h.*,
          CASE WHEN h.cpu_user_pct IS NOT NULL AND h.cpu_sys_pct IS NOT NULL THEN h.cpu_user_pct + h.cpu_sys_pct
            ELSE 100 - h.cpu_idle_pct END AS busy,
          h.memory_used_bytes::float8 AS mem_b, h.swap_used_bytes::float8 AS swap_b
        FROM factory.host_samples h WHERE h.at >= ${recentFrom} AND h.at < ${to})
      SELECT at, busy::float8 AS busy, mem_b::float8 AS mem, swap_b::float8 AS swapb, load::float8 AS load
      FROM m ORDER BY at`
    const findingRows: unknown[] = await tx`
      SELECT issue_id AS id, repo AS project, class AS kpi, substr(key, length(class) + 2) AS subject, figure AS before, target,
        measured AS after, direction, unit, cost_minutes, issue_id, filed_at, shipped_at, measured_at AS after_at,
        CASE WHEN verdict IS NULL THEN CASE WHEN shipped_at IS NULL THEN 'open' ELSE 'shipped' END
          WHEN verdict = 'unmeasured' AND shipped_at IS NULL THEN 'dropped' ELSE verdict END AS status
      FROM factory.loop_findings WHERE loop = 'throughput' ORDER BY filed_at DESC, issue_id LIMIT ${TOP_FINDINGS}`

    const newest = nowRows[0] === undefined ? null : NowRow.parse(nowRows[0])
    const seconds = (ms: number | null) => round((ms ?? 0) / 1000, 1)
    const found = new Map(classRows.map((raw) => ClassRow.parse(raw)).map((r) => [r.class, r]))
    const classTotal = [...found.values()].reduce((sum, r) => sum + r.fp, 0)
    const byCause = CLASSES.map((name) => {
      const r = found.get(name)
      const cpuSeconds = seconds(r?.cpu ?? null)
      return {
        share: classTotal === 0 ? 0 : round((r?.fp ?? 0) / classTotal, 4),
        class: name,
        footprintMib: mean(r?.fp ?? 0),
        peakMib: r?.peak ?? 0,
        cpuSeconds,
        cores: minutes === 0 ? 0 : round((r?.cpu ?? 0) / 1000 / (minutes * 60), 2),
        procs: mean(r?.procs ?? 0, 1),
      }
    }).sort((a, b) => b.footprintMib - a.footprintMib || a.class.localeCompare(b.class))

    const budgetMib = options.tenantBudget?.budgetMib ?? DEFAULT_TENANT_BUDGET_MIB
    const tenantMib = byCause.find((c) => c.class === 'tenant')?.footprintMib ?? 0
    const collectorSeconds = (signals.collector_ms ?? 0) / 1000
    const improvements = findingRows.map((raw) => {
      const r = FindingRow.parse(raw)
      // a finding not yet judged whose `before` was read on the other side of the epoch has nothing to be compared with
      const before = epoch !== null && r.filed_at < epoch && (r.status === 'open' || r.status === 'shipped')
      return {
        id: r.id,
        project: r.project,
        kpi: r.kpi,
        subject: r.subject,
        before: r.before,
        target: r.target,
        after: r.after,
        direction: r.direction,
        unit: r.unit,
        costMinutes: r.cost_minutes,
        status: before ? 'unmeasured' : r.status,
        reason: before ? BEFORE_EPOCH : null,
        issue: r.issue_id,
        filedAt: r.filed_at.toISOString(),
        shippedAt: r.shipped_at?.toISOString() ?? null,
        afterAt: r.after_at?.toISOString() ?? null,
      }
    })
    const account = await readAccount(tx, from, to, {
      hours: options.hours,
      epoch,
      ciCapJobs: options.ciCapJobs ?? DEFAULT_CI_CAP_JOBS,
    })
    const series = await readSeries(tx, { from, to, bucketMinutes })
    const tenantBudget = { budgetMib, footprintMib: tenantMib, over: tenantMib > budgetMib }
    const answers = answersOf({
      window: { from, to },
      pressure: {
        normal: signals.normal,
        warning: signals.warning,
        critical: signals.critical,
        unread: signals.unread,
      },
      ...(await readAnswerFacts(tx, { from, to })),
      tenant: tenantBudget,
      findings: improvements,
      queue: options.queue ?? null,
    })
    return {
      ...account,
      series,
      host: {
        minutes,
        signals: {
          pressureMinutes: {
            normal: signals.normal,
            warning: signals.warning,
            critical: signals.critical,
            unread: signals.unread,
          },
          load: { p50: signals.load_p50, max: signals.load_max },
          cpuIdlePct: { p50: signals.idle_p50, min: signals.idle_min },
          cpuUserPct: { p50: signals.user_p50, max: signals.user_max },
          cpuSysPct: { p50: signals.sys_p50, max: signals.sys_max },
          cpuBusyPct: { p50: signals.busy_p50, max: signals.busy_max },
          memoryUsedBytes: { p50: signals.mem_p50, max: signals.mem_max },
          swapUsedBytes: { p50: signals.swapb_p50, max: signals.swapb_max },
          compressorMib: { p50: signals.compressor_p50, max: signals.compressor_max },
          swapUsedPct: { p50: signals.swap_p50, max: signals.swap_max },
          processes: { p50: signals.processes_p50, max: signals.processes_max },
          busyCores: signals.busy_cores === null ? null : round(signals.busy_cores, 2),
          processStartsPerSecond: { p50: signals.starts_p50, max: signals.starts_max },
          vmFreeGib: { min: signals.vm_min, last: signals.vm_last },
        },
        collector: {
          minutes: signals.collector_minutes,
          cpuSeconds: collectorSeconds,
          coreShare: signals.collector_minutes === 0 ? null : collectorSeconds / (signals.collector_minutes * 60),
        },
        byCause,
        tenantBudget: {
          budgetMib,
          footprintMib: tenantMib,
          over: tenantMib > budgetMib,
          project: options.tenantBudget?.project ?? DEFAULT_TENANT_PROJECT,
        },
        byRepo: repoRows.map((raw) => {
          const r = RepoRow.parse(raw)
          return {
            repo: r.repo,
            footprintMib: mean(r.fp),
            peakMib: r.peak,
            cpuSeconds: seconds(r.cpu),
            leadMib: mean(r.lead),
            stepMib: mean(r.step),
          }
        }),
        byTenant: tenantRows.map((raw) => {
          const r = TenantRow.parse(raw)
          return { tenant: r.tenant, footprintMib: mean(r.fp), peakMib: r.peak, cpuSeconds: seconds(r.cpu) }
        }),
        now: newest && {
          at: newest.at.toISOString(),
          cpuBusyPct: newest.busy,
          load: newest.load,
          loadCeiling: newest.ceiling,
          cores: options.cores ?? null,
          ramBytes: newest.ram,
          memoryUsedBytes: newest.mem,
          swapUsedBytes: newest.swapb,
          swapTotalBytes: newest.swaptotal,
          pressureLevel: newest.level,
        },
        timeline: {
          bucketMinutes,
          points: timelineRows.map((raw) => {
            const r = TimelineRow.parse(raw)
            return {
              at: r.at.toISOString(),
              pressureLevel: r.level,
              swapUsedPct: r.swap,
              cpuBusyPct: r.busy,
              memoryUsedBytes: r.mem,
              swapUsedBytes: r.swapb,
              load: r.load,
            }
          }),
        },
        recent: recentRows.map((raw) => {
          const r = RecentRow.parse(raw)
          return {
            at: r.at.toISOString(),
            cpuBusyPct: r.busy,
            memoryUsedBytes: r.mem,
            swapUsedBytes: r.swapb,
            load: r.load,
          }
        }),
        topProcesses: processRows.map((raw) => {
          const r = ProcessRow.parse(raw)
          return {
            name: r.name,
            class: r.class,
            repo: r.repo,
            tenant: r.tenant,
            peakMib: r.peak,
            cpuSeconds: seconds(r.cpu),
            minutes: r.minutes,
            grownMib: r.grown,
          }
        }),
      },
      improvements,
      answers,
      tests: {
        byProject: runRows.map((raw) => {
          const r = RunRow.parse(raw)
          return {
            repo: r.repo,
            runs: r.runs,
            failedRuns: r.failed_runs,
            runMinutes: round(r.run_ms / 60_000, 1),
            failedRunMinutes: round(r.failed_ms / 60_000, 1),
            stoppedRuns: r.stopped_runs,
            stoppedRunMinutes: round(r.stopped_ms / 60_000, 1),
            testResults: r.results,
            flakyTests: r.flaky_tests,
            flakeRate: null,
          }
        }),
        byHost: hostRows.map((raw) => {
          const r = HostRow.parse(raw)
          return {
            host: r.host,
            runs: r.runs,
            failed: r.failed,
            minutes: round(r.run_ms / 60_000, 1),
            waitP50Ms: r.wait_p50 === null ? null : Math.round(r.wait_p50),
            waitP90Ms: r.wait_p90 === null ? null : Math.round(r.wait_p90),
            durationP50Ms: r.duration_p50 === null ? null : Math.round(r.duration_p50),
            disagreed: r.disagreed,
          }
        }),
        remote: remoteOf({
          now: to,
          runs: remoteRunRows.map((raw) => RemoteRunRow.parse(raw)),
          placements: placementRows.map((raw) => PlacementRow.parse(raw)),
          events: holdRows.map((raw) => HoldRow.parse(raw)),
          last: disagreementRows.map((raw) => DisagreementRow.parse(raw)),
          declared: declaredRows.map((raw) => DeclaredRow.parse(raw)),
          admitted: await admittedNames(tx, options.stepRemoteProjects ?? []),
          baseline: BaselineRow.parse(baselineRows[0] ?? { n: 0, span_ms: null, memory_p99: null, io_p99: null }),
        }),
        flaky: flakyRows.map((raw) => {
          const r = FlakyRow.parse(raw)
          return {
            repo: r.repo,
            file: r.file,
            suite: r.suite,
            name: r.name,
            flakyCommits: r.flaky_commits,
            runs: r.runs,
            failures: r.failures,
            firstFlakeAt: r.first_flake.toISOString(),
            lastFlakeAt: r.last_flake.toISOString(),
          }
        }),
      },
    }
  })

  const days = await readDeployDays(options.dataDir, { from, to })
  return {
    at: now.toISOString(),
    hours,
    window: { from: from.toISOString(), to: to.toISOString() },
    epoch: epochNote(asked, epoch),
    ...body,
    deploys: { days: days ?? [], unreadable: days === null },
  }
}
