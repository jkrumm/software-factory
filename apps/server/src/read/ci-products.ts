import {
  CI_PRODUCT_JOB_DAYS,
  type CiModel,
  type CiProductJob,
  type CiProductRow,
  type CiProductsModel,
  type CiProductStep,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { MINI } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'
import { newestAttempt } from './ci-attempts.ts'
import { readCi } from './ci-window.ts'
import { percentile } from './stats.ts'
import { isWorkRepo, type OpenProject, REDACTED_REPO } from './work.ts'

/**
 * CI by product, read by Limits, by `read ci-products` and by the Throughput Manager's packet, so they never disagree. The
 * table's figures are `readCi`'s of the last 24 hours and the three days before; work repos stand as one row, which
 * opens nothing, as its job and step names are their words.
 */

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const BEFORE = 3
const MAX_LINES = 6

const median = (values: readonly number[]): number | null => {
  const found = percentile(values, 0.5)
  return found === null ? null : Math.round(found * 10) / 10
}

function ciProductRows(ci: CiModel): CiProductRow[] {
  return ci.repos
    .filter(({ windows }) => windows.some((w) => w.runs > 0))
    .map(({ repo, windows }) => {
      const [now, ...before] = windows as [CiModel['repos'][number]['windows'][number], ...typeof windows]
      const medianMinutes = now.greenPr.medianMinutes
      const usualMinutes = median(before.flatMap((w) => w.greenPr.medianMinutes ?? []))
      // a job's name is the repo's own word: the work repos' row says none
      const job = repo === REDACTED_REPO ? null : now.greenPr.usualSlowestJob
      return {
        repo,
        greenRuns: now.greenPr.runs,
        medianMinutes,
        usualMinutes,
        changeMinutes:
          medianMinutes === null || usualMinutes === null ? null : Math.round((medianMinutes - usualMinutes) * 10) / 10,
        runs: now.runs,
        red: now.red,
        minutesPerShipped: now.minutesPerShipped,
        slowestJob: job ? { name: job.name, minutes: job.medianMinutes } : null,
      }
    })
    .toSorted(
      (a, b) =>
        (b.changeMinutes ?? Number.NEGATIVE_INFINITY) - (a.changeMinutes ?? Number.NEGATIVE_INFINITY) ||
        (b.medianMinutes ?? -1) - (a.medianMinutes ?? -1) ||
        a.repo.localeCompare(b.repo),
    )
}

/** The product whose green run got slowest against the days before, else the longest one. */
function namedProduct(rows: readonly CiProductRow[]): string | null {
  const slower = rows.find((row) => (row.changeMinutes ?? 0) > 0)
  if (slower) return slower.repo
  const [longest] = rows
    .filter((row) => row.medianMinutes !== null)
    .toSorted((a, b) => (b.medianMinutes as number) - (a.medianMinutes as number))
  return longest?.repo ?? null
}

const JobRun = z.object({
  event: z.string(),
  at: z.date(),
  jobs: z.array(z.object({ name: z.string(), minutes: z.number() })),
})

/** The jobs of the repo's green runs, as `readCi` counts them: pull request runs where it has any, else all. */
async function jobsOf(tx: SQL, repo: string, now: Date): Promise<CiProductJob[]> {
  const from = new Date(now.getTime() - CI_PRODUCT_JOB_DAYS * DAY_MS)
  const raw: unknown[] = await tx`
    SELECT event, finished_at AS at, jobs FROM factory.ci_runs
    WHERE repo = ${repo} AND finished_at >= ${from} AND finished_at <= ${now} AND conclusion = 'success'
      AND NOT coalesce(stood_in, false) AND jobs IS NOT NULL AND ${tx.unsafe(newestAttempt('ci_runs'))}`
  const all = raw.map((row) => JobRun.parse(row))
  const pr = all.filter((run) => run.event === 'pull_request' || run.event === 'pull_request_target')
  const ran = (pr.length > 0 ? pr : all).flatMap((run) =>
    run.jobs.map((job) => ({ ...job, day: Math.floor((run.at.getTime() - from.getTime()) / DAY_MS) })),
  )
  return [...Map.groupBy(ran, (job) => job.name)]
    .map(([name, own]) => ({
      name,
      runs: own.length,
      medianMinutes: median(own.map((job) => job.minutes)) as number,
      days: Array.from({ length: CI_PRODUCT_JOB_DAYS }, (_, day) =>
        median(own.filter((job) => Math.min(job.day, CI_PRODUCT_JOB_DAYS - 1) === day).map((job) => job.minutes)),
      ),
    }))
    .toSorted((a, b) => b.medianMinutes - a.medianMinutes || a.name.localeCompare(b.name))
    .slice(0, MAX_LINES)
}

const StepRow = z.object({ step: z.string(), host: z.string(), minutes: z.coerce.number(), runs: z.coerce.number() })

/** The repo's test steps of green runs, each with its median time on each machine; those that took the most in all. */
async function stepsOf(tx: SQL, repo: string, now: Date): Promise<CiProductStep[]> {
  const raw: unknown[] = await tx`
    SELECT name AS step, coalesce(host, ${MINI}) AS host, count(*) AS runs,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) / 60000 AS minutes
    FROM factory.step_costs
    WHERE at >= ${new Date(now.getTime() - CI_PRODUCT_JOB_DAYS * DAY_MS)} AND at <= ${now} AND exit_code = 0
      AND split_part(name, ' ', 1) = ${repo}
    GROUP BY 1, 2`
  const rows = raw.map((row) => StepRow.parse(row))
  const total = (own: readonly z.infer<typeof StepRow>[]) => own.reduce((sum, row) => sum + row.minutes * row.runs, 0)
  return [...Map.groupBy(rows, (row) => row.step)]
    .toSorted(([a, x], [b, y]) => total(y) - total(x) || a.localeCompare(b))
    .slice(0, MAX_LINES)
    .map(([step, own]) => ({
      step,
      machines: own
        .map((row) => ({ host: row.host, medianMinutes: Math.round(row.minutes * 10) / 10, runs: row.runs }))
        .toSorted((a, b) => a.host.localeCompare(b.host)),
    }))
}

export async function readCiProducts(
  sql: SQL,
  input: { now: Date; open: readonly OpenProject[]; repo?: string | undefined },
): Promise<CiProductsModel> {
  const { now, open, repo } = input
  const from = new Date(now.getTime() - DAY_MS)
  const ci = await readCi(sql, {
    now,
    from,
    to: now,
    before: BEFORE,
    open: null,
    group: (own) => (isWorkRepo(own, open) ? REDACTED_REPO : own),
  })
  const rows = ciProductRows(ci)
  const asked = repo !== undefined && repo !== REDACTED_REPO && !isWorkRepo(repo, open) ? repo : null
  const detail =
    asked === null
      ? null
      : await boundedRead(sql, 5_000, async (tx) => ({
          repo: asked,
          jobs: await jobsOf(tx, asked, now),
          steps: await stepsOf(tx, asked, now),
        }))
  return { from: ci.from, to: ci.to, named: namedProduct(rows), rows, detail }
}
