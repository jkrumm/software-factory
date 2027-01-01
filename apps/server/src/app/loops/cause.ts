import { COMMIT_SHA, type SignalRequest, STATIC_CHECKS } from '@software-factory/contract'
import type { LoopFinding } from '../../domains/intake/model.ts'
import type { StoredProject } from '../../domains/planning/sync.ts'
import {
  type BatchVerdict,
  type CauseForge,
  type CauseRun,
  causeTargets,
  uncheckedJobs,
  culpritsOf,
  flakyWords,
  redWords,
  type VerdictStore,
} from '../../domains/quality/cause.ts'
import type { FullRun, LandedChange } from '../../domains/quality/batch.ts'
import type { Clock } from '../../kernel/clock.ts'
import { err, ok, type PortError, type Result } from '../../kernel/result.ts'
import type { UnitOfWork } from '../unit-of-work.ts'

/** After this long a red run is said red with what is known. */
const GIVE_UP_MS = 90 * 60_000
/** A start that failed, or whose run is still not listed, is asked again after this long. */
const RETRY_MS = 10 * 60_000
/** At most this many changes behind a red run are run again; a longer range starts at no green commit. */
const MAX_CHANGES = 30

export interface CauseDeps {
  uow: UnitOfWork<{ verdicts: VerdictStore }>
  clock: Clock
  cause: CauseForge
  /** files one Issue per flaky file unless one is open */
  file: (body: SignalRequest, finding: LoopFinding) => Promise<Result<unknown, PortError>>
  /** puts the verdict on the open Issues of the red checks: the incident is theirs, never a second one */
  note: (note: {
    slug: string
    sha: string
    jobs: readonly string[]
    words: string
  }) => Promise<Result<unknown, PortError>>
}

type Look = { slug: string; branch: string; runs: FullRun[]; changes: LandedChange[] }

/** The newest full run that judged its commit, where it is red, with the changes since the last green one. */
async function openRed(
  deps: CauseDeps,
  project: StoredProject,
  looked: Look,
): Promise<Result<string | null, PortError>> {
  const { slug, branch, runs, changes } = looked
  const red = runs.find((run) => run.done && ['success', 'failure', 'timed_out'].includes(run.conclusion ?? ''))
  if (!red || red.conclusion === 'success' || !COMMIT_SHA.test(red.sha)) return ok(null)
  const at = changes.findIndex((change) => change.after === red.sha)
  if (at === -1) return ok(null)
  const seen = await deps.uow.run(async ({ verdicts }) =>
    ok({ known: await verdicts.known(project.name, red.sha), flaky: await verdicts.flaky(project.name) }),
  )
  if (!seen.ok) return seen
  if (seen.value.known) return ok(null)

  const jobs = await deps.cause.redJobs(project.repo, red.id, red.attempt)
  if (!jobs.ok) return jobs
  const passed = new Set(runs.filter((run) => run.conclusion === 'success').map((run) => run.sha))
  const older = changes.slice(at)
  const green = older.findIndex(
    (change, i) => i > 0 && (passed.has(change.after) || seen.value.flaky.has(change.after)),
  )
  const since = green === -1 ? older : older.slice(0, green)
  const range: string[] = []
  for (const change of since.slice(1, MAX_CHANGES)) {
    const planOnly = await deps.cause.planOnly(slug, change)
    if (!planOnly.ok) return planOnly
    if (!planOnly.value) range.unshift(change.after)
  }

  const opened = await deps.uow.run(async ({ verdicts }) =>
    ok(
      await verdicts.open({
        repo: project.name,
        slug,
        sha: red.sha,
        branch,
        base: older[green]?.after ?? null,
        baseGreen: green !== -1 && since.length <= MAX_CHANGES,
        changes: [...range, red.sha],
        targets: causeTargets(jobs.value),
        redJobs: jobs.value.map((job) => job.name),
        unchecked: uncheckedJobs(jobs.value),
        openedAt: deps.clock.now(),
      }),
    ),
  )
  return opened.ok ? ok(`${project.name}: red ${red.sha.slice(0, 10)}`) : opened
}

async function fileFlaky(deps: CauseDeps, verdict: BatchVerdict, targets: readonly string[]) {
  for (const target of targets) {
    const what = target === STATIC_CHECKS ? 'the static checks' : target
    const filed = await deps.file(
      {
        from: `agent:${verdict.repo}`,
        kind: 'request',
        title: `Flaky: ${what}`,
        text: `${flakyWords([target])} Commit ${verdict.sha} of ${verdict.slug}. Make it pass or fail the same way every time.`,
        repo: verdict.repo,
        probe: false,
      },
      { loop: 'batch', class: 'flaky', subject: target, repeatWindowMs: 0 },
    )
    if (!filed.ok) return filed
  }
  return ok(undefined)
}

async function decide(
  deps: CauseDeps,
  verdict: BatchVerdict,
  decided: { verdict: 'flaky' | 'red'; words: string; flaky: readonly string[] },
): Promise<Result<string, PortError>> {
  // filed before the verdict is stored: after a crash between the two, the next pass finds the Issue open
  const filed = await fileFlaky(deps, verdict, decided.flaky)
  if (!filed.ok) return filed
  // noted before the verdict is stored: an undecided run is visited again, and the note's key makes a repeat safe
  if (decided.verdict === 'red') {
    const { slug, sha, redJobs } = verdict
    const noted = await deps.note({ slug, sha, jobs: redJobs, words: decided.words })
    if (!noted.ok) return noted
  }
  const stored = await deps.uow.run(async ({ verdicts }) =>
    ok(
      await verdicts.decide({
        repo: verdict.repo,
        sha: verdict.sha,
        verdict: decided.verdict,
        words: decided.words,
        at: deps.clock.now(),
      }),
    ),
  )
  if (!stored.ok) return stored
  return ok(`${verdict.repo}: ${verdict.sha.slice(0, 10)} is ${decided.verdict}`)
}

/** Starts the cause run of one commit unless it was just asked for; `refused`: this repo cannot run one. */
async function ask(
  deps: CauseDeps,
  verdict: BatchVerdict,
  sha: string,
  targets: readonly string[],
): Promise<Result<void, PortError>> {
  const at = deps.clock.now()
  const claimed = await deps.uow.run(async ({ verdicts }) =>
    ok(
      await verdicts.claimRun({
        repo: verdict.repo,
        batch: verdict.sha,
        sha,
        at,
        retryBefore: new Date(at.getTime() - RETRY_MS),
      }),
    ),
  )
  if (!claimed.ok) return claimed
  if (!claimed.value) return ok(undefined)
  const { slug, branch } = verdict
  return deps.cause.startCause({ slug, branch, sha, batch: verdict.sha, targets })
}

/** One red run without a verdict: the failed files on its own commit first, then on every change behind it. */
async function settle(
  deps: CauseDeps,
  project: StoredProject,
  verdict: BatchVerdict,
  runs: readonly CauseRun[],
): Promise<Result<string | null, PortError>> {
  const late = deps.clock.now().getTime() - verdict.openedAt.getTime() >= GIVE_UP_MS
  const unnamed = (why: string, flaky: readonly string[] = []) =>
    decide(deps, verdict, {
      verdict: 'red',
      words: redWords({ sha: verdict.sha, base: verdict.base, culprits: [], unnamed: why }),
      flaky,
    })
  const blind =
    verdict.unchecked.length > 0 ? `${verdict.unchecked.join(', ')} failed or did not finish without naming a test` : ''
  if (verdict.targets.length === 0)
    return unnamed(
      blind ? `${blind}, so it cannot be run again` : 'no job of it failed, so there is nothing to run again',
    )

  const runOf = (sha: string) => runs.find((run) => run.batch === verdict.sha && run.sha === sha)
  const again = runOf(verdict.sha)
  if (!again?.done) {
    if (late) return unnamed('the failed files did not run again in time')
    if (again) return ok(null)
    const asked = await ask(deps, verdict, verdict.sha, verdict.targets)
    if (asked.ok) return ok(null)
    return asked.error.kind === 'refused' ? unnamed(`no cause run could start (${asked.error.detail})`) : asked
  }
  const now = await deps.cause.redOf(project.repo, verdict.slug, again)
  if (!now.ok) return now
  if (now.value === null) return unnamed('the run of the failed files on the same commit did not say what is red')
  const still = verdict.targets.filter((target) => now.value?.includes(target))
  const flaky = verdict.targets.filter((target) => !still.includes(target))
  if (still.length === 0) {
    if (blind) return unnamed(`${blind}, so it cannot be run again`, flaky)
    return decide(deps, verdict, { verdict: 'flaky', words: flakyWords(flaky), flaky })
  }

  const red = new Map<string, readonly string[] | null>([[verdict.sha, still]])
  const missing: string[] = []
  for (const sha of verdict.changes.slice(0, -1)) {
    const run = runOf(sha)
    if (!run?.done) {
      missing.push(sha)
      continue
    }
    const found = await deps.cause.redOf(project.repo, verdict.slug, run)
    if (!found.ok) return found
    red.set(sha, found.value)
  }
  if (missing.length > 0 && !late) {
    for (const sha of missing.filter((candidate) => !runOf(candidate))) {
      const asked = await ask(deps, verdict, sha, still)
      if (!asked.ok) return asked
    }
    return ok(null)
  }

  const culprits = []
  for (const culprit of culpritsOf({ targets: still, changes: verdict.changes, baseGreen: verdict.baseGreen, red })) {
    const change = await deps.cause.changeOf(verdict.slug, culprit.sha)
    if (!change.ok) return change
    culprits.push({ ...change.value, targets: culprit.targets })
  }
  const why =
    missing.length > 0
      ? 'the runs of the changes did not finish in time'
      : 'no change since the last green run turns them red by itself'
  const words = redWords({ sha: verdict.sha, base: verdict.base, culprits, unnamed: why })
  const more = [words, ...(blind ? [`${blind}.`] : []), ...(flaky.length > 0 ? [flakyWords(flaky)] : [])]
  return decide(deps, verdict, {
    verdict: 'red',
    words: more.join(' '),
    flaky,
  })
}

/**
 * One repo: a new red full run is taken up, and every one without a verdict is moved on. An error stops none of the others
 * and hides no red: a reader takes an old undecided run as red (`commitChecks`).
 */
export async function causeSteps(deps: CauseDeps, project: StoredProject): Promise<Result<string[], PortError>> {
  const looked = await deps.cause.look(project.repo)
  const opened = looked.ok ? await openRed(deps, project, looked.value) : looked
  const waiting = await deps.uow.run(async ({ verdicts }) => ok(await verdicts.undecided(project.name)))
  if (!waiting.ok) return waiting
  const steps = opened.ok && opened.value ? [opened.value] : []
  let failed = opened.ok ? null : opened.error
  const runs =
    looked.ok && waiting.value.length > 0 ? await deps.cause.causeRuns(looked.value.slug) : looked.ok ? ok([]) : looked
  for (const verdict of waiting.value) {
    const settled = runs.ok ? await settle(deps, project, verdict, runs.value) : runs
    if (!settled.ok) failed ??= settled.error
    else if (settled.value) steps.push(settled.value)
  }
  return failed ? err(failed) : ok(steps)
}
