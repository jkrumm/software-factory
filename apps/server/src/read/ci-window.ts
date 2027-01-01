import {
  CI_WINDOW_DEFAULT_HOURS,
  type CiModel,
  type CiWindowFigures,
  FULL_CI_WORKFLOW,
  namesFullRun,
  whenWords,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { CI_LEDGER_KEEP_DAYS } from '../kernel/ci-retention.ts'
import { boundedRead } from './bounded.ts'
import { newestAttempt } from './ci-attempts.ts'
import { greenBasis, greenRunsOf, isPr } from './ci-green.ts'
import { shippedSince } from './ship-split.ts'
import { isWorkRepo, type OpenProject } from './work.ts'

/**
 * CI by window and repo from the ledger (`factory.ci_runs`), beside the same hours of earlier days: GitHub is never asked. A
 * run counts in the window it was created in, as GitHub's own `created` filter does. Its number, event and job minutes are
 * its newest attempt's; every failed attempt counts as red (`ci-attempts.ts`).
 */

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

const num = z.coerce.number()
const Run = z.object({
  repo: z.string(),
  run_id: num,
  event: z.string(),
  head_branch: z.string().nullable(),
  head_sha: z.string(),
  tested_sha: z.string(),
  workflow: z.string(),
  workflow_file: z.string().nullable(),
  conclusion: z.string(),
  created_at: z.date(),
  minutes: num,
  newest: z.boolean(),
  job_minutes: num.nullable(),
  has_minutes: z.boolean(),
  stood_in: z.boolean(),
  slowest_job: z.string().nullable(),
  slowest_job_minutes: num.nullable(),
})
type Run = z.infer<typeof Run>

const Stored = z.object({ repo: z.string(), through: z.date(), first: z.date() })

interface Window {
  from: Date
  to: Date
}

const RED = new Set(['failure', 'timed_out'])
const round = (value: number): number => Math.round(value * 10) / 10

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return round(
    sorted.length % 2 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2,
  )
}

/** `counts`: the runs a green time is read from, by default the pull request runs. */
function greenPrOf(runs: readonly Run[], counts: (run: Run) => boolean): CiWindowFigures['greenPr'] {
  const green = greenRunsOf(runs.filter(counts))
  const slowest = green.toSorted((a, b) => b.minutes - a.minutes)[0]
  const jobs = new Map<string, number[]>()
  for (const run of green)
    if (run.slowest_job !== null && run.slowest_job_minutes !== null)
      jobs.set(run.slowest_job, [...(jobs.get(run.slowest_job) ?? []), run.slowest_job_minutes])
  const usual = [...jobs].toSorted(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))[0]
  return {
    runs: green.length,
    medianMinutes: median(green.map((run) => run.minutes)),
    slowest: slowest
      ? {
          runId: slowest.run_id,
          minutes: round(slowest.minutes),
          job: slowest.slowest_job,
          jobMinutes: slowest.slowest_job_minutes === null ? null : round(slowest.slowest_job_minutes),
        }
      : null,
    usualSlowestJob: usual ? { name: usual[0], runs: usual[1].length, medianMinutes: median(usual[1]) ?? 0 } : null,
  }
}

function figuresOf(
  window: Window,
  runs: readonly Run[],
  shipped: number,
  counts: (run: Run) => boolean,
): CiWindowFigures {
  const own = runs.filter((run) => run.created_at >= window.from && run.created_at < window.to)
  const counted = own.filter((run) => run.newest)
  const failed = own.filter((run) => RED.has(run.conclusion))
  const minutes = own.reduce((sum, run) => sum + (run.job_minutes ?? 0), 0)
  return {
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    runs: counted.length,
    red: failed.length,
    cancelled: counted.filter((run) => run.conclusion === 'cancelled').length,
    prRuns: counted.filter((run) => isPr(run.event)).length,
    prRed: failed.filter((run) => isPr(run.event)).length,
    runnerMinutes: round(minutes),
    runsWithoutJobs: counted.filter((run) => !run.has_minutes).length,
    shipped,
    minutesPerShipped: shipped > 0 ? round(minutes / shipped) : null,
    greenPr: greenPrOf(own, counts),
  }
}

/** The full runs created in the window, newest first: the commit each tested, never the tip GitHub files it under. */
function batchesOf(window: Window, runs: readonly Run[]): NonNullable<CiModel['repos'][number]['batches']> {
  return runs
    .filter(
      (run) =>
        run.newest &&
        (run.workflow_file === FULL_CI_WORKFLOW || namesFullRun(run.workflow)) &&
        run.created_at >= window.from &&
        run.created_at < window.to,
    )
    .toSorted((a, b) => b.created_at.getTime() - a.created_at.getTime())
    .map((run) => ({
      sha: run.tested_sha,
      runId: run.run_id,
      startedAt: run.created_at.toISOString(),
      minutes: round(run.minutes),
      conclusion: run.conclusion,
    }))
}

const withBatches = (batches: ReturnType<typeof batchesOf>) => (batches.length > 0 ? { batches } : {})

export interface CiInput {
  now: Date
  from?: Date | undefined
  to?: Date | undefined
  before: number
  repo?: string | undefined
  /** null: the caller hears every repo's name; else only these projects' */
  open: readonly OpenProject[] | null
  /** the row a repo's runs and ships are counted under; default: its own */
  group?: ((repo: string) => string) | undefined
  /** a repo with no pull request run in these windows takes `greenPr` from its push runs (`ci-green.ts`) */
  pushWherePrless?: boolean | undefined
}

/** The asked window, then the same hours `before` times earlier, in steps of whole days so two never overlap. */
function windowsOf(from: Date, to: Date, before: number): Window[] {
  const step = Math.max(1, Math.ceil((to.getTime() - from.getTime()) / DAY_MS)) * DAY_MS
  return Array.from({ length: before + 1 }, (_, k) => ({
    from: new Date(from.getTime() - k * step),
    to: new Date(to.getTime() - k * step),
  }))
}

export async function readCi(sql: SQL, input: CiInput): Promise<CiModel> {
  const to = input.to ?? input.now
  const from = input.from ?? new Date(to.getTime() - CI_WINDOW_DEFAULT_HOURS * HOUR_MS)
  const windows = windowsOf(from, to, input.before)
  const first = (windows.at(-1) as Window).from
  const [shipped, ledger] = await Promise.all([
    shippedSince(sql, first),
    boundedRead(sql, 5_000, async (tx) => {
      const runs: unknown[] = await tx`
        SELECT repo, run_id, event, head_branch, head_sha,
          coalesce(tested_sha, head_sha) AS tested_sha, workflow, workflow_file, conclusion,
          -- a rerun's row is queued when it was rerun: the run was created with its first attempt
          coalesce((SELECT f.queued_at FROM factory.ci_runs f
            WHERE f.repo = ci_runs.repo AND f.run_id = ci_runs.run_id AND f.run_attempt = 1), queued_at) AS created_at,
          extract(epoch FROM finished_at - started_at)::float8 / 60 AS minutes, ${tx.unsafe(newestAttempt('ci_runs'))} AS newest,
          job_minutes, job_minutes IS NOT NULL AS has_minutes, coalesce(stood_in, false) AS stood_in, slowest_job, slowest_job_minutes
        FROM factory.ci_runs
        WHERE finished_at >= ${first} AND queued_at >= ${first}`
      const stored: unknown[] = await tx`
        SELECT repo, max(finished_at) AS through, min(finished_at) AS first FROM factory.ci_runs GROUP BY repo`
      return { runs: runs.map((raw) => Run.parse(raw)), stored: stored.map((raw) => Stored.parse(raw)) }
    }),
  ])
  const heard = (repo: string) =>
    (input.repo === undefined || repo === input.repo) && (input.open === null || !isWorkRepo(repo, input.open))
  const group = input.group ?? ((repo: string) => repo)
  // chosen per repo, before repos are grouped into one row
  const basis = input.pushWherePrless
    ? new Set([...Map.groupBy(ledger.runs, (run) => run.repo).values()].flatMap((own) => greenBasis(own)))
    : null
  const counts = (run: Run): boolean => basis?.has(run) ?? isPr(run.event)
  const byRepo = Map.groupBy(
    ledger.runs.filter((run) => heard(run.repo)),
    (run) => group(run.repo),
  )
  const through = new Map(
    ledger.stored
      .toSorted((a, b) => a.through.getTime() - b.through.getTime())
      .map((row) => [group(row.repo), row.through]),
  )
  const repos = [...byRepo]
    .map(([repo, runs]) => ({
      repo,
      ...withBatches(batchesOf({ from, to }, runs)),
      storedThrough: (through.get(repo) as Date).toISOString(),
      windows: windows.map((window) =>
        figuresOf(
          window,
          runs,
          shipped.filter((issue) => group(issue.repo) === repo && issue.at >= window.from && issue.at < window.to)
            .length,
          counts,
        ),
      ),
    }))
    .toSorted(
      (a, b) => (b.windows[0]?.runnerMinutes ?? 0) - (a.windows[0]?.runnerMinutes ?? 0) || a.repo.localeCompare(b.repo),
    )
  return { from: from.toISOString(), to: to.toISOString(), repos, notes: notesOf(input, windows, repos, ledger.stored) }
}

function notesOf(
  input: CiInput,
  windows: readonly Window[],
  repos: CiModel['repos'],
  stored: readonly z.infer<typeof Stored>[],
): string[] {
  const all = repos.flatMap((repo) => repo.windows)
  const unread = all.reduce((sum, window) => sum + window.runsWithoutJobs, 0)
  const unnamed = all.some((window) => window.greenPr.slowest !== null && window.greenPr.slowest.job === null)
  const earliest = stored.reduce<Date | null>((min, row) => (min === null || row.first < min ? row.first : min), null)
  const oldest = (windows.at(-1) as Window).from
  return [
    'stored runs, read from GitHub about every 15 minutes: a run still going is not in them, and no list of runs is to be fetched to add one',
    ...(repos.length === 0
      ? [
          input.repo === undefined
            ? 'no run is stored for these windows'
            : `no run of ${input.repo} is stored for these windows`,
        ]
      : []),
    ...(unread > 0
      ? [`the job minutes of ${unread} run(s) are not stored (not read yet, or GitHub no longer shows them)`]
      : []),
    ...(unnamed ? ['the longest job of some runs is not stored'] : []),
    ...(earliest === null || oldest < earliest
      ? [
          `nothing older than ${earliest ? whenWords(earliest) : 'the first pass'} is stored (runs are kept ${CI_LEDGER_KEEP_DAYS} days)`,
        ]
      : []),
  ]
}
