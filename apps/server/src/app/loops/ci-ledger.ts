import {
  type CiFailedTest,
  type CiJobs,
  type CiLedgerAttempt,
  type CiLedgerRun,
  type CiLedgerRuns,
  type CiPublished,
  type CiPublishedReleases,
  type CiRedRun,
  type CiReleaseRun,
  type CiReds,
  NO_GITHUB_ORIGIN,
} from '../../domains/improve/ports.ts'
import type { LoopStore } from './stores.ts'
import { CI_LEDGER_KEEP_DAYS } from '../../kernel/ci-retention.ts'
import type { Clock } from '../../kernel/clock.ts'
import { throwIfStopping, unlessStopped } from '../../kernel/pass-stop.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

const DAY_MS = 24 * 3_600_000
/** A repo with no run in the ledger is read this far back; one with runs is read from the day before its newest. */
const FIRST_READ_DAYS = 14
/** A repo the ledger was refused (outside the roots, no GitHub origin, a 403 or 404) is asked again after this long. */
const REFUSED_RETRY_MS = DAY_MS
/** Runs whose jobs are read in one pass of one repo: the backlog of a new ledger is worked off over several passes, newest first. */
const JOBS_PER_PASS = 40
/** Earlier attempts of reruns read in one pass of one repo; the rest wait for a later pass, while their run is still inside the day the pass reads back (a rerun that stays unread past that is not read). */
const ATTEMPTS_PER_PASS = 40
/** A repo whose jobs read failed (other than a refusal) this many times in a pass is left to the next pass. */
const JOBS_FAILURES_PER_PASS = 3
/** Logs of failed jobs read in one pass, over all repos: a red day is worked off over several passes, newest run first. */
const LOGS_PER_PASS = 15
/** Why a run whose failed jobs were all read has no test: a type error, a job that never got to its tests. */
const NO_TEST_NAMED = 'no test named'

export interface CiLedgerDeps {
  uow: UnitOfWork<{ loops: LoopStore }>
  clock: Clock
  /** one read of a repo's finished runs (`githubCiLedger`) */
  ledger: CiLedgerRuns
  /** one read of an earlier attempt of a rerun (`githubCiAttempt`), made once per attempt */
  attempt: CiLedgerAttempt
  /** one read of a run's jobs (`githubCiJobs`), made once per stored run */
  jobs: CiJobs
  /** one read of a repo's GitHub releases (`githubCiPublished`), made only while a release run is unjudged */
  published: CiPublished
  /** which tests a red run failed on (`githubCiReds`), read once per failed attempt */
  reds: CiReds
  /** the repos of the stored projects (their directory names): the repos followed */
  projects: () => Promise<readonly string[]>
  /** followed whether or not a project is stored for it (the factory's own) */
  always: readonly string[]
  /** repo to the time its refusal is over; the caller keeps the one map between passes, so a refusal is told once */
  refused: Map<string, number>
  /** whether the shared GitHub budget is nearly spent (`githubMeter`): the pass then reads no more */
  low?: () => boolean
}

const ciLedgerSummary = (pass: CiLedgerPass): string =>
  [
    `ci ledger ${pass.runs} run(s) of ${pass.repos} repo(s), jobs of ${pass.jobs}${pass.reds ? `, failed tests of ${pass.reds}` : ''}`,
    ...(pass.held ? ['stopped, under 15 % of the GitHub budget is left'] : []),
    ...pass.notes,
    ...(pass.noOrigin ? [`no GitHub origin: ${pass.noOrigin.join(', ')}`] : []),
  ].join('; ')

export interface CiLedgerPass {
  repos: number
  runs: number
  /** runs whose jobs were read in this pass */
  jobs: number
  /** red runs whose logs were read in this pass; absent when none was */
  reds?: number
  pruned: number
  /** the pass stopped early: under 15 % of the GitHub budget was left */
  held?: boolean
  /** a repo whose CI could not be read, with why, told once for a refusal: the pass goes on with the others */
  notes: string[]
  /** the notes that are a refused read: said as warnings, the rest as errors */
  refused?: string[]
  /** repos with no github.com origin: named in the summary, no note and no problem */
  noOrigin?: string[]
}

/**
 * The jobs of the repo's stored runs that were never read, newest first, each read once and kept on its run: a run whose
 * jobs GitHub no longer shows (403, 404) is marked read, with no figures but those an earlier read stored; any other failure leaves the run for the next
 * pass, and a third one in a pass ends the repo's reads (a rate limit, GitHub down).
 */
async function readRunJobs(
  deps: CiLedgerDeps,
  repo: string,
  now: Date,
): Promise<Result<{ read: number; note: string | null }, PortError>> {
  const unread = await deps.uow.run(async ({ loops }) => ok(await loops.ciRunsWithoutJobs(repo, JOBS_PER_PASS)))
  if (!unread.ok) return unread
  let read = 0
  let failures = 0
  let note: string | null = null
  for (const runId of unread.value) {
    throwIfStopping()
    // a GitHub read changes nothing: at a stop the pass does not wait for it
    const jobs = await unlessStopped(deps.jobs(repo, runId))
    if (!jobs.ok && jobs.error.kind !== 'refused') {
      note ??= `ci ledger ${repo} jobs: ${jobs.error.detail}`
      if (++failures >= JOBS_FAILURES_PER_PASS) break
      continue
    }
    const stats = jobs.ok ? jobs.value : null
    const stored = await deps.uow.run(async ({ loops }) => ok(await loops.recordCiJobs(repo, runId, stats, now)))
    if (!stored.ok) return stored
    read++
  }
  return ok({ read, note })
}

/**
 * The earlier attempts of the reruns just read that the ledger does not hold, each read once and stored beside the latest
 * one: a failed attempt must not read as the green one that followed. An attempt GitHub no longer shows (403, 404) is left;
 * any other failure leaves it for the next pass, and a third one in a pass ends the repo's reads.
 */
async function readEarlierAttempts(
  deps: CiLedgerDeps,
  repo: string,
  runs: readonly CiLedgerRun[],
): Promise<Result<{ stored: number; note: string | null }, PortError>> {
  const wanted = await deps.uow.run(async ({ loops }) =>
    ok(await loops.ciAttemptsToRead(repo, runs, ATTEMPTS_PER_PASS)),
  )
  if (!wanted.ok) return wanted
  const found: CiLedgerRun[] = []
  let failures = 0
  let note: string | null = null
  for (const { runId, attempt } of wanted.value) {
    throwIfStopping()
    const earlier = await unlessStopped(deps.attempt(repo, runId, attempt))
    if (earlier.ok) {
      if (earlier.value) found.push(earlier.value)
      continue
    }
    if (earlier.error.kind === 'refused') continue
    note ??= `ci ledger ${repo} attempts: ${earlier.error.detail}`
    if (++failures >= JOBS_FAILURES_PER_PASS) break
  }
  if (found.length === 0) return ok({ stored: 0, note })
  const stored = await deps.uow.run(async ({ loops }) => ok(await loops.recordCiRuns(repo, found)))
  if (!stored.ok) return stored
  return ok({ stored: stored.value, note })
}

/** Unjudged release runs of one repo taken in one pass: one read of its releases judges them all. */
const RELEASES_PER_PASS = 500

/**
 * A run released something when a release was published while it ran: a dry run, or a push with nothing to release,
 * publishes none. A repo that publishes no GitHub release at all says nothing by it, so each of its runs counts; a run
 * older than the list reaches back stays unjudged.
 */
export function releasedBy(
  runs: readonly CiReleaseRun[],
  { at, from }: CiPublishedReleases,
): (CiReleaseRun & { released: boolean })[] {
  return runs
    .filter((run) => from === null || run.startedAt >= from)
    .map((run) => ({
      ...run,
      released: at.length === 0 || at.some((published) => published >= run.startedAt && published <= run.finishedAt),
    }))
}

/** Judges the repo's release runs not judged yet; a read that fails leaves them counted, for the next pass. */
async function judgeReleases(deps: CiLedgerDeps, repo: string): Promise<Result<{ note: string | null }, PortError>> {
  const wanted = await deps.uow.run(async ({ loops }) => ok(await loops.ciReleasesToJudge(repo, RELEASES_PER_PASS)))
  if (!wanted.ok) return wanted
  if (wanted.value.length === 0) return ok({ note: null })
  const since = new Date(Math.min(...wanted.value.map((run) => run.startedAt.getTime())))
  throwIfStopping()
  const read = await unlessStopped(deps.published(repo, since))
  if (!read.ok) return ok({ note: `ci ledger ${repo} releases: ${read.error.detail}` })
  const judged = releasedBy(wanted.value, read.value)
  const stored = await deps.uow.run(async ({ loops }) => ok(await loops.recordCiReleased(repo, judged)))
  return stored.ok ? ok({ note: null }) : stored
}

/** What the logs of one red attempt say. */
interface RedRead {
  tests: CiFailedTest[]
  unread: string | null
}

/** The logs a pass may still read; one counts when it is asked for, whatever GitHub answers. */
interface LogBudget {
  left: number
}

/**
 * The tests of one red attempt; null when it has more failed jobs than the pass has logs left, so a later pass reads it
 * whole (one with more than a pass may read gives what the first of them say). What GitHub no longer has is a reason,
 * never "no test"; any other failure is the answer.
 */
async function readRed(reds: CiReds, run: CiRedRun, budget: LogBudget): Promise<Result<RedRead | null, PortError>> {
  throwIfStopping()
  const jobs = await unlessStopped(reds.failedJobs(run.repo, run.runId, run.attempt))
  if (!jobs.ok) return jobs.error.kind === 'gone' ? ok({ tests: [], unread: `jobs gone: ${jobs.error.detail}` }) : jobs
  const all = jobs.value
  if (all.length === 0) return ok({ tests: [], unread: 'no failed job' })
  if (all.length > budget.left && budget.left < LOGS_PER_PASS) return ok(null)

  const tests: CiFailedTest[] = []
  let gone: string | null = null
  const read = all.slice(0, budget.left)
  for (const job of read) {
    throwIfStopping()
    budget.left--
    const failed = await unlessStopped(reds.failedTests(run.repo, job.id))
    if (failed.ok) tests.push(...failed.value.map((test) => ({ job: job.name, ...test })))
    else if (failed.error.kind === 'gone') gone ??= `log gone: ${failed.error.detail}`
    else return failed
  }
  const left = all.length - read.length
  const unread =
    gone ?? (left > 0 ? `${left} of ${all.length} logs not read` : tests.length === 0 ? NO_TEST_NAMED : null)
  return ok({ tests, unread })
}

/**
 * The tests the newest red attempts failed on, each attempt read once and stored with its mark in one transaction, earlier
 * attempts included. A failed read leaves the run for the next pass, and a third one in a pass ends the reads.
 */
async function readReds(
  deps: CiLedgerDeps,
  repos: readonly string[],
  now: Date,
): Promise<Result<{ read: number; held: boolean; note: string | null }, PortError>> {
  const wanted = await deps.uow.run(async ({ loops }) => ok(await loops.ciRedsToRead(repos, LOGS_PER_PASS)))
  if (!wanted.ok) return wanted
  let read = 0
  const budget: LogBudget = { left: LOGS_PER_PASS }
  let failures = 0
  let note: string | null = null
  for (const run of wanted.value) {
    if (budget.left <= 0) break
    if (deps.low?.()) return ok({ read, held: true, note })
    const red = await readRed(deps.reds, run, budget)
    if (!red.ok) {
      note ??= `ci ledger ${run.repo} logs: ${red.error.detail}`
      if (++failures >= JOBS_FAILURES_PER_PASS) break
      continue
    }
    if (red.value === null) break
    const { tests, unread } = red.value
    const stored = await deps.uow.run(async ({ loops }) => ok(await loops.recordCiReds(run, tests, unread, now)))
    if (!stored.ok) return stored
    read++
  }
  return ok({ read, held: false, note })
}

/**
 * One pass of the CI ledger: the finished runs of every followed repo, written to `factory.ci_runs` (a stored attempt is
 * written again only when it changed, so a pass over the same runs writes nothing), the earlier attempts of the runs that were rerun, and the tests the red ones failed on. A repo that cannot be read is a note, never a failed pass:
 * the next pass reads it again from the same place. A refusal (a repo outside the roots, or one the token does not see:
 * 403, 404) will not change by itself, so it is a note once and the repo is left alone for a day; a repo with no GitHub
 * origin is left alone too and only named in the summary.
 * GitHub is called outside any transaction.
 */
export async function ciLedgerPass(deps: CiLedgerDeps): Promise<Result<CiLedgerPass, PortError>> {
  const now = deps.clock.now()
  const repos = [...new Set([...deps.always, ...(await deps.projects())])].sort()

  const pass: CiLedgerPass = { repos: 0, runs: 0, jobs: 0, pruned: 0, notes: [] }
  const followed: string[] = []
  for (const repo of repos) {
    // a lead's land needs what is left more than the ledger does: it reads from the same place after the reset
    if (deps.low?.()) {
      pass.held = true
      break
    }
    if ((deps.refused.get(repo) ?? 0) > now.getTime()) continue
    const newest = await deps.uow.run(async ({ loops }) => ok(await loops.newestCiRun(repo)))
    if (!newest.ok) return newest
    const since = newest.value
      ? new Date(newest.value.getTime() - DAY_MS)
      : new Date(now.getTime() - FIRST_READ_DAYS * DAY_MS)
    throwIfStopping()
    const read = await unlessStopped(deps.ledger(repo, since))
    if (!read.ok) {
      const refused = read.error.kind === 'refused'
      if (refused) deps.refused.set(repo, now.getTime() + REFUSED_RETRY_MS)
      // nothing to warn of: such a repo has no CI on GitHub
      if (refused && read.error.detail.endsWith(NO_GITHUB_ORIGIN)) {
        ;(pass.noOrigin ??= []).push(repo)
        continue
      }
      const note = `ci ledger ${repo}: ${read.error.detail}`
      pass.notes.push(note)
      if (refused) (pass.refused ??= []).push(note)
      continue
    }
    deps.refused.delete(repo)
    followed.push(repo)
    const stored = await deps.uow.run(async ({ loops }) => ok(await loops.recordCiRuns(repo, read.value)))
    if (!stored.ok) return stored
    pass.repos++
    pass.runs += stored.value
    const earlier = await readEarlierAttempts(deps, repo, read.value)
    if (!earlier.ok) return earlier
    pass.runs += earlier.value.stored
    if (earlier.value.note) pass.notes.push(earlier.value.note)
    const readJobs = await readRunJobs(deps, repo, now)
    if (!readJobs.ok) return readJobs
    pass.jobs += readJobs.value.read
    if (readJobs.value.note) pass.notes.push(readJobs.value.note)
    const releases = await judgeReleases(deps, repo)
    if (!releases.ok) return releases
    if (releases.value.note) pass.notes.push(releases.value.note)
  }
  if (!pass.held) {
    const reds = await readReds(deps, followed, now)
    if (!reds.ok) return reds
    if (reds.value.read > 0) pass.reds = reds.value.read
    if (reds.value.held) pass.held = true
    if (reds.value.note) pass.notes.push(reds.value.note)
  }
  const pruned = await deps.uow.run(async ({ loops }) =>
    ok(await loops.pruneCiRuns(new Date(now.getTime() - CI_LEDGER_KEEP_DAYS * DAY_MS))),
  )
  if (!pruned.ok) return pruned
  pass.pruned = pruned.value
  return ok(pass)
}

/** The ci-ledger loop: its cadence, whether a change kicks it, and its limit for one pass. */
export const CI_LEDGER_LOOP = declareLoop({
  name: 'ci-ledger',
  fixedMs: 15 * 60_000,
})

/** The finished CI runs of every stored project but a `work: true` one, and of the factory's own repo, kept per head for `read throughput`, per run what its jobs cost and how long they waited for a runner, and per red run the tests it failed on. A repo GitHub or the checkout refuses is told once and left alone for a day. */
export const ciLedgerLoop = (wiring: LoopWiring, deps: CiLedgerDeps): LoopSpec =>
  passLoop(wiring, {
    loop: CI_LEDGER_LOOP,
    pass: () => ciLedgerPass(deps),
    problems: (pass) =>
      pass.notes.map((line) =>
        pass.refused?.includes(line)
          ? { level: 'warn', code: 'ci_ledger_refused', line }
          : { level: 'error', code: 'ci_ledger_read', line },
      ),
    summary: ciLedgerSummary,
  })
