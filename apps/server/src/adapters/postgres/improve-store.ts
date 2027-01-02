import { CAUSE_CI_WORKFLOW, LOOP_NAMES } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { LEDGER_KPIS, type FindingRow } from '../../domains/improve/throughput.ts'
import type { CiFailedTest, CiLedgerRun, ImproveStore } from '../../domains/improve/ports.ts'
import { DEPLOY_FILE, RELEASE_ONLY_FILE } from '../../kernel/release-file.ts'
import { LOCKS } from './locks.ts'
import { pruneTestResults } from './test-results.ts'

const AttemptWorktreeRow = z.object({
  worktree_path: z.string(),
  issue_id: z.string(),
  attempt: z.number().int(),
  repo_path: z.string().nullable(),
  repo: z.string().nullable(),
  project: z.string().nullable(),
})

const SelfwatchRowSchema = z.object({
  issue_id: z.string(),
  repo: z.string(),
  key: z.string(),
  // a kind no longer filed is still a row until its subject clears: a string, never the enum
  class: z.string(),
  figure: z.coerce.number().nullable(),
  first_seen_at: z.date(),
  last_seen_at: z.date(),
  evidence_hash: z.string(),
  filed_at: z.date(),
  signal_id: z.string().nullable(),
  cleared_at: z.date().nullable(),
})

/** A throughput finding as the ledger table holds it: the subject is the key after its kpi, the status is the verdict and the ship. */
const ThroughputRowSchema = z.object({
  issue_id: z.string(),
  repo: z.string(),
  class: z.enum(LEDGER_KPIS),
  key: z.string(),
  figure: z.coerce.number(),
  target: z.coerce.number(),
  direction: z.enum(['up', 'down']),
  unit: z.string(),
  cost_minutes: z.coerce.number(),
  signal_id: z.string().nullable(),
  filed_at: z.date(),
  shipped_at: z.date().nullable(),
  measured: z.coerce.number().nullable(),
  measured_at: z.date().nullable(),
  verdict: z.enum(['moved', 'flat', 'worse', 'unmeasured']).nullable(),
  reopens: z.string().nullable(),
})

/** Open and shipped have no verdict yet; a dropped finding is an Issue closed without a ship, which no read of the figure follows. */
function statusOf(row: { verdict: string | null; shipped_at: Date | null }): FindingRow['status'] {
  if (row.verdict === null) return row.shipped_at === null ? 'open' : 'shipped'
  if (row.verdict === 'unmeasured' && row.shipped_at === null) return 'dropped'
  return row.verdict as FindingRow['status']
}

/** The verdict a ledger status stores; `open` and `shipped` have none. */
const verdictOfStatus = (status: FindingRow['status'] | undefined): string | null =>
  status === undefined || status === 'open' || status === 'shipped'
    ? null
    : status === 'dropped'
      ? 'unmeasured'
      : status

const RunAttemptRow = z.object({ id: z.string(), run_attempt: z.number() })
const IdRow = z.object({ id: z.string() })
const SpansRow = z.object({ job_spans: z.array(z.array(z.string())) })
const RedRunRow = z.object({ repo: z.string(), id: z.string(), run_attempt: z.number() })
const ReleaseRunRow = z.object({ id: z.string(), run_attempt: z.number(), started_at: z.date(), finished_at: z.date() })
const StoredCiRunRow = z.object({
  id: z.string(),
  run_attempt: z.number(),
  workflow: z.string(),
  workflow_file: z.string().nullable(),
  event: z.string(),
  head_branch: z.string().nullable(),
  head_sha: z.string(),
  tested_sha: z.string().nullable(),
  queued_at: z.date(),
  started_at: z.date(),
  finished_at: z.date(),
  conclusion: z.string(),
})

/** Whether the stored row of a run's attempt already holds every column `recordCiRuns` would write. */
const holdsRun = (row: z.infer<typeof StoredCiRunRow>, run: CiLedgerRun): boolean =>
  row.workflow === run.workflow &&
  row.workflow_file === run.workflowFile &&
  row.event === run.event &&
  row.head_branch === run.headBranch &&
  row.head_sha === run.headSha &&
  row.tested_sha === run.testedSha &&
  row.queued_at.getTime() === run.queuedAt.getTime() &&
  row.started_at.getTime() === run.startedAt.getTime() &&
  row.finished_at.getTime() === run.finishedAt.getTime() &&
  row.conclusion === run.conclusion
const LoopPassRow = z.object({ loop: z.enum(LOOP_NAMES), last_pass_at: z.date() })
const ProjectIssueRow = z.object({ project: z.string(), issue_id: z.string() })

/** The tables of the loops that watch the factory itself (host samples, the CI ledger, friction and loop passes, the findings ledger), on the transaction's connection. */
/** `spans` less one for each equal span in `held`: two jobs of one matrix may share their times, so this counts. */
function newSpans(spans: readonly unknown[], held: readonly string[][]): unknown[] {
  const left = Map.groupBy(held, (span) => JSON.stringify(span))
  return spans.filter((span) => left.get(JSON.stringify(span))?.pop() === undefined)
}

export function postgresImproveStore(tx: SQL): ImproveStore {
  return {
    async lastFrictionPassAt() {
      const rows: unknown[] = await tx`SELECT max(at) AS at FROM factory.friction_passes`
      return z.object({ at: z.date().nullable() }).parse(rows[0]).at
    },

    async recordFrictionPass(pass) {
      await tx`
        INSERT INTO factory.friction_passes (id, at, window_from, window_to, issues, filed, over_budget, failed)
        VALUES (${pass.id}, ${pass.at}, ${pass.windowFrom}, ${pass.windowTo}, ${pass.issues},
          ${JSON.stringify(pass.filed)}::text::jsonb, ${JSON.stringify(pass.overBudget)}::text::jsonb, ${JSON.stringify(pass.failed)}::text::jsonb)`
    },

    async recordHostSample(at, sample, leads) {
      await tx`
        INSERT INTO factory.host_samples (at, load, swapout_mb_per_300s, leads, queued,
          load_ceiling, pressure_level, kernel_free_pct, compressor_mib, processes, cpu_idle_pct, cpu_user_pct, cpu_sys_pct, vm_free_gib, collector_cpu_ms, cpu_busy_seconds, process_starts_per_s,
          ram_bytes, memory_used_bytes, swap_used_bytes, swap_total_bytes, capacity_lock_waiters)
        VALUES (${at}, ${sample.load}, ${sample.swapoutMbPer300s},
          ${sample.leads}, ${sample.queued}, ${sample.loadCeiling}, ${sample.pressureLevel},
          ${sample.kernelFreePct}, ${sample.compressorMib}, ${sample.processes}, ${sample.cpuIdlePct}, ${sample.cpuUserPct}, ${sample.cpuSysPct}, ${sample.vmFreeGib}, ${sample.collectorCpuMs}, ${sample.cpuBusySeconds}, ${sample.processStartsPerS},
          ${sample.ramBytes}, ${sample.memoryUsedBytes}, ${sample.swapUsedBytes}, ${sample.swapTotalBytes},
          (SELECT count(*)::int FROM pg_locks
           WHERE locktype = 'advisory' AND NOT granted AND classid = 0 AND objid::bigint = ${LOCKS.capacity} AND objsubid = 1
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())))
        ON CONFLICT (at) DO NOTHING`
      for (const lead of leads) {
        await tx`
          INSERT INTO factory.lead_samples (at, worktree, repo, issue, attempt, rss_mib, footprint_mib, procs, outside_slots)
          VALUES (${at}, ${lead.worktree}, ${lead.repo}, ${lead.issue}, ${lead.attempt}, ${lead.rssMib}, ${lead.footprintMib}, ${lead.procs}, true)
          ON CONFLICT (at, worktree) DO NOTHING`
      }
    },

    async recordStepHosts(at, hosts) {
      for (const h of hosts) {
        await tx`
          INSERT INTO factory.step_host_samples (host, at, answered, offering, offered, load, cores, busy_pct)
          VALUES (${h.host}, ${at}, ${h.answered}, ${h.offering}, ${h.offered ?? null}, ${h.load ?? null}, ${h.cores ?? null},
            ${h.busyPct ?? null})
          ON CONFLICT (host, at) DO NOTHING`
        await tx`
          INSERT INTO factory.step_host_state AS s (host, idle_since, reasons, answered, at)
          VALUES (${h.host}, ${h.offering ? null : at}, ${JSON.stringify(h.reasons)}::text::jsonb, ${h.answered}, ${at})
          ON CONFLICT (host) DO UPDATE SET
            idle_since = CASE WHEN ${h.offering} THEN NULL ELSE coalesce(s.idle_since, excluded.idle_since) END,
            reasons = CASE WHEN excluded.answered THEN excluded.reasons ELSE s.reasons END,
            answered = excluded.answered,
            at = excluded.at`
      }
    },

    async pruneHostSamples(before) {
      await tx`DELETE FROM factory.step_host_samples WHERE at < ${before}`
      const rows: unknown[] = await tx`DELETE FROM factory.host_samples WHERE at < ${before} RETURNING at`
      return rows.length
    },

    async recordGithubSpend(at, spend) {
      for (const window of spend.windows) {
        await tx`
          INSERT INTO factory.github_budget (at, reset_at, used, limit_total, calls)
          VALUES (${at}, ${window.resetAt}, ${window.used}, ${window.limit}, ${JSON.stringify(window.calls)}::text::jsonb)
          ON CONFLICT (at, reset_at) DO NOTHING`
      }
    },

    async recordWayTime(row) {
      await tx`
        INSERT INTO factory.way_time (issue_id, project, closed_at, seconds, seconds_to_live, lost, visits)
        VALUES (${row.issue}, ${row.project}, ${row.closedAt}, ${JSON.stringify(row.seconds)}::text::jsonb,
          ${row.secondsToLive ? JSON.stringify(row.secondsToLive) : null}::text::jsonb, ${JSON.stringify(row.lost)}::text::jsonb,
          ${row.visits ? JSON.stringify(row.visits) : null}::text::jsonb)
        ON CONFLICT (issue_id) DO UPDATE SET project = EXCLUDED.project, closed_at = EXCLUDED.closed_at,
          seconds = EXCLUDED.seconds, seconds_to_live = EXCLUDED.seconds_to_live, lost = EXCLUDED.lost, visits = EXCLUDED.visits`
    },

    async pruneGithubBudget(before) {
      const rows: unknown[] = await tx`DELETE FROM factory.github_budget WHERE at < ${before} RETURNING at`
      return rows.length
    },

    async recordWorktreeSizes(at, sizes) {
      for (const s of sizes) {
        await tx`
          INSERT INTO factory.worktree_sizes (worktree, repo, issue, attempt, mib, measured_at)
          VALUES (${s.worktree}, ${s.repo}, ${s.issue}, ${s.attempt}, ${s.mib}, ${at})
          ON CONFLICT (worktree) DO UPDATE SET mib = GREATEST(factory.worktree_sizes.mib, EXCLUDED.mib), measured_at = EXCLUDED.measured_at`
      }
    },

    async pruneWorktreeSizes(before) {
      const rows: unknown[] =
        await tx`DELETE FROM factory.worktree_sizes WHERE measured_at < ${before} RETURNING worktree`
      return rows.length
    },

    async pruneLeadSamples(before) {
      const rows: unknown[] = await tx`DELETE FROM factory.lead_samples WHERE at < ${before} RETURNING at`
      return rows.length
    },

    async recordClassSnapshot(at, classes, processes) {
      for (const row of classes) {
        await tx`
          INSERT INTO factory.host_class_samples (at, class, repo, tenant, issue, step, footprint_mib, cpu_ms, procs)
          VALUES (${at}, ${row.class}, ${row.repo}, ${row.tenant}, ${row.issue}, ${row.step}, ${row.footprintMib},
            ${row.cpuMs}, ${row.procs})`
      }
      for (const proc of processes) {
        await tx`
          INSERT INTO factory.host_process_samples (at, pid, ppid, name, class, repo, tenant, issue, footprint_mib, cpu_ms, why, grown_mib)
          VALUES (${at}, ${proc.pid}, ${proc.ppid}, ${proc.name}, ${proc.class}, ${proc.repo}, ${proc.tenant}, ${proc.issue},
            ${proc.footprintMib}, ${proc.cpuMs}, ${proc.why}, ${proc.grownMib})
          ON CONFLICT (at, pid) DO NOTHING`
      }
    },

    async rollUpClassHours(now) {
      // a minute's total per key first, then the hour: the peak is the largest minute, not the largest row
      const rows: unknown[] = await tx`
        INSERT INTO factory.host_class_hours (hour, class, repo, tenant, mib_minutes, peak_mib, cpu_seconds, minutes)
        SELECT hour, class, repo, tenant, sum(mib), max(mib), coalesce(sum(cpu), 0) / 1000.0, count(*)
        FROM (
          SELECT date_trunc('hour', at) AS hour, at, class, coalesce(repo, '') AS repo, coalesce(tenant, '') AS tenant,
            sum(footprint_mib) AS mib, sum(cpu_ms) AS cpu
          FROM factory.host_class_samples
          WHERE at < date_trunc('hour', ${now}::timestamptz)
            AND at >= coalesce((SELECT max(hour) + interval '1 hour' FROM factory.host_class_hours), '-infinity'::timestamptz)
          GROUP BY 1, 2, 3, 4, 5
        ) minute
        GROUP BY hour, class, repo, tenant
        ON CONFLICT DO NOTHING
        RETURNING hour`
      return rows.length
    },

    async pruneClassSamples(before) {
      const classes: unknown[] = await tx`DELETE FROM factory.host_class_samples WHERE at < ${before} RETURNING at`
      const processes: unknown[] = await tx`DELETE FROM factory.host_process_samples WHERE at < ${before} RETURNING at`
      return classes.length + processes.length
    },

    pruneTestResults: (before) => pruneTestResults(tx, before),

    async pruneClassHours(before) {
      const rows: unknown[] = await tx`DELETE FROM factory.host_class_hours WHERE hour < ${before} RETURNING hour`
      return rows.length
    },

    async newestCiRun(repo) {
      // a run stored before its workflow file was kept (migration 1167) is read again: the first pass after it re-reads the first-read window
      const [row] =
        await tx`SELECT max(finished_at) AS at FROM factory.ci_runs WHERE repo = ${repo} AND workflow_file IS NOT NULL`
      return z.object({ at: z.date().nullable() }).parse(row).at
    },

    async recordCiRuns(repo, runs) {
      if (runs.length === 0) return 0
      // compared here, not by a WHERE on the DO UPDATE: that still locks each row, which writes the same pages
      const rows: unknown[] = await tx`
        SELECT run_id::text AS id, run_attempt, workflow, workflow_file, event, head_branch, head_sha, tested_sha, queued_at, started_at,
          finished_at, conclusion
        FROM factory.ci_runs WHERE repo = ${repo} AND run_id IN ${tx(runs.map((r) => r.runId))}`
      const stored = new Map(
        rows.map((raw) => StoredCiRunRow.parse(raw)).map((row) => [`${row.id}:${row.run_attempt}`, row]),
      )
      const changed = runs.filter((r) => {
        const row = stored.get(`${r.runId}:${r.runAttempt}`)
        return row === undefined || !holdsRun(row, r)
      })
      for (const r of changed)
        await tx`
          INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at, started_at,
             finished_at, conclusion, workflow_file, tested_sha)
          VALUES (${repo}, ${r.runId}, ${r.workflow}, ${r.event}, ${r.headBranch}, ${r.headSha}, ${r.runAttempt}, ${r.queuedAt},
                  ${r.startedAt}, ${r.finishedAt}, ${r.conclusion}, ${r.workflowFile}, ${r.testedSha})
          ON CONFLICT (repo, run_id, run_attempt) DO UPDATE SET
            workflow = excluded.workflow, workflow_file = excluded.workflow_file, event = excluded.event,
            head_branch = excluded.head_branch, head_sha = excluded.head_sha,
            queued_at = excluded.queued_at, started_at = excluded.started_at, finished_at = excluded.finished_at,
            conclusion = excluded.conclusion, tested_sha = excluded.tested_sha`
      return runs.length
    },

    async ciAttemptsToRead(repo, runs, limit) {
      const later = runs.filter((r) => r.runAttempt > 1)
      if (later.length === 0) return []
      const stored: unknown[] = await tx`
        SELECT run_id::text AS id, run_attempt FROM factory.ci_runs
        WHERE repo = ${repo} AND run_id IN ${tx(later.map((r) => r.runId))}`
      const have = new Set(stored.map((raw) => RunAttemptRow.parse(raw)).map((row) => `${row.id}:${row.run_attempt}`))
      const wanted: { runId: number; attempt: number }[] = []
      for (const r of later)
        for (let attempt = 1; attempt < r.runAttempt; attempt++)
          if (!have.has(`${r.runId}:${attempt}`)) wanted.push({ runId: r.runId, attempt })
      return wanted.slice(0, limit)
    },

    async pruneCiRuns(before) {
      const rows: unknown[] = await tx`DELETE FROM factory.ci_runs WHERE finished_at < ${before} RETURNING run_id`
      return rows.length
    },

    async ciRunsWithoutJobs(repo, limit) {
      const rows: unknown[] = await tx`
        SELECT run_id::text AS id FROM factory.ci_runs r WHERE repo = ${repo} AND jobs_read_at IS NULL
          -- the newest attempt of the run: the rule of newestAttempt (read/ci-attempts.ts) and of recordCiJobs below
          AND NOT EXISTS (SELECT 1 FROM factory.ci_runs later
            WHERE later.repo = r.repo AND later.run_id = r.run_id AND later.run_attempt > r.run_attempt)
        ORDER BY finished_at DESC LIMIT ${limit}`
      return rows.map((raw) => Number(IdRow.parse(raw).id))
    },

    async recordCiJobs(repo, runId, stats, at) {
      // the jobs read are the latest attempt's: an earlier attempt's row never takes them
      // a refused read marks the run only: figures an earlier read stored stay (a rerun has already cleared its own)
      if (!stats) {
        await tx`UPDATE factory.ci_runs SET jobs_read_at = ${at} WHERE repo = ${repo} AND run_id = ${runId} AND run_attempt = (SELECT max(run_attempt) FROM factory.ci_runs WHERE repo = ${repo} AND run_id = ${runId})`
        return
      }
      // a rerun lists the jobs it did not run again with their first times: a span an earlier attempt holds is not stored twice
      const earlier: unknown[] = await tx`
        SELECT job_spans FROM factory.ci_runs
        WHERE repo = ${repo} AND run_id = ${runId} AND job_spans IS NOT NULL
          AND run_attempt < (SELECT max(run_attempt) FROM factory.ci_runs WHERE repo = ${repo} AND run_id = ${runId})`
      const spans = newSpans(
        stats.spans,
        earlier.flatMap((raw) => SpansRow.parse(raw).job_spans),
      )
      await tx`
        UPDATE factory.ci_runs SET jobs_read_at = ${at}, job_count = ${stats.jobs},
          job_minutes = ${stats.jobMinutes}, first_job_started_at = ${stats.firstStartedAt},
          runner_wait_seconds = ${stats.longestWaitSeconds}, self_hosted = ${stats.selfHosted},
          stood_in = ${stats.stoodIn},
          slowest_job = ${stats.slowestJob?.name ?? null}, slowest_job_minutes = ${stats.slowestJob?.minutes ?? null},
          job_spans = ${JSON.stringify(spans)}::text::jsonb, jobs = ${JSON.stringify(stats.jobTimes)}::text::jsonb,
          released = CASE WHEN ${stats.deployedNothing} AND workflow_file ~ ${DEPLOY_FILE.source} THEN false ELSE released END
        WHERE repo = ${repo} AND run_id = ${runId} AND run_attempt = (SELECT max(run_attempt) FROM factory.ci_runs WHERE repo = ${repo} AND run_id = ${runId})`
    },

    async ciReleasesToJudge(repo, limit) {
      const rows: unknown[] = await tx`
        SELECT run_id::text AS id, run_attempt, started_at, finished_at FROM factory.ci_runs
        WHERE repo = ${repo} AND released IS NULL AND conclusion = 'success' AND workflow_file ~ ${RELEASE_ONLY_FILE.source}
          -- a run a publication started began after it: it stays unjudged, so it counts
          AND event <> 'release'
        ORDER BY finished_at DESC LIMIT ${limit}`
      return rows
        .map((raw) => ReleaseRunRow.parse(raw))
        .map((row) => ({
          runId: Number(row.id),
          attempt: row.run_attempt,
          startedAt: row.started_at,
          finishedAt: row.finished_at,
        }))
    },

    async recordCiReleased(repo, judged) {
      for (const released of [true, false]) {
        const of = judged.filter((run) => run.released === released)
        if (of.length === 0) continue
        await tx`
          UPDATE factory.ci_runs SET released = ${released}
          WHERE repo = ${repo} AND (run_id, run_attempt) IN (
            SELECT * FROM unnest(${tx.array(
              of.map((run) => run.runId),
              'BIGINT',
            )}, ${tx.array(
              of.map((run) => run.attempt),
              'INTEGER',
            )}))`
      }
    },

    async ciRedsToRead(repos, limit) {
      if (repos.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT repo, run_id::text AS id, run_attempt FROM factory.ci_runs
        WHERE repo IN ${tx([...repos])} AND conclusion = 'failure' AND tests_read_at IS NULL
          -- a cause run's red names the change of another red: it is no red of its own
          AND workflow_file IS DISTINCT FROM ${CAUSE_CI_WORKFLOW}
        ORDER BY finished_at DESC, run_id DESC, run_attempt DESC LIMIT ${limit}`
      return rows
        .map((raw) => RedRunRow.parse(raw))
        .map((row) => ({ repo: row.repo, runId: Number(row.id), attempt: row.run_attempt }))
    },

    async recordCiReds({ repo, runId, attempt }, tests, unread, at) {
      if (tests.length > 0) {
        const texts = (of: (t: CiFailedTest) => string) => tx.array(tests.map(of), 'TEXT')
        await tx`
          INSERT INTO factory.ci_failed_tests (repo, run_id, run_attempt, job, file, name)
          SELECT ${repo}::text, ${runId}::bigint, ${attempt}::integer, u.job, u.file, u.name
          FROM unnest(${texts((t) => t.job)}, ${texts((t) => t.file)}, ${texts((t) => t.name)}) AS u(job, file, name)
          ON CONFLICT DO NOTHING`
      }
      await tx`
        UPDATE factory.ci_runs SET tests_read_at = ${at}, tests_unread = ${unread}
        WHERE repo = ${repo} AND run_id = ${runId} AND run_attempt = ${attempt}`
    },

    async attemptWorktrees(since) {
      const rows: unknown[] = await tx`
        SELECT a.worktree_path, a.issue_id, a.attempt, a.repo_path, i.repo, pr.name AS project
        FROM factory.lead_attempts a
        LEFT JOIN factory.issues i ON i.id = a.issue_id
        LEFT JOIN LATERAL (
          SELECT p.name FROM factory.planning_projects p
          WHERE p.name = i.repo OR p.repo = i.repo OR p.repo = a.repo_path
          ORDER BY (p.name = i.repo) DESC, p.name LIMIT 1
        ) pr ON true
        WHERE a.worktree_path IS NOT NULL AND (a.gone_at IS NULL OR a.gone_at >= ${since})
        ORDER BY a.issue_id, a.attempt`
      return rows.map((raw) => {
        const row = AttemptWorktreeRow.parse(raw)
        return {
          path: row.worktree_path,
          // The project's name, the one key a lead's cost is learned and looked up by (an Issue's repo text can be a path).
          repo: row.project ?? row.repo ?? row.repo_path?.split('/').filter(Boolean).at(-1) ?? '',
          issue: Number(row.issue_id.slice('issue_'.length)),
          attempt: row.attempt,
        }
      })
    },

    async passes() {
      const rows: unknown[] = await tx`SELECT loop, last_pass_at FROM factory.loop_passes`
      // a row of a loop this release does not have (a renamed loop after a rollback) is skipped, not a failed read
      return new Map(
        rows.flatMap((raw) => {
          const row = LoopPassRow.safeParse(raw)
          return row.success ? [[row.data.loop, row.data.last_pass_at] as const] : []
        }),
      )
    },

    async recordPass(name, at, worked) {
      await tx`
        INSERT INTO factory.loop_passes (loop, last_pass_at, last_ok_at) VALUES (${name}, ${at}, ${worked ? at : null})
        ON CONFLICT (loop) DO UPDATE SET last_pass_at = GREATEST(factory.loop_passes.last_pass_at, EXCLUDED.last_pass_at),
          -- GREATEST passes over a null: a failed pass leaves the last ok time
          last_ok_at = GREATEST(factory.loop_passes.last_ok_at, EXCLUDED.last_ok_at)`
    },

    async recordFinding(row) {
      await tx`
        INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, signal_id, figure, direction, security)
        VALUES (${row.issue}, ${row.loop}, ${row.repo}, ${row.class}, ${row.key}, ${row.filedAt}, ${row.signal}, ${row.figure}, ${row.direction ?? null}, ${row.security ?? false})
        ON CONFLICT (issue_id, key) DO NOTHING`
    },

    async setFindingSecurity(repo, key, security) {
      await tx`
        UPDATE factory.loop_findings SET security = ${security}
        WHERE loop = 'hygiene' AND repo = ${repo} AND key = ${key} AND security <> ${security}`
    },

    async recordVerdicts(rows, at) {
      for (const row of rows) {
        await tx`
          UPDATE factory.loop_findings SET verdict = ${row.verdict}, measured = ${row.measured}, measured_at = ${at}
          WHERE issue_id = ${row.issue} AND key = ${row.key} AND verdict IS NULL`
      }
    },

    async throughputFindings() {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.loop_findings WHERE loop = 'throughput' ORDER BY filed_at, issue_id`
      return rows.map((raw) => {
        const row = ThroughputRowSchema.parse(raw)
        return {
          id: row.issue_id,
          project: row.repo,
          kpi: row.class,
          subject: row.key.slice(row.class.length + 1),
          before: row.figure,
          target: row.target,
          direction: row.direction,
          unit: row.unit,
          costMinutes: row.cost_minutes,
          signalId: row.signal_id,
          issueId: row.issue_id,
          filedAt: row.filed_at,
          shippedAt: row.shipped_at,
          after: row.measured,
          afterAt: row.measured_at,
          status: statusOf(row),
          reopens: row.reopens,
        }
      })
    },

    async peakBreachIssues() {
      const rows: unknown[] = await tx`
        SELECT split_part(key, ':', 2) AS project, issue_id FROM factory.loop_findings
        WHERE loop = 'selfwatch' AND key LIKE 'budget_breach:%:peak'`
      return rows.map((raw) => {
        const row = ProjectIssueRow.parse(raw)
        return { project: row.project, issueId: row.issue_id }
      })
    },

    async recordThroughputFinding(row) {
      await tx`
        INSERT INTO factory.loop_findings
          (issue_id, loop, repo, class, key, filed_at, signal_id, figure, target, direction, unit, cost_minutes, reopens)
        VALUES (${row.issueId}, 'throughput', ${row.project}, ${row.kpi}, ${`${row.kpi}:${row.subject}`}, ${row.filedAt}, ${row.signalId}, ${row.before}, ${row.target}, ${row.direction}, ${row.unit}, ${row.costMinutes}, ${row.reopens})
        ON CONFLICT (issue_id, key) DO NOTHING`
    },

    async applyThroughputLedger(changes) {
      for (const { id, patch } of changes) {
        await tx`
          UPDATE factory.loop_findings SET
            verdict = coalesce(${verdictOfStatus(patch.status)}, verdict), shipped_at = coalesce(${patch.shippedAt ?? null}, shipped_at),
            measured = coalesce(${patch.after ?? null}, measured), measured_at = coalesce(${patch.afterAt ?? null}, measured_at)
          WHERE issue_id = ${id} AND loop = 'throughput'`
      }
    },

    async selfwatchRows() {
      // a subject's newest row is its memory; the Issues it filed before stay as the ledger of what each did
      const rows: unknown[] = await tx`
        SELECT DISTINCT ON (key) * FROM factory.loop_findings
        WHERE loop = 'selfwatch' AND evidence_hash IS NOT NULL
        ORDER BY key, filed_at DESC, issue_id DESC`
      return rows.map((raw) => {
        const row = SelfwatchRowSchema.parse(raw)
        return {
          issueId: row.issue_id,
          repo: row.repo,
          subjectKey: row.key,
          kind: row.class,
          figure: row.figure,
          firstSeenAt: row.first_seen_at,
          lastSeenAt: row.last_seen_at,
          evidenceHash: row.evidence_hash,
          lastFiledAt: row.filed_at,
          signalId: row.signal_id,
          clearedAt: row.cleared_at,
        }
      })
    },

    async applySelfwatch(change) {
      for (const row of change.filed) {
        if (row.issueId === null) {
          // intake took the signal as a repeat of an Issue closed lately: no Issue carries it, so the subject's own row learns it
          await tx`
            UPDATE factory.loop_findings SET
              first_seen_at = ${row.firstSeenAt}, last_seen_at = ${row.lastSeenAt}, evidence_hash = ${row.evidenceHash},
              filed_at = ${row.lastFiledAt}, cleared_at = NULL
            WHERE issue_id = (
              SELECT issue_id FROM factory.loop_findings WHERE loop = 'selfwatch' AND key = ${row.subjectKey}
              ORDER BY filed_at DESC, issue_id DESC LIMIT 1)`
          continue
        }
        await tx`
          INSERT INTO factory.loop_findings
            (issue_id, loop, repo, class, key, filed_at, signal_id, figure, evidence_hash, first_seen_at, last_seen_at, cleared_at)
          VALUES (${row.issueId}, 'selfwatch', ${row.repo}, ${row.kind}, ${row.subjectKey}, ${row.lastFiledAt}, ${row.signalId}, ${row.figure}, ${row.evidenceHash}, ${row.firstSeenAt}, ${row.lastSeenAt}, NULL)
          ON CONFLICT (issue_id, key) DO UPDATE SET
            first_seen_at = EXCLUDED.first_seen_at, last_seen_at = EXCLUDED.last_seen_at,
            evidence_hash = EXCLUDED.evidence_hash, filed_at = EXCLUDED.filed_at,
            signal_id = EXCLUDED.signal_id, cleared_at = NULL`
        // the subject's earlier Issue is no longer its memory
        await tx`
          UPDATE factory.loop_findings SET cleared_at = ${change.at}
          WHERE loop = 'selfwatch' AND key = ${row.subjectKey} AND issue_id <> ${row.issueId} AND cleared_at IS NULL`
      }
      if (change.touched.length > 0) {
        await tx`
          UPDATE factory.loop_findings SET last_seen_at = ${change.at}
          WHERE loop = 'selfwatch' AND key IN ${tx(change.touched)} AND cleared_at IS NULL`
      }
      if (change.cleared.length > 0) {
        await tx`
          UPDATE factory.loop_findings SET cleared_at = ${change.at}
          WHERE loop = 'selfwatch' AND key IN ${tx(change.cleared)} AND cleared_at IS NULL`
      }
    },
  }
}
