import type { SQL } from 'bun'
import * as z from 'zod'
import targetsFile from '../../../../config/ci-targets.json' with { type: 'json' }
import { CI_TARGET_HOURS, type CiRepoFigure } from '../kernel/ci-target.ts'
import { boundedRead } from './bounded.ts'
import { newestAttempt } from './ci-attempts.ts'
import { readCi } from './ci-window.ts'
import { isWorkRepo, type OpenProject } from './work.ts'

/** What the CI target wake and the Throughput Manager's packet read, from the stored runs; no work repo. Read-only SQL. */

const TIMEOUT_MS = 5_000
const HOUR_MS = 3_600_000
const TOP_JOBS = 3

const Minutes = z.number().positive()
const Targets = z.strictObject({
  /** the target of all repos together */
  all: Minutes,
  /** of a repo with none of its own: too few changes when the targets were taken, or new since */
  unmeasured: Minutes,
  repos: z.record(z.string(), Minutes),
})
const TARGETS = Targets.parse(targetsFile)

export const CI_TARGET_ALL = TARGETS.all

export interface CiTargetFigures {
  /** every repo with a run in the window */
  repos: CiRepoFigure[]
  /** runner minutes per landed change of all of them together; null: none landed */
  all: number | null
}

const since = (now: Date): Date => new Date(now.getTime() - CI_TARGET_HOURS * HOUR_MS)

export async function readCiTargetFigures(sql: SQL, now: Date, open: readonly OpenProject[]): Promise<CiTargetFigures> {
  const ci = await readCi(sql, { now, from: since(now), to: now, before: 0, open })
  const repos = ci.repos.flatMap(({ repo, windows }) => {
    const [window] = windows
    if (!window || window.runs === 0 || isWorkRepo(repo, open)) return []
    return [
      {
        repo,
        changes: window.shipped,
        runnerMinutes: window.runnerMinutes,
        perChange: window.minutesPerShipped,
        target: TARGETS.repos[repo] ?? TARGETS.unmeasured,
      },
    ]
  })
  const changes = repos.reduce((sum, r) => sum + r.changes, 0)
  const minutes = repos.reduce((sum, r) => sum + r.runnerMinutes, 0)
  return { repos, all: changes > 0 ? minutes / changes : null }
}

const Job = z.object({ name: z.string(), minutes: z.coerce.number(), runs: z.coerce.number() })
const Count = z.object({ runs: z.coerce.number() })

export interface CiTargetJobs {
  /** the most expensive jobs by runner minutes */
  jobs: z.infer<typeof Job>[]
  /** runs that ended without green: they landed nothing */
  landedNothing: number
}

export async function readCiTargetJobs(sql: SQL, now: Date, repo: string): Promise<CiTargetJobs> {
  const from = since(now)
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const jobs: unknown[] = await tx`
      SELECT job->>'name' AS name, sum((job->>'minutes')::float8) AS minutes, count(DISTINCT run_id) AS runs
      FROM factory.ci_runs CROSS JOIN LATERAL jsonb_array_elements(jobs) AS job
      WHERE repo = ${repo} AND finished_at >= ${from} AND queued_at >= ${from} AND finished_at <= ${now}
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${TOP_JOBS}`
    const [none]: unknown[] = await tx`
      SELECT count(*) AS runs FROM factory.ci_runs
      WHERE repo = ${repo} AND finished_at >= ${from} AND queued_at >= ${from} AND finished_at <= ${now}
        AND conclusion <> 'success' AND ${tx.unsafe(newestAttempt('ci_runs'))}`
    return { jobs: jobs.map((raw) => Job.parse(raw)), landedNothing: Count.parse(none).runs }
  })
}
