import { type ProjectShipping, shippingOf } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { repoTextOf } from '../kernel/project-of.ts'
import { boundedRead } from './bounded.ts'
import { readDeployLog, releasesIn } from './deploy-log.ts'
import { isRelease } from './landing-rules.ts'
import { shippedSince } from './ship-split.ts'

/**
 * How each project that is no work repo tests and releases (`shippingOf`), from its stored file and the last seven days:
 * the shipped Issues, the CI ledger (its minutes and release runs), this server's `deploys.log` and the slot costs of its
 * full check, else its fast one.
 */

const TIMEOUT_MS = 10_000
const WEEK_MS = 7 * 24 * 3_600_000

const ProjectRow = z.object({
  name: z.string(),
  repo: z.string(),
  batch_changes: z.coerce.number().nullable(),
  batch_after: z.string().nullable(),
  cadence: z.string().nullable(),
  mode: z.string().nullable(),
  full_check: z.string().nullable(),
  fast_check: z.string().nullable(),
  no_batch: z.string().nullable(),
  no_cadence: z.string().nullable(),
})
const CiRow = z.object({ repo: z.string(), minutes: z.coerce.number() })
const ReleaseRow = z.object({
  repo: z.string(),
  workflow_file: z.string().nullable(),
  event: z.string(),
  conclusion: z.string(),
  released: z.boolean().nullable(),
  runs: z.coerce.number(),
})
const CheckRow = z.object({ repo: z.string(), target: z.string(), median_ms: z.coerce.number() })

/** The last word of a check command names its step: `<project> check`. */
const targetOf = (command: string): string => command.split(' ').at(-1) ?? command

export async function readShipping(
  sql: SQL,
  options: {
    now: Date
    repo?: string | undefined
    /** the repo this server deploys itself, and where its `deploys.log` is; absent: no releases from it */
    self?: { repo: string; dataDir: string } | undefined
  },
): Promise<ProjectShipping[]> {
  const since = new Date(options.now.getTime() - WEEK_MS)
  const only = options.repo ?? null
  const [shipped, deploys, stored] = await Promise.all([
    shippedSince(sql, since),
    options.self ? readDeployLog(options.self.dataDir) : '',
    boundedRead(sql, TIMEOUT_MS, async (tx) => {
      const projects: unknown[] = await tx`
        SELECT name, repo,
          CASE WHEN jsonb_typeof(project->'batch') = 'object' THEN coalesce(project->'batch'->>'changes', '10') END AS batch_changes,
          CASE WHEN jsonb_typeof(project->'batch') = 'object' THEN coalesce(project->'batch'->>'after', '60m') END AS batch_after,
          project->'deploy'->>'cadence' AS cadence,
          project->'deploy'->>'mode' AS mode,
          project->'checks'->>'full' AS full_check,
          project->'checks'->>'fast' AS fast_check,
          project->'shipping'->>'noBatch' AS no_batch,
          project->'shipping'->>'noCadence' AS no_cadence
        FROM factory.planning_projects
        WHERE source = 'file' AND coalesce(project->>'work', 'false') <> 'true' AND (${only}::text IS NULL OR name = ${only})
        ORDER BY name`
      const ci: unknown[] = await tx`
        SELECT repo, coalesce(sum(job_minutes), 0)::float8 AS minutes FROM factory.ci_runs
        WHERE queued_at >= ${since} AND queued_at < ${options.now} GROUP BY 1`
      // the releases `LandingFigures.releases` counts for a project with no timer
      const releases: unknown[] = await tx`
        SELECT repo, workflow_file, event, conclusion, released, count(*) AS runs FROM factory.ci_runs
        WHERE finished_at >= ${since} AND finished_at < ${options.now} GROUP BY 1, 2, 3, 4, 5`
      const checks: unknown[] = await tx`
        SELECT rtrim(repo, '/') AS repo, regexp_replace(name, '^.* ', '') AS target,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS median_ms
        FROM factory.step_costs
        WHERE repo IS NOT NULL AND at >= ${since} AND at < ${options.now} AND exit_code = 0
        GROUP BY 1, 2`
      return {
        projects: projects.map((raw) => ProjectRow.parse(raw)),
        ci: ci.map((raw) => CiRow.parse(raw)),
        checks: checks.map((raw) => CheckRow.parse(raw)),
        releases: releases.map((raw) => ReleaseRow.parse(raw)),
      }
    }),
  ])
  const changes = Map.groupBy(
    shipped.filter((issue) => issue.at <= options.now),
    (issue) => issue.repo,
  )
  const ciMinutes = new Map(stored.ci.map((row) => [row.repo, row.minutes]))
  const medians = new Map(stored.checks.map((row) => [`${row.repo} ${row.target}`, row.median_ms / 60_000]))
  const released = new Map<string, number>()
  for (const row of stored.releases)
    if (isRelease(row)) released.set(row.repo, (released.get(row.repo) ?? 0) + row.runs)
  if (options.self) {
    const own = releasesIn(deploys, { from: since, to: options.now }).length
    released.set(options.self.repo, (released.get(options.self.repo) ?? 0) + own)
  }
  return stored.projects.map((project) => {
    // the slot costs name the checkout's path (two may share a directory name); an Issue and the CI ledger `repoTextOf`
    const median = (command: string) => medians.get(`${project.repo.replace(/\/+$/, '')} ${targetOf(command)}`)
    const text = repoTextOf(project)
    return shippingOf({
      repo: project.name,
      batch:
        project.batch_changes === null || project.batch_after === null
          ? null
          : { changes: project.batch_changes, after: project.batch_after },
      cadence: project.cadence,
      deployMode: project.mode ?? 'none',
      noBatch: project.no_batch,
      noCadence: project.no_cadence,
      shipped: changes.get(text)?.length ?? 0,
      ciMinutes: ciMinutes.get(text) ?? 0,
      releases: released.get(text) ?? 0,
      checkMinutes:
        median(project.full_check ?? 'make check') ?? median(project.fast_check ?? 'make check-fast') ?? null,
    })
  })
}
