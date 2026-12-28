import * as z from 'zod'
import type { FixedEvidence, FixRefs } from '../../domains/leads/fixed.ts'
import type { FixedBefore } from '../../domains/leads/ports.ts'
import { conclusionVerdict } from '../../kernel/checks.ts'
import { reportLine } from '../../kernel/telemetry.ts'
import { commitChecks } from './commit-checks.ts'
import { githubReader, type GithubReaderOptions } from './reader.ts'

/** A lead's start never waits longer than this on the lookups; what was proven by then is told. */
const BUDGET_MS = 30_000
/** completed runs of the failed run's workflow read back, and how many of them may have their jobs read */
const RUNS_ASKED = 20
const RUNS_JUDGED = 4

const Repository = z.looseObject({ default_branch: z.string() })
const Run = z.looseObject({
  id: z.number().int(),
  workflow_id: z.number().int(),
  head_branch: z.string().nullable(),
  head_sha: z.string(),
  conclusion: z.string().nullable(),
})
const Runs = z.looseObject({ workflow_runs: z.array(Run) })
const Jobs = z.looseObject({ jobs: z.array(z.looseObject({ name: z.string(), conclusion: z.string().nullable() })) })
const Pull = z.looseObject({
  merged_at: z.string().nullable(),
  merge_commit_sha: z.string().nullable(),
  base: z.looseObject({ ref: z.string() }),
})
/** a full page may hide a red job: no answer */
const JOBS_PAGE = 100

export type FixedBeforeOptions = Omit<GithubReaderOptions, 'locate'> & {
  log?: (line: string) => void
  now?: () => number
}

/**
 * Looks up what a finding's text names, in the repo's own `origin` only. A read that fails proves nothing and is logged:
 * the lead starts as it would without it.
 */
export function githubFixedBefore(options: FixedBeforeOptions): FixedBefore {
  const { api, read, readOrThrow, asResult, slugOf } = githubReader(options)
  const commits = commitChecks({ api, read: readOrThrow })
  const log = options.log ?? ((line: string) => reportLine('warn', line, 'leads.fixed_before_unread'))
  const now = options.now ?? Date.now

  return {
    async look(repo: string, refs: FixRefs): Promise<readonly FixedEvidence[]> {
      if (refs.runs.length + refs.pulls.length + refs.commits.length === 0) return []
      const found: FixedEvidence[] = []
      const slug = await slugOf(repo)
      if (!slug.ok) {
        log(`fixed-before: ${slug.error.detail}`)
        return found
      }
      const base = `${api}/repos/${slug.value}`
      const deadline = now() + BUDGET_MS
      /** null: not answered, or out of time */
      async function ask<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
        if (now() >= deadline) return null
        const answer = await read(`${base}${path}`, schema)
        if (answer.ok) return answer.value
        // a number that is no pull request (an Issue's) answers 404: nothing to say
        if (!answer.error.detail.startsWith('github 404'))
          log(`fixed-before: ${slug.ok ? slug.value : ''} ${answer.error.detail}`)
        return null
      }
      const repository = await ask('', Repository)
      if (!repository) return found
      const branch = repository.default_branch

      /** The newest later run of the failed one's workflow in which every failed job has a verdict, when it is green. */
      async function greenAfter(id: number): Promise<FixedEvidence | null> {
        const failed = await ask(`/actions/runs/${id}`, Run)
        if (!failed || failed.head_branch !== branch || conclusionVerdict(failed.conclusion) !== 'red') return null
        const jobsOf = async (run: number) => {
          const listed = await ask(`/actions/runs/${run}/jobs?filter=latest&per_page=${JOBS_PAGE}`, Jobs)
          return listed && listed.jobs.length < JOBS_PAGE ? listed.jobs : null
        }
        const red = (await jobsOf(id))?.filter((job) => conclusionVerdict(job.conclusion) === 'red')
        if (!red || red.length === 0) return null
        const listed = await ask(
          `/actions/workflows/${failed.workflow_id}/runs?branch=${encodeURIComponent(branch)}&status=completed&per_page=${RUNS_ASKED}`,
          Runs,
        )
        // GitHub lists the newest run first; a run id grows with time
        const later = (listed?.workflow_runs ?? []).filter((run) => run.id > id).slice(0, RUNS_JUDGED)
        for (const run of later) {
          const jobs = await jobsOf(run.id)
          if (!jobs) return null
          const verdicts = red.map(({ name }) =>
            conclusionVerdict(jobs.find((job) => job.name === name)?.conclusion ?? null),
          )
          if (verdicts.includes('red')) return null
          if (!verdicts.every((verdict) => verdict === 'green')) continue
          return {
            kind: 'green',
            failedUrl: `https://github.com/${slug.ok ? slug.value : ''}/actions/runs/${id}`,
            greenUrl: `https://github.com/${slug.ok ? slug.value : ''}/actions/runs/${run.id}`,
            branch,
            sha: run.head_sha,
          }
        }
        return null
      }

      for (const run of refs.runs) {
        if (run.slug.toLowerCase() !== slug.value.toLowerCase()) continue
        const green = await greenAfter(run.id)
        if (green) found.push(green)
      }
      for (const number of refs.pulls) {
        const pull = await ask(`/pulls/${number}`, Pull)
        if (pull?.merged_at && pull.merge_commit_sha && pull.base.ref === branch)
          found.push({ kind: 'pull', number, branch, sha: pull.merge_commit_sha })
      }
      for (const sha of refs.commits) {
        if (now() >= deadline) break
        // a sha this repo does not have answers 404
        const held = await asResult(() => commits.atOrAfter(slug.value, branch, sha))
        if (held.ok && held.value) found.push({ kind: 'commit', branch, sha })
        else if (!held.ok && !held.error.detail.startsWith('github 404'))
          log(`fixed-before: ${slug.value} ${held.error.detail}`)
      }
      return found
    },
  }
}
