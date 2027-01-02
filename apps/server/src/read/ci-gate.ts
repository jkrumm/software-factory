import { isBatchRun } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { CiFact, CiWeek } from '../domains/improve/throughput.ts'
import { newestAttempt } from './ci-attempts.ts'
import { percentile } from './stats.ts'

/** How a project's changes answer to CI: whether it ships by push, and the workflow files its project.yaml names. */
export interface CiSpec {
  push: boolean
  workflow: string
  /** the workflow of its batch runs; absent: no `batch` */
  batch?: string
}

const Row = z.object({
  repo: z.string(),
  workflow: z.string(),
  title: z.string(),
  event: z.string(),
  recent: z.boolean(),
  minutes: z.coerce.number(),
  wait_minutes: z.coerce.number().nullable(),
  slowest_job: z.string().nullable(),
  slowest_job_minutes: z.coerce.number().nullable(),
})
type Row = z.infer<typeof Row>

/** The median to 0.1; 0 for a week with no value, which no rule reads (a finding needs runs in both weeks). */
const median = (values: readonly number[]): number => Math.round((percentile(values, 0.5) ?? 0) * 10) / 10

function weekOf(rows: readonly Row[]): CiWeek {
  const jobs = Map.groupBy(
    rows.filter((r) => r.slowest_job !== null && r.slowest_job_minutes !== null),
    (r) => r.slowest_job as string,
  )
  const usual = [...jobs].toSorted(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))[0]
  const waits = rows.flatMap((r) => (r.wait_minutes === null ? [] : [r.wait_minutes]))
  return {
    runs: rows.length,
    minutes: median(rows.map((r) => r.minutes)),
    waitMinutes: waits.length === 0 ? null : median(waits),
    slowestJob: usual
      ? { name: usual[0], minutes: median(usual[1].map((r) => r.slowest_job_minutes as number)) }
      : null,
  }
}

/**
 * The green runs of each followed project in `[from, to)`, per workflow file, and in `[beforeFrom, from)` when asked: the
 * push runs of every workflow where the project ships by push, else the pull request runs of its CI workflow; never both.
 * Where it has a `batch`, its batch runs too, which GitHub files as started by hand.
 * A run that stood in for a head's green run (its matrix skipped) is left out.
 */
export async function readCiGate(
  tx: SQL,
  options: { from: Date; to: Date; beforeFrom: Date | null; projects: ReadonlyMap<string, CiSpec> },
): Promise<CiFact[]> {
  const { from, to, beforeFrom, projects } = options
  if (projects.size === 0) return []
  const raw: unknown[] = await tx`
    SELECT repo, workflow_file AS workflow, workflow AS title, event, finished_at >= ${from} AS recent,
      extract(epoch FROM finished_at - started_at)::float8 / 60 AS minutes,
      runner_wait_seconds::float8 / 60 AS wait_minutes, slowest_job, slowest_job_minutes
    FROM factory.ci_runs
    WHERE finished_at >= ${beforeFrom ?? from} AND finished_at < ${to} AND conclusion = 'success'
      AND NOT coalesce(stood_in, false) AND workflow_file IS NOT NULL AND event IN ('push', 'pull_request', 'workflow_dispatch')
      AND repo = ANY(${tx.array([...projects.keys()], 'TEXT')}) AND ${tx.unsafe(newestAttempt('ci_runs'))}`
  const byRepo = Map.groupBy(
    raw.map((row) => Row.parse(row)),
    (r) => r.repo,
  )
  return [...byRepo].flatMap(([project, rows]) => {
    const spec = projects.get(project)
    if (!spec) return []
    const event = spec.push ? ('push' as const) : ('pull_request' as const)
    const own = rows.filter((r) => r.event === event)
    // a pull request project's CI is the file it names: the files that ran cannot say which other one would be it
    const workflows = Map.groupBy(
      own.filter((r) => spec.push || r.workflow === spec.workflow),
      (r) => r.workflow,
    )
    const { batch } = spec
    const batched =
      batch === undefined
        ? []
        : rows.filter((r) => r.workflow === batch && r.event === 'workflow_dispatch' && isBatchRun(batch, r))
    const factOf = (workflow: string, on: CiFact['event'], runs: readonly Row[]): CiFact => ({
      project,
      workflow,
      event: on,
      now: weekOf(runs.filter((r) => r.recent)),
      before: beforeFrom === null ? null : weekOf(runs.filter((r) => !r.recent)),
    })
    return [
      ...[...workflows].map(([workflow, runs]) => factOf(workflow, event, runs)),
      ...(batch !== undefined && batched.length > 0 ? [factOf(batch, 'batch', batched)] : []),
    ]
  })
}
