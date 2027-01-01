import { batchListQuery, COMMIT_SHA, isBatchRun, isPlanFolderOnly, testedShaOf } from '@software-factory/contract'
import * as z from 'zod'
import type { BatchForge, FullRun, LandedChange } from '../../domains/quality/batch.ts'
import type { JudgeForge } from '../quality/batch-judge.ts'
import { err, ok, type PortError, portError, type Result } from '../../kernel/result.ts'
import { githubHeaders, rateLimited } from './checks.ts'
import { githubReader, type GithubReaderOptions } from './reader.ts'

const RUNS_READ = 50
const CHANGES_READ = 100
/** GitHub names at most this many files of a comparison: a longer list is not whole. */
const MAX_COMPARED_FILES = 300
const START_TIMEOUT_MS = 15_000
const MAX_PROBLEM_CHARS = 200

const Repository = z.looseObject({ default_branch: z.string().min(1) })
const Runs = z.looseObject({
  workflow_runs: z.array(
    z.looseObject({
      id: z.number().int(),
      run_attempt: z.number().int().nullish(),
      event: z.string(),
      head_sha: z.string(),
      created_at: z.coerce.date().optional(),
      display_title: z.string().nullish(),
      status: z.string().nullish(),
      conclusion: z.string().nullish(),
      updated_at: z.string().nullish(),
    }),
  ),
})
const Activity = z.array(
  z.looseObject({ before: z.string(), after: z.string(), timestamp: z.string(), activity_type: z.string() }),
)
const LANDINGS = new Set(['push', 'force_push', 'pr_merge', 'merge_queue_merge'])
const Compared = z.looseObject({
  files: z.array(z.looseObject({ filename: z.string(), previous_filename: z.string().optional() })).default([]),
})
const Status = z.looseObject({ status: z.string() })
const Refused = z.looseObject({ message: z.string() })

/** The files between two commits; null where GitHub's list is not whole. */
export function comparedFiles(options: GithubReaderOptions) {
  const { api, read } = githubReader(options)
  return async (
    slug: string,
    { before, after }: { before: string; after: string },
  ): Promise<Result<string[] | null, PortError>> => {
    const compared = await read(`${api}/repos/${slug}/compare/${before}...${after}`, Compared)
    if (!compared.ok) return compared
    const { files } = compared.value
    // a moved file counts where it was and where it is
    const names = files.flatMap((file) => [file.filename, ...(file.previous_filename ? [file.previous_filename] : [])])
    return ok(files.length < MAX_COMPARED_FILES ? names : null)
  }
}

/** The full runs and landings of a repo as GitHub has them, and the one write: the start of a run (`workflow_dispatch`). */
export function githubBatch(options: GithubReaderOptions): BatchForge & JudgeForge {
  const { api, slugOf, read } = githubReader(options)
  const filesOf = comparedFiles(options)

  return {
    async look(repo, workflow) {
      const slug = await slugOf(repo)
      if (!slug.ok) return slug
      const base = `${api}/repos/${slug.value}`
      const repository = await read(base, Repository)
      if (!repository.ok) return repository
      const branch = repository.value.default_branch
      const listed = await read(
        `${base}/actions/workflows/${workflow}/runs?per_page=${RUNS_READ}${batchListQuery(workflow)}`,
        Runs,
      )
      if (!listed.ok) return err({ ...listed.error, detail: `${workflow}: ${listed.error.detail}` })
      // GitHub lists the newest push first, one entry per push or merge, however many commits it brought
      const landed = await read(
        `${base}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=${CHANGES_READ}`,
        Activity,
      )
      if (!landed.ok) return err({ ...landed.error, detail: `landings: ${landed.error.detail}` })
      const own = listed.value.workflow_runs.filter((run) =>
        isBatchRun(workflow, { event: run.event, title: run.display_title }),
      )
      const runs: FullRun[] = own.map((run) => ({
        id: run.id,
        attempt: run.run_attempt ?? 1,
        sha: testedShaOf(run),
        ...(run.created_at ? { at: run.created_at } : {}),
        done: run.status === 'completed',
        conclusion: run.conclusion ?? null,
        endedAt: run.status === 'completed' && run.updated_at ? new Date(run.updated_at) : null,
      }))
      const changes: LandedChange[] = landed.value
        .filter((entry) => LANDINGS.has(entry.activity_type))
        .map(({ before, after, timestamp }) => ({ before, after, at: new Date(timestamp) }))
      return ok({ slug: slug.value, branch, runs, changes })
    },

    async inert(slug, change, paths) {
      const files = await filesOf(slug, change)
      if (!files.ok) return files
      if (files.value === null) return ok(false)
      if (isPlanFolderOnly(files.value)) return ok(true)
      const globs = paths.map((path) => new Bun.Glob(path))
      return ok(globs.length > 0 && !files.value.some((file) => globs.some((glob) => glob.match(file))))
    },

    async holds(slug: string, later: string, sha: string) {
      const compared = await read(
        `${api}/repos/${slug}/compare/${encodeURIComponent(sha)}...${encodeURIComponent(later)}?per_page=1`,
        Status,
      )
      if (!compared.ok) return compared
      return ok(compared.value.status === 'ahead' || compared.value.status === 'identical')
    },

    async start({ slug, branch, sha, workflow, inputs }) {
      if (!COMMIT_SHA.test(sha)) return err(portError('refused', 'not a whole commit id'))
      return dispatchWorkflow(options, { slug, workflow, ref: branch, inputs: { ...inputs, sha } })
    },
  }
}

/** Starts one workflow by hand (`workflow_dispatch`); `refused` where GitHub says no, a missing workflow included. */
export async function dispatchWorkflow(
  options: Pick<GithubReaderOptions, 'token' | 'apiUrl' | 'fetch'>,
  input: { slug: string; workflow: string; ref: string; inputs: Record<string, string> },
): Promise<Result<void, PortError>> {
  const { api } = githubReader(options)
  const doFetch = options.fetch ?? fetch
  let response: Response
  try {
    response = await doFetch(`${api}/repos/${input.slug}/actions/workflows/${input.workflow}/dispatches`, {
      method: 'POST',
      headers: { ...githubHeaders(options.token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: input.ref, inputs: input.inputs }),
      signal: AbortSignal.timeout(START_TIMEOUT_MS),
    })
  } catch (error) {
    const late = error instanceof Error && error.name === 'TimeoutError'
    return err(portError(late ? 'timeout' : 'unreadable', 'github did not answer the start'))
  }
  if (response.ok) return ok(undefined)
  const said = Refused.safeParse(await response.json().catch(() => undefined))
  const words = said.success ? `: ${said.data.message.slice(0, MAX_PROBLEM_CHARS)}` : ''
  const kind = rateLimited(response) ? 'timeout' : response.status >= 500 ? 'unreadable' : 'refused'
  return err(portError(kind, `github ${response.status} on the start${words}`))
}
