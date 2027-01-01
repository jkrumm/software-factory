import {
  GREEN_READS,
  METHOD_FIELDS,
  mergedAtHead,
  readsAfterFailedMerge,
  type CiReading,
  allowedMethod,
  ciWorkflowAmong,
  nextGreens,
  probeGuard,
  readChecks,
  type NamedRun,
  redRunOnBase,
  baseRunWorkflows,
  redRunWords,
  batchListArgs,
  batchWorkflowOf,
  isBatchRun,
  batchRedLater,
  FULL_RUNS_LISTED,
  neverRan,
  runIdIn,
  type RunJob,
  workflowsAt,
} from '@software-factory/contract'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pause, stopping, throwIfStopping, unlessStopped } from '../../../kernel/pass-stop.ts'
import { EXIT_TIMEOUT, childEnv, withStderr } from '../../process.ts'
import { MAX_EVIDENCE_LINES } from '../../../domains/hygiene/hygiene-model.ts'
import { exec, gitTry, type Tools } from '../git.ts'

/** The branch every landing bump uses: one name, so a leftover of a pass that was cut short is found and closed by the next. */
const BUMP_BRANCH = 'factory/hygiene-deps'
const GIT_TIMEOUT_MS = 90_000
const GH_TIMEOUT_MS = 60_000
const MAKE_TIMEOUT_MS = 10 * 60_000
/** How long the pass waits for the repo's merge window before it asks again at the next pass (the window's own limit is 90 min). */
const WINDOW_WAIT_MS = 30 * 60_000
const WINDOW_GRACE_MS = 60_000
/** How long the lock's child gets to end once the window is let go: before it is signalled, and at a stop at all. */
const RELEASE_WAIT_MS = 10_000
const STOP_RELEASE_WAIT_MS = 2_000

/**
 * How long the pass looks at the pull request's CI: a run that has not started, one that has not finished (`maxMs`), and the
 * time its checks only queue for a runner (`queueMs`, not counted in `maxMs`).
 */
export interface CiWait {
  everyMs: number
  noChecksMs: number
  maxMs: number
  queueMs: number
}
const CI_WAIT: CiWait = { everyMs: 30_000, noChecksMs: 3 * 60_000, maxMs: 45 * 60_000, queueMs: 60 * 60_000 }

/** A check row as `gh pr checks --json name,bucket,state` lists it. */
interface CheckState {
  name?: string
  bucket?: string
  state?: string
}

/** Whether what is left only waits for a runner: a check is queued and none is running (`factory land` reads it the same way). */
const onlyQueued = (rows: readonly CheckState[]): boolean => {
  const open = rows.filter((row) => row.bucket === 'pending')
  return open.some((row) => row.state === 'QUEUED') && !open.some((row) => row.state === 'IN_PROGRESS')
}

const tailOf = (text: string, lines = MAX_EVIDENCE_LINES): string[] =>
  text
    .split('\n')
    .map((line) => line.trim().slice(0, 240))
    .filter(Boolean)
    .slice(-lines)

/** What the pass found out about a bump it had committed: it merged, or why it did not, and whether asking again later can help. */
export type Landed =
  | { kind: 'merged'; number: number; method: string; sha: string }
  | { kind: 'deferred'; detail: string }
  | { kind: 'failed'; detail: string; output?: string[] }

/**
 * The merge method the repo allows (`allowedMethod`: squash, else rebase, else merge) as the flag gh takes. Undefined when gh
 * cannot read the repo (not signed in, not a GitHub remote): the caller does not start what it cannot land.
 */
export async function mergeMethod(tools: Tools, cwd: string): Promise<string | undefined> {
  const read = await exec([tools.gh, 'repo', 'view', '--json', METHOD_FIELDS], GH_TIMEOUT_MS, cwd).catch(
    () => undefined,
  )
  if (read?.exitCode !== 0) return undefined
  try {
    const method = allowedMethod(JSON.parse(read.stdout) as Record<string, unknown>)
    return method && `--${method}`
  } catch {
    return undefined
  }
}

/**
 * Holds the project's merge window (`factory merge-lock`, the one lock a lead's merge also takes) while `use` runs: a child
 * that prints "held" once it has the lock and then waits on its stdin, so the lock is let go when this process closes the
 * pipe, kills the child or dies. Undefined when the window was not free within `WINDOW_WAIT_MS`.
 */
async function inWindow<T>(tools: Tools, project: string, cwd: string, use: () => Promise<T>): Promise<T | undefined> {
  if (!tools.mergeLock.length) return undefined
  const proc = Bun.spawn([...tools.mergeLock, '--project', project, '--', 'sh', '-c', 'echo held; exec cat'], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'ignore',
    env: childEnv({ FACTORY_MERGE_LOCK_WAIT_MS: String(WINDOW_WAIT_MS) }),
    cwd,
  })
  const reader = proc.stdout.getReader()
  let holding = false
  let timer: Timer | undefined
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), WINDOW_WAIT_MS + WINDOW_GRACE_MS)
  })
  const held = (async () => {
    let seen = ''
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return false
      seen += new TextDecoder().decode(chunk.value)
      if (seen.includes('held')) return true
    }
  })()
  try {
    const outcome = await unlessStopped(Promise.race([held, deadline]))
    if (outcome !== true) return undefined
    holding = true
    return await use()
  } finally {
    clearTimeout(timer)
    try {
      void proc.stdin.end()
    } catch {
      // already closed
    }
    // A child that holds the window ends with its stdin. One still waiting in line never reads it: at a stop it is signalled at once.
    if (stopping() && !holding) proc.kill('SIGTERM')
    let kill: Timer | undefined
    const late = new Promise<'late'>((resolve) => {
      kill = setTimeout(() => resolve('late'), stopping() ? STOP_RELEASE_WAIT_MS : RELEASE_WAIT_MS)
    })
    if ((await Promise.race([proc.exited, late])) === 'late') proc.kill('SIGTERM')
    clearTimeout(kill)
    await reader.cancel().catch(() => {})
  }
}

/** `gh pr checks` as one word: its exit code says pending or failing, its JSON says which, so the JSON is what is read. */
async function checksOf(tools: Tools, cwd: string, number: number): Promise<{ reading: CiReading; queued: boolean }> {
  const read = await exec(
    [tools.gh, 'pr', 'checks', String(number), '--json', 'name,bucket,state'],
    GH_TIMEOUT_MS,
    cwd,
  ).catch(() => undefined)
  let rows: CheckState[] = []
  try {
    const parsed: unknown = JSON.parse(read?.stdout ?? '')
    if (Array.isArray(parsed)) rows = parsed as typeof rows
  } catch {
    return { reading: { state: 'none', failed: [] }, queued: false }
  }
  return { reading: readChecks(rows), queued: onlyQueued(rows) }
}

async function waitForCi(tools: Tools, cwd: string, number: number, wait: CiWait): Promise<CiReading | 'timeout'> {
  const started = Date.now()
  let greens = 0
  // the time the checks spent only queued for a runner, as the poll before each gap read it
  let queuedMs = 0
  let queued = false
  let polledAt = started
  for (;;) {
    const read = await checksOf(tools, cwd, number)
    // a read the stop ended says nothing about the run
    throwIfStopping()
    const now = Date.now()
    if (queued) queuedMs += now - polledAt
    polledAt = now
    queued = read.queued
    const checks = read.reading
    if (checks.state === 'red') return checks
    greens = nextGreens(greens, checks)
    if (greens >= GREEN_READS) return checks
    const elapsed = now - started
    if (checks.state === 'none' && elapsed >= wait.noChecksMs) return { state: 'none', failed: [] }
    if (elapsed - queuedMs >= wait.maxMs || queuedMs >= wait.queueMs) return 'timeout'
    await pause(wait.everyMs)
  }
}

/**
 * The guard of the merge window: the repo's own `make merge-guard` where it has one (`make -n` says so for any Makefile name
 * and any `include`; a Makefile that is broken refuses, never reads as no guard), else the branch contains master and master's
 * last judged CI run is not red (the rule `factory land` and `make merge-guard` read).
 */
async function guard(tools: Tools, cwd: string, base: string, ciWorkflow: string): Promise<string[] | undefined> {
  const probe = await exec(withStderr(['env', 'LC_ALL=C', tools.make, '-n', 'merge-guard']), GIT_TIMEOUT_MS, cwd).catch(
    () => undefined,
  )
  const declared = probe ? probeGuard({ exitCode: probe.exitCode, output: probe.stdout }) : 'broken'
  if (declared === 'broken') return ['make -n merge-guard failed, so whether the repo has a merge guard is unknown']
  // the file name the project states, or the one workflow of a repo that holds no ci.yml, as `factory land` reads it
  const held = await readdir(join(cwd, '.github', 'workflows')).catch(() => [])
  const workflow = ciWorkflowAmong(held, ciWorkflow)
  if (declared === 'has') {
    const run = await exec(
      withStderr(['env', `MERGE_GUARD_BASE=${base}`, `MERGE_GUARD_WORKFLOW=${workflow}`, tools.make, 'merge-guard']),
      MAKE_TIMEOUT_MS,
      cwd,
    )
    return run.exitCode === 0 ? undefined : tailOf(run.stdout)
  }
  const contains = await exec([tools.git, 'merge-base', '--is-ancestor', `origin/${base}`, 'HEAD'], GIT_TIMEOUT_MS, cwd)
  if (contains.exitCode !== 0) return [`the branch does not contain origin/${base}`]
  const live = await workflowsAt(`origin/${base}`, async (args) => {
    const ran = await exec([tools.git, ...args], GIT_TIMEOUT_MS, cwd)
    return ran.exitCode === 0 ? ran.stdout : null
  })
  if ('unreadable' in live) return [`the workflow files of ${base} could not be read`]
  // a repo with a batch is judged by its batch workflow; one without a project.yaml on the base has none
  const project = await exec([tools.git, 'show', `origin/${base}:project.yaml`], GIT_TIMEOUT_MS, cwd)
  const batch = project.exitCode === 0 ? batchWorkflowOf(project.stdout) : undefined
  for (const read of baseRunWorkflows(live.texts, workflow, base, batch)) {
    // the batch's full run refuses only once its red streak is past the grace (`batchRed`)
    const graced = batch !== undefined && read === batch
    const limit = String(graced ? FULL_RUNS_LISTED : 10)
    const narrowed = graced ? batchListArgs(batch) : []
    const named = read ? ['--workflow', read] : []
    const list = [tools.gh, 'run', 'list', '--branch', base, ...narrowed, ...named, '--limit', limit]
    const fields = `status,conclusion,url,workflowName${graced ? ',event,displayTitle,updatedAt' : ''}`
    const runs = await exec([...list, '--json', fields], GH_TIMEOUT_MS, cwd).catch(() => undefined)
    if (runs?.exitCode !== 0) return [`the runs of ${base} could not be read`]
    try {
      const jobsOf = async (id: string) => {
        const viewed = await exec([tools.gh, 'run', 'view', id, '--json', 'jobs'], GH_TIMEOUT_MS, cwd).catch(
          () => undefined,
        )
        return viewed?.exitCode === 0 ? ((JSON.parse(viewed.stdout) as { jobs?: RunJob[] }).jobs ?? null) : null
      }
      type Listed = NamedRun & { event?: string; displayTitle?: string; updatedAt?: string }
      const listed = JSON.parse(runs.stdout) as Listed[]
      let red: NamedRun | undefined
      if (graced) {
        const own = listed.filter((run) => isBatchRun(batch, { event: run.event, title: run.displayTitle }))
        const found = await batchRedLater(own, Date.now(), async (run) => {
          const id = runIdIn(run.url)
          return id !== undefined && neverRan(await jobsOf(id)) ? 'skip' : 'red'
        })
        red = found?.past ? found.red : undefined
      } else {
        red = await redRunOnBase({ runs: listed, liveNames: live.names, jobsOf })
      }
      if (red) return [`${base}'s ${redRunWords(red, read)}`]
    } catch {
      return [`the runs of ${base} could not be read`]
    }
  }
  return undefined
}

/**
 * Whether a failed `gh pr merge` merged all the same (GitHub can answer 5xx after the merge went through), by the rule
 * `factory land` reads. An unreadable pull request is no proof.
 */
async function mergedAnyway(input: {
  tools: Tools
  cwd: string
  number: number
  head: string
  said: string
  everyMs: number
}): Promise<boolean> {
  const { tools, cwd, number } = input
  for (let polls = 1; polls <= readsAfterFailedMerge(input.said); polls++) {
    if (polls > 1) await pause(input.everyMs)
    const read = await exec(
      [tools.gh, 'pr', 'view', String(number), '--json', 'state,headRefOid'],
      GH_TIMEOUT_MS,
      cwd,
    ).catch(() => undefined)
    // a read the stop ended says nothing about the merge, and must not close the pull request
    throwIfStopping()
    if (read?.exitCode !== 0) continue
    try {
      if (mergedAtHead(JSON.parse(read.stdout) as { state?: string; headRefOid?: string }, input.head)) return true
    } catch {
      // not readable: read again, or the refusal stands
    }
  }
  return false
}

async function abandon(tools: Tools, cwd: string, number: number | undefined, why: string): Promise<void> {
  if (number !== undefined) {
    await exec(
      [tools.gh, 'pr', 'close', String(number), '--delete-branch', '--comment', why],
      GH_TIMEOUT_MS,
      cwd,
    ).catch(() => {})
  } else {
    await exec([tools.git, 'push', '-q', 'origin', `:refs/heads/${BUMP_BRANCH}`], GIT_TIMEOUT_MS, cwd).catch(() => {})
  }
}

/**
 * Lands a committed bump the way a lead lands a change, in one pass with no state carried over: it takes the repo's merge
 * window, brings the commit onto the default branch's tip (a rebase that conflicts is not forced: the next pass bumps again),
 * pushes the branch `BUMP_BRANCH`, opens the pull request, waits for its CI, runs the guard and merges by the method the repo
 * allows. Whatever stops it closes the pull request and deletes the branch, so a lead who gets the finding starts clean and
 * a pass cut short leaves at most one branch, which the next pass closes. Nothing is deployed: like a pushed bump, it rides
 * the repo's next ship.
 */
export async function landByPullRequest(input: {
  tools: Tools
  cwd: string
  project: string
  base: string
  ciWorkflow: string
  method: string
  title: string
  body: string
  wait?: CiWait
}): Promise<Landed> {
  const { tools, cwd, base, method } = input
  const outcome = await inWindow(tools, input.project, cwd, async (): Promise<Landed> => {
    const fetched = await exec(withStderr([tools.git, 'fetch', '-q', 'origin']), GIT_TIMEOUT_MS, cwd)
    if (fetched.exitCode !== 0) return { kind: 'failed', detail: 'git fetch failed', output: tailOf(fetched.stdout) }
    const contains = await exec(
      [tools.git, 'merge-base', '--is-ancestor', `origin/${base}`, 'HEAD'],
      GIT_TIMEOUT_MS,
      cwd,
    )
    if (contains.exitCode !== 0) {
      const rebase = await exec(withStderr([tools.git, 'rebase', '-q', `origin/${base}`]), GIT_TIMEOUT_MS, cwd)
      if (rebase.exitCode !== 0) {
        await exec([tools.git, 'rebase', '--abort'], GIT_TIMEOUT_MS, cwd)
        return {
          kind: 'deferred',
          detail: `${base} moved and the bump no longer applies to it: bumped again at the next pass`,
        }
      }
    }
    // A branch a pass cut short left behind: its pull request is closed before the name is used again.
    const left = await exec(
      [tools.gh, 'pr', 'list', '--head', BUMP_BRANCH, '--state', 'open', '--json', 'number'],
      GH_TIMEOUT_MS,
      cwd,
    ).catch(() => undefined)
    try {
      for (const row of JSON.parse(left?.stdout ?? '[]') as { number: number }[]) {
        await abandon(tools, cwd, row.number, 'A newer bump replaces this one.')
      }
    } catch {
      // nothing readable: the push below replaces the branch
    }
    // the checked sha, not HEAD: a pre-push hook runs after git started and can commit onto the branch
    const head = (await gitTry(tools, cwd, ['rev-parse', 'HEAD']))?.trim()
    if (!head) return { kind: 'failed', detail: 'git rev-parse HEAD failed' }
    const push = await exec(
      withStderr([tools.git, 'push', '-q', '--force', 'origin', `${head}:refs/heads/${BUMP_BRANCH}`]),
      GIT_TIMEOUT_MS,
      cwd,
    )
    if (push.exitCode !== 0) {
      return {
        kind: 'failed',
        detail:
          push.exitCode === EXIT_TIMEOUT
            ? 'git push did not finish'
            : `git push of ${BUMP_BRANCH} was refused (exit ${push.exitCode})`,
        output: tailOf(push.stdout),
      }
    }
    const created = await exec(
      [tools.gh, 'pr', 'create', '--base', base, '--head', BUMP_BRANCH, '--title', input.title, '--body', input.body],
      GH_TIMEOUT_MS,
      cwd,
    ).catch(() => undefined)
    const number = Number(/\/pull\/(\d+)/.exec(created?.stdout ?? '')?.[1])
    if (created?.exitCode !== 0 || !Number.isInteger(number)) {
      await abandon(tools, cwd, undefined, '')
      return {
        kind: 'failed',
        detail: 'gh pr create did not open a pull request',
        output: tailOf(created?.stdout ?? ''),
      }
    }
    const stop = async (result: Landed, why: string): Promise<Landed> => {
      await abandon(tools, cwd, number, why)
      return result
    }

    const checks = await waitForCi(tools, cwd, number, input.wait ?? CI_WAIT)
    if (checks === 'timeout') {
      return stop(
        { kind: 'failed', detail: `CI of pull request #${number} did not finish` },
        'CI did not finish in time.',
      )
    }
    if (checks.state === 'none') {
      return stop({ kind: 'failed', detail: `no CI check appeared on pull request #${number}` }, 'No CI check ran.')
    }
    if (checks.state === 'red') {
      return stop(
        {
          kind: 'failed',
          detail: `CI of pull request #${number} is red with the bumps`,
          output: checks.failed.map((name) => `failed: ${name}`),
        },
        'CI is red with these bumps.',
      )
    }
    const refused = await guard(tools, cwd, base, input.ciWorkflow)
    if (refused) {
      return stop(
        { kind: 'deferred', detail: `the merge guard refused pull request #${number}: asked again at the next pass` },
        `The merge guard refused: ${refused[0] ?? 'see the pass'}`,
      )
    }
    const merge = await exec(
      withStderr([tools.gh, 'pr', 'merge', String(number), method, '--delete-branch']),
      GH_TIMEOUT_MS,
      cwd,
    )
    if (merge.exitCode !== 0) {
      const everyMs = (input.wait ?? CI_WAIT).everyMs
      if (!(await mergedAnyway({ tools, cwd, number, head, said: merge.stdout, everyMs }))) {
        return stop(
          {
            kind: 'failed',
            detail: `gh pr merge refused pull request #${number} (exit ${merge.exitCode})`,
            output: tailOf(merge.stdout),
          },
          'The merge was refused.',
        )
      }
      // the failed call may have left its `--delete-branch` undone
      await abandon(tools, cwd, undefined, '')
    }
    const sha = ((await gitTry(tools, cwd, ['rev-parse', '--short', head])) ?? '').trim()
    return { kind: 'merged', number, method: method.replace('--', ''), sha }
  })
  if (!outcome) {
    return {
      kind: 'deferred',
      detail: `the merge window of ${input.project} was not free in time: asked again at the next pass`,
    }
  }
  return outcome
}
