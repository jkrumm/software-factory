import { CAUSE_CI_WORKFLOW, CAUSE_JOB, causeRunOf, COMMIT_SHA, STATIC_CHECKS } from '@software-factory/contract'
import * as z from 'zod'
import { type CauseForge, type CauseRun, isMigration, type RedJob } from '../../domains/quality/cause.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import { githubCiReds, type GithubCiOptions } from '../selfwatch/github.ts'
import { comparedFiles, dispatchWorkflow, githubBatch } from './batch.ts'
import { githubReader } from './reader.ts'

const RUNS_READ = 100
/** The steps of the cause workflow whose end says what is red. */
const STATIC_STEP = 'static checks'
const TEST_STEPS: readonly { step: string; runs: (file: string) => boolean }[] = [
  { step: 'unit tests', runs: (file) => !file.startsWith('tests/') },
  { step: 'scenarios', runs: (file) => file.startsWith('tests/') && !file.includes('.e2e.') },
  { step: 'browser tests', runs: (file) => file.includes('.e2e.') },
]

const Runs = z.looseObject({
  workflow_runs: z.array(
    z.looseObject({
      id: z.number().int(),
      event: z.string(),
      display_title: z.string().nullish(),
      status: z.string().nullish(),
      conclusion: z.string().nullish(),
    }),
  ),
})
const Jobs = z.looseObject({
  jobs: z.array(
    z.looseObject({
      id: z.number().int(),
      name: z.string(),
      conclusion: z.string().nullish(),
      steps: z.array(z.looseObject({ name: z.string(), conclusion: z.string().nullish() })).nullish(),
    }),
  ),
})
const Pulls = z.array(
  z.looseObject({
    number: z.number().int(),
    merged_at: z.string().nullish(),
    head: z.looseObject({ ref: z.string() }),
  }),
)
/** A lead's branch, `factory/<issue>-<attempt>`. */
const LEAD_BRANCH = /^factory\/(\d+)-\d+$/

/** The runs of the cause workflow and what a red batch run names, as GitHub has them. */
export function githubCause(options: GithubCiOptions): CauseForge {
  const { api, read } = githubReader(options)
  const batch = githubBatch(options)
  const reds = githubCiReds(options)
  const filesOf = comparedFiles(options)

  return {
    look: (repo, workflow) => batch.look(repo, workflow),
    inert: (slug, change, paths) => batch.inert(slug, change, paths),

    async redJobs(repo, runId, attempt) {
      const jobs = await reds.failedJobs(repo, runId, attempt)
      if (!jobs.ok) return jobs
      const red: RedJob[] = []
      for (const job of jobs.value) {
        const tests = await reds.failedTests(repo, job.id)
        // a log GitHub no longer has names no test
        if (!tests.ok && tests.error.kind !== 'gone') return tests
        red.push({ name: job.name, files: tests.ok ? tests.value.map((test) => test.file) : [] })
      }
      const unfinished = await reds.unfinishedJobs(repo, runId, attempt)
      if (!unfinished.ok) return unfinished
      // whatever its log names, what it did not reach is not run again: it names no file
      for (const job of unfinished.value) red.push({ name: job.name, files: [] })
      return ok(red)
    },

    async causeRuns(slug) {
      const listed = await read(
        `${api}/repos/${slug}/actions/workflows/${CAUSE_CI_WORKFLOW}/runs?per_page=${RUNS_READ}`,
        Runs,
      )
      // a repo without the workflow has no run of it: the start then says so
      if (!listed.ok) return listed.error.detail === 'github 404' ? ok([]) : listed
      const runs: CauseRun[] = listed.value.workflow_runs.flatMap((run) => {
        const of = run.event === 'workflow_dispatch' ? causeRunOf(run.display_title) : null
        return of ? [{ id: run.id, ...of, done: run.status === 'completed', conclusion: run.conclusion ?? null }] : []
      })
      return ok(runs)
    },

    async redOf(repo, slug, run) {
      if (run.conclusion === 'success') return ok([])
      const listed = await read(`${api}/repos/${slug}/actions/runs/${run.id}/jobs?filter=latest`, Jobs)
      if (!listed.ok) return listed
      const job = listed.value.jobs.find((candidate) => candidate.name === CAUSE_JOB)
      if (job?.conclusion !== 'failure') return ok(null)
      const failed = (step: string) => job.steps?.some((s) => s.name === step && s.conclusion === 'failure') ?? false
      const red = failed(STATIC_STEP) ? [STATIC_CHECKS] : []
      const steps = TEST_STEPS.filter(({ step }) => failed(step))
      if (steps.length === 0) return ok(red.length > 0 ? red : null)
      const tests = await reds.failedTests(repo, job.id)
      if (!tests.ok) return tests.error.kind === 'gone' ? ok(null) : tests
      const files = tests.value.map((test) => test.file.replace(/^\.\//, ''))
      // a red step that names no file of its own says nothing of the files it was to run
      if (!steps.every(({ runs }) => files.some(runs))) return ok(null)
      return ok([...new Set([...red, ...files])])
    },

    async startCause({ slug, branch, sha, batch, targets }) {
      if (!COMMIT_SHA.test(sha) || !COMMIT_SHA.test(batch)) return err(portError('refused', 'not a whole commit id'))
      return dispatchWorkflow(options, {
        slug,
        workflow: CAUSE_CI_WORKFLOW,
        ref: branch,
        inputs: { sha, batch, files: targets.join(' ') },
      })
    },

    async changeOf(slug, sha, before) {
      const pulls = await read(`${api}/repos/${slug}/commits/${sha}/pulls`, Pulls)
      if (!pulls.ok) return pulls
      const pull = pulls.value.find((candidate) => candidate.merged_at) ?? pulls.value[0]
      const issue = LEAD_BRANCH.exec(pull?.head.ref ?? '')?.[1]
      const files = await filesOf(slug, { before, after: sha })
      if (!files.ok) return files
      return ok({
        sha,
        pull: pull?.number ?? null,
        issue: issue ? Number(issue) : null,
        migration: files.value === null || files.value.some(isMigration),
      })
    },
  }
}
