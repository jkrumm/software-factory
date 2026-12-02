import { LOOP_NAMES } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { DigestAnswer } from '@software-factory/contract'
import { THROUGHPUT_KPIS, type FindingRow } from '../../domains/improve/throughput.ts'
import type { ImproveStore } from '../../domains/improve/ports.ts'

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
  class: z.enum(THROUGHPUT_KPIS),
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

const LatestDigestRow = z.object({ project: z.string(), at: z.date(), input_hash: z.string(), headline: z.string() })

/**
 * Whether the primary key (repo, run id) of `ci_runs` still stands: a run then has one row, and a later attempt overwrites it.
 * Without it the row of a run is its attempt (`ci_runs_by_attempt`).
 */
const primaryKeyStands = async (tx: SQL): Promise<boolean> => {
  const rows: unknown[] = await tx`
    SELECT 1 FROM pg_constraint WHERE conrelid = 'factory.ci_runs'::regclass AND contype = 'p'`
  return rows.length > 0
}

/** The tables of the loops that watch the factory itself (digests, host samples, the CI ledger, friction and loop passes, the findings ledger), on the transaction's connection. */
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
          ${JSON.stringify(pass.filed)}::jsonb, ${JSON.stringify(pass.overBudget)}::jsonb, ${JSON.stringify(pass.failed)}::jsonb)`
    },

    async recordHostSample(at, sample, leads) {
      await tx`
        INSERT INTO factory.host_samples (at, load, swapout_mb_per_300s, leads, queued,
          load_ceiling, pressure_level, kernel_free_pct, compressor_mib, processes, cpu_idle_pct, cpu_user_pct, cpu_sys_pct, vm_free_gib, collector_cpu_ms,
          ram_bytes, memory_used_bytes, swap_used_bytes, swap_total_bytes)
        VALUES (${at}, ${sample.load}, ${sample.swapoutMbPer300s},
          ${sample.leads}, ${sample.queued}, ${sample.loadCeiling}, ${sample.pressureLevel},
          ${sample.kernelFreePct}, ${sample.compressorMib}, ${sample.processes}, ${sample.cpuIdlePct}, ${sample.cpuUserPct}, ${sample.cpuSysPct}, ${sample.vmFreeGib}, ${sample.collectorCpuMs},
          ${sample.ramBytes}, ${sample.memoryUsedBytes}, ${sample.swapUsedBytes}, ${sample.swapTotalBytes})
        ON CONFLICT (at) DO NOTHING`
      for (const lead of leads) {
        await tx`
          INSERT INTO factory.lead_samples (at, worktree, repo, issue, attempt, rss_mib, footprint_mib, procs, outside_slots)
          VALUES (${at}, ${lead.worktree}, ${lead.repo}, ${lead.issue}, ${lead.attempt}, ${lead.rssMib}, ${lead.footprintMib}, ${lead.procs}, true)
          ON CONFLICT (at, worktree) DO NOTHING`
      }
    },

    async pruneHostSamples(before) {
      const rows: unknown[] = await tx`DELETE FROM factory.host_samples WHERE at < ${before} RETURNING at`
      return rows.length
    },

    async recordGithubSpend(at, spend) {
      // the newest window is the one the requests were spent in
      const windows = spend.windows.toSorted((a, b) => b.resetAt.getTime() - a.resetAt.getTime())
      for (const [index, window] of windows.entries()) {
        await tx`
          INSERT INTO factory.github_budget (at, reset_at, used, limit_total, calls)
          VALUES (${at}, ${window.resetAt}, ${window.used}, ${window.limit}, ${JSON.stringify(index === 0 ? spend.calls : {})}::text::jsonb)
          ON CONFLICT (at, reset_at) DO NOTHING`
      }
    },

    async pruneGithubBudget(before) {
      const rows: unknown[] = await tx`DELETE FROM factory.github_budget WHERE at < ${before} RETURNING at`
      return rows.length
    },

    async latestDigests() {
      const rows: unknown[] = await tx`
        SELECT DISTINCT ON (project) project, at, input_hash, digest->>'headline' AS headline
        FROM factory.project_digests ORDER BY project, at DESC, id DESC`
      const latest = new Map<string, { hash: string; at: Date; headline: string }>()
      for (const raw of rows) {
        const row = LatestDigestRow.parse(raw)
        latest.set(row.project, { hash: row.input_hash, at: row.at, headline: row.headline })
      }
      return latest
    },

    async recordDigest(record) {
      await tx`
        INSERT INTO factory.project_digests (project, at, input_hash, route, digest)
        VALUES (${record.project}, ${record.at}, ${record.hash}, ${record.route}, ${JSON.stringify(record.digest satisfies DigestAnswer)}::text::jsonb)`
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

    async pruneTestResults(before) {
      const rows: unknown[] = await tx`DELETE FROM factory.test_results WHERE at < ${before} RETURNING id`
      return rows.length
    },

    async pruneClassHours(before) {
      const rows: unknown[] = await tx`DELETE FROM factory.host_class_hours WHERE hour < ${before} RETURNING hour`
      return rows.length
    },

    async newestCiRun(repo) {
      const [row] = await tx`SELECT max(finished_at) AS at FROM factory.ci_runs WHERE repo = ${repo}`
      return z.object({ at: z.date().nullable() }).parse(row).at
    },

    async recordCiRuns(repo, runs) {
      const oneRowPerRun = await primaryKeyStands(tx)
      for (const r of runs) {
        if (oneRowPerRun)
          await tx`
            INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at, started_at,
               finished_at, conclusion)
            VALUES (${repo}, ${r.runId}, ${r.workflow}, ${r.event}, ${r.headBranch}, ${r.headSha}, ${r.runAttempt}, ${r.queuedAt},
                    ${r.startedAt}, ${r.finishedAt}, ${r.conclusion})
            ON CONFLICT (repo, run_id) DO UPDATE SET
              -- a rerun is another attempt with other jobs: what was read of the earlier attempt is dropped, so they are read again
              jobs_read_at = CASE WHEN factory.ci_runs.run_attempt = excluded.run_attempt THEN factory.ci_runs.jobs_read_at END,
              job_count = CASE WHEN factory.ci_runs.run_attempt = excluded.run_attempt THEN factory.ci_runs.job_count END,
              job_minutes = CASE WHEN factory.ci_runs.run_attempt = excluded.run_attempt THEN factory.ci_runs.job_minutes END,
              first_job_started_at = CASE WHEN factory.ci_runs.run_attempt = excluded.run_attempt THEN factory.ci_runs.first_job_started_at END,
              runner_wait_seconds = CASE WHEN factory.ci_runs.run_attempt = excluded.run_attempt THEN factory.ci_runs.runner_wait_seconds END,
              self_hosted = CASE WHEN factory.ci_runs.run_attempt = excluded.run_attempt THEN factory.ci_runs.self_hosted END,
              stood_in = CASE WHEN factory.ci_runs.run_attempt = excluded.run_attempt THEN factory.ci_runs.stood_in END,
              job_spans = CASE WHEN factory.ci_runs.run_attempt = excluded.run_attempt THEN factory.ci_runs.job_spans END,
              workflow = excluded.workflow, event = excluded.event,
              head_branch = excluded.head_branch, head_sha = excluded.head_sha, run_attempt = excluded.run_attempt,
              queued_at = excluded.queued_at, started_at = excluded.started_at, finished_at = excluded.finished_at,
              conclusion = excluded.conclusion
            -- the one row is the newest attempt's: an earlier attempt read late never takes its place
            WHERE factory.ci_runs.run_attempt <= excluded.run_attempt`
        else
          await tx`
            INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at, started_at,
               finished_at, conclusion)
            VALUES (${repo}, ${r.runId}, ${r.workflow}, ${r.event}, ${r.headBranch}, ${r.headSha}, ${r.runAttempt}, ${r.queuedAt},
                    ${r.startedAt}, ${r.finishedAt}, ${r.conclusion})
            ON CONFLICT (repo, run_id, run_attempt) DO UPDATE SET
              workflow = excluded.workflow, event = excluded.event,
              head_branch = excluded.head_branch, head_sha = excluded.head_sha,
              queued_at = excluded.queued_at, started_at = excluded.started_at, finished_at = excluded.finished_at,
              conclusion = excluded.conclusion`
      }
      return runs.length
    },

    async ciAttemptsToRead(repo, runs, limit) {
      const later = runs.filter((r) => r.runAttempt > 1)
      if (later.length === 0 || (await primaryKeyStands(tx))) return []
      const stored: unknown[] = await tx`
        SELECT run_id::text AS id, run_attempt FROM factory.ci_runs
        WHERE repo = ${repo} AND run_id IN ${tx(later.map((r) => r.runId))}`
      const have = new Set(
        stored
          .map((raw) => z.object({ id: z.string(), run_attempt: z.number() }).parse(raw))
          .map((row) => `${row.id}:${row.run_attempt}`),
      )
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
      return rows.map((raw) => Number(z.object({ id: z.string() }).parse(raw).id))
    },

    async recordCiJobs(repo, runId, stats, at) {
      // the jobs read are the latest attempt's: an earlier attempt's row never takes them
      // a refused read marks the run only: figures an earlier read stored stay (a rerun has already cleared its own)
      if (!stats) {
        await tx`UPDATE factory.ci_runs SET jobs_read_at = ${at} WHERE repo = ${repo} AND run_id = ${runId} AND run_attempt = (SELECT max(run_attempt) FROM factory.ci_runs WHERE repo = ${repo} AND run_id = ${runId})`
        return
      }
      await tx`
        UPDATE factory.ci_runs SET jobs_read_at = ${at}, job_count = ${stats.jobs},
          job_minutes = ${stats.jobMinutes}, first_job_started_at = ${stats.firstStartedAt},
          runner_wait_seconds = ${stats.longestWaitSeconds}, self_hosted = ${stats.selfHosted},
          stood_in = ${stats.stoodIn},
          job_spans = ${JSON.stringify(stats.spans)}::text::jsonb
        WHERE repo = ${repo} AND run_id = ${runId} AND run_attempt = (SELECT max(run_attempt) FROM factory.ci_runs WHERE repo = ${repo} AND run_id = ${runId})`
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
          const row = z.object({ loop: z.enum(LOOP_NAMES), last_pass_at: z.date() }).safeParse(raw)
          return row.success ? [[row.data.loop, row.data.last_pass_at] as const] : []
        }),
      )
    },

    async recordPass(name, at) {
      await tx`
        INSERT INTO factory.loop_passes (loop, last_pass_at) VALUES (${name}, ${at})
        ON CONFLICT (loop) DO UPDATE SET last_pass_at = GREATEST(factory.loop_passes.last_pass_at, EXCLUDED.last_pass_at)`
    },

    async recordFinding(row) {
      await tx`
        INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, signal_id, figure, direction)
        VALUES (${row.issue}, ${row.loop}, ${row.repo}, ${row.class}, ${row.key}, ${row.filedAt}, ${row.signal}, ${row.figure}, ${row.direction ?? null})
        ON CONFLICT (issue_id, key) DO NOTHING`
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
