#!/usr/bin/env bun
/**
 * The default branch's CI run, on a push: does it need the nine-job gate, or does a green run already stand for this
 * tree? `.github/workflows/ci.yml`'s job `proven` runs this; the matrix runs when it names no run.
 *
 * A merged pull request's head was proven by its own run, and `factory land` merges only a head that contains master.
 * So when the pushed commit has exactly the tree of that head, the head's green `pull_request` run is the gate for it,
 * and the run stays a `success` of `ci.yml` for every reader (`redRun`, `ciStateOf`, `pollChecks`) with one
 * job of a few seconds instead of nine. It stands only when
 *   - the commit has exactly one merged pull request (no pull request: a direct push),
 *   - the commit's tree equals the tree of that pull request's head (never "close enough"),
 *   - the head contains the commit's first parent (the head was proven on top of what master was),
 *   - the head has a completed `success` `pull_request` run of this workflow, or, where it has no judged run of its own,
 *     the newest judged `pull_request` run of this repo on another commit of the same tree is a `success` (a land on
 *     the tree proof of NL83 merges a head whose own run never finishes),
 *   - master's last judged run of this workflow (this run excluded) is a success: on a red master the full gate runs,
 *     so the fix is proven on master and every red check gets its green.
 * Any doubt, a lookup that failed included, runs the full gate. The script never fails the run: it prints the run it
 * stands on to `$GITHUB_OUTPUT` as `run=<id>` (empty: run the matrix) and the reason to the job summary.
 *
 * `bun scripts/ci-proven.ts` reads GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_REF_NAME, GITHUB_RUN_ID and gh's token.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { type BranchRun, redRun } from '../packages/contract/src/landing.ts'

const WORKFLOW = 'ci.yml'

export interface Run extends BranchRun {
  id: number
  event?: string
}

export interface TreeRun extends Run {
  headSha: string
  tree: string
}

export interface PullRef {
  number: number
  headSha: string
  /** the pull request's merge commit, null while open */
  mergeSha: string | null
  merged: boolean
}

export interface ProvenPorts {
  /** the ref's runs of this workflow, newest first, the current run excluded; null when they cannot be read */
  branchRuns(): Run[] | null
  /** the pull requests GitHub associates with a commit; null when they cannot be read */
  pullsOf(sha: string): PullRef[] | null
  /** tree and parents of a commit; null when it cannot be read */
  commit(sha: string): { tree: string; parents: string[] } | null
  /** whether `head` has `ancestor` in its history; null when it cannot be read */
  contains(head: string, ancestor: string): boolean | null
  /** the workflow's runs on a commit, newest first; null when they cannot be read */
  runsOn(sha: string): Run[] | null
  /** the workflow's newest completed `pull_request` runs of this repo's own branches, newest first; null when they cannot be read */
  pullRuns(): TreeRun[] | null
}

/** A cancelled or skipped run judged nothing. */
const judged = (run: Run): boolean =>
  run.status === 'completed' && run.conclusion !== 'cancelled' && run.conclusion !== 'skipped'

export type Verdict = { stands: true; run: Run; head: string; pull: number } | { stands: false; reason: string }

const full = (reason: string): Verdict => ({ stands: false, reason })

/** Whether a green run of the head's pull request stands for the pushed commit `sha`. The first doubt wins: the full gate. */
export function judge({ ports, sha }: { ports: ProvenPorts; sha: string }): Verdict {
  try {
    return weigh({ ports, sha })
  } catch (error) {
    return full(`a lookup failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function weigh({ ports, sha }: { ports: ProvenPorts; sha: string }): Verdict {
  const master = ports.branchRuns()
  if (master === null) return full("the branch's runs cannot be read")
  const red = redRun(master)
  if (red)
    return full(
      `the branch's last judged run is ${red.conclusion ?? 'not green'} (${red.url ?? 'no url'}): the fix runs the full gate`,
    )

  const pulls = ports.pullsOf(sha)
  if (pulls === null) return full('the pull requests of the commit cannot be read')
  const merged = pulls.filter((pull) => pull.merged && pull.mergeSha === sha)
  if (merged.length === 0) return full('no merged pull request has this commit as its merge commit (a direct push)')
  if (merged.length > 1) return full(`${merged.length} pull requests claim this commit`)
  const pull = merged[0] as PullRef

  const commit = ports.commit(sha)
  if (commit === null) return full('the commit cannot be read')
  const head = ports.commit(pull.headSha)
  if (head === null) return full(`the head ${pull.headSha} of #${pull.number} cannot be read`)
  if (commit.tree !== head.tree) return full(`the tree of the commit is not the tree of the head of #${pull.number}`)

  const parent = commit.parents[0]
  if (parent === undefined) return full('the commit has no parent')
  const contained = ports.contains(pull.headSha, parent)
  if (contained === null) return full("the head's history cannot be compared")
  if (!contained) return full(`the head of #${pull.number} does not contain the commit's first parent`)

  const runs = ports.runsOn(pull.headSha)
  if (runs === null) return full("the head's runs cannot be read")
  const own = runs.filter((run) => run.event === 'pull_request' && judged(run))
  const green = own.find((run) => run.conclusion === 'success')
  if (green) return { stands: true, run: green, head: pull.headSha, pull: pull.number }
  if (own.length > 0) return full(`the head of #${pull.number} has no green pull_request run`)

  const recent = ports.pullRuns()
  if (recent === null) return full('the pull_request runs of the workflow cannot be read')
  const same = recent.find((run) => run.tree === commit.tree && judged(run))
  if (same?.conclusion !== 'success')
    return full(
      `the head of #${pull.number} has no green pull_request run, and ${same ? 'the last run on its tree is not green' : 'no run has its tree'}`,
    )
  return { stands: true, run: same, head: same.headSha, pull: pull.number }
}

/** The text of the job summary and the `run` output for a verdict. */
export function report(verdict: Verdict): { output: string; summary: string } {
  if (!verdict.stands) return { output: 'run=\n', summary: `Full gate: ${verdict.reason}.\n` }
  const url = verdict.run.url ?? `run ${verdict.run.id}`
  return {
    output: `run=${verdict.run.id}\n`,
    summary: `Stands for #${verdict.pull} on the green run of \`${verdict.head}\`: the trees are identical. ${url}\n`,
  }
}

/** Above any answer asked for here: Node's default ends at 1 MiB, and 100 full runs are more (ENOBUFS, status 0, half a JSON). */
const GH_BUFFER = 32 * 1024 * 1024

/** null: gh answered with a failure. A spawn that failed throws, so the summary names the cause. */
function gh(args: string[]): unknown {
  const out = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: GH_BUFFER, env: process.env })
  if (out.error) throw out.error
  if (out.status !== 0) return null
  try {
    return JSON.parse(out.stdout)
  } catch {
    return null
  }
}

const RUN_FIELDS = 'databaseId,status,conclusion,url,event'

/** The fields of `ApiRun` alone: a whole run is about 12 KB, most of it the two repository objects. */
const PULL_RUN_FIELDS = `{workflow_runs: [.workflow_runs[] | {id, event, status, conclusion, html_url, head_sha,
  head_commit: (.head_commit | if . then {tree_id} else null end),
  head_repository: (.head_repository | if . then {full_name} else null end)}]}`

interface ListedRun {
  databaseId: number
  status: string
  conclusion: string
  url: string
  event: string
}

interface ApiRun {
  id: number
  event: string
  status: string
  conclusion: string
  html_url: string
  head_sha: string
  head_commit: { tree_id: string } | null
  head_repository: { full_name: string } | null
}

const asRuns = (listed: unknown): Run[] | null =>
  Array.isArray(listed) ? (listed as ListedRun[]).map(({ databaseId, ...rest }) => ({ id: databaseId, ...rest })) : null

export function ghPorts({ repo, ref, runId }: { repo: string; ref: string; runId: number }): ProvenPorts {
  return {
    branchRuns: () => {
      const runs = asRuns(
        gh([
          'run',
          'list',
          '--repo',
          repo,
          '--workflow',
          WORKFLOW,
          '--branch',
          ref,
          '--event',
          'push',
          '--limit',
          '30',
          '--json',
          RUN_FIELDS,
        ]),
      )
      return runs?.filter((run) => run.id !== runId) ?? null
    },
    pullsOf: (sha) => {
      const pulls = gh(['api', `repos/${repo}/commits/${sha}/pulls`])
      if (!Array.isArray(pulls)) return null
      return pulls.map(
        (pull: {
          number: number
          head: { sha: string }
          merge_commit_sha: string | null
          merged_at: string | null
        }) => ({
          number: pull.number,
          headSha: pull.head.sha,
          mergeSha: pull.merge_commit_sha,
          merged: pull.merged_at !== null,
        }),
      )
    },
    commit: (sha) => {
      const found = gh(['api', `repos/${repo}/commits/${sha}`]) as {
        commit?: { tree?: { sha?: string } }
        parents?: { sha: string }[]
      } | null
      const tree = found?.commit?.tree?.sha
      return tree && found?.parents ? { tree, parents: found.parents.map((parent) => parent.sha) } : null
    },
    contains: (head, ancestor) => {
      const found = gh(['api', `repos/${repo}/compare/${ancestor}...${head}`]) as { status?: string } | null
      return found?.status ? found.status === 'ahead' || found.status === 'identical' : null
    },
    pullRuns: () => {
      const found = gh([
        'api',
        `repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=pull_request&status=completed&per_page=100`,
        '--jq',
        PULL_RUN_FIELDS,
      ]) as { workflow_runs?: ApiRun[] } | null
      if (!Array.isArray(found?.workflow_runs)) return null
      return found.workflow_runs
        .filter((run) => run.head_repository?.full_name === repo && run.head_commit)
        .map((run) => ({
          id: run.id,
          event: run.event,
          status: run.status,
          conclusion: run.conclusion,
          url: run.html_url,
          headSha: run.head_sha,
          tree: run.head_commit?.tree_id ?? '',
        }))
    },
    runsOn: (sha) =>
      asRuns(
        gh([
          'run',
          'list',
          '--repo',
          repo,
          '--workflow',
          WORKFLOW,
          '--commit',
          sha,
          '--limit',
          '30',
          '--json',
          RUN_FIELDS,
        ]),
      ),
  }
}

if (import.meta.main) {
  const { GITHUB_SHA: sha, GITHUB_REPOSITORY: repo, GITHUB_REF_NAME: ref, GITHUB_RUN_ID: runId } = process.env
  const verdict: Verdict =
    sha && repo && ref && runId
      ? judge({ ports: ghPorts({ repo, ref, runId: Number(runId) }), sha })
      : full('the run environment is incomplete')
  const { output, summary } = report(verdict)
  process.stdout.write(summary)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
}
