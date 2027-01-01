import { STATIC_CHECKS } from '@software-factory/contract'
import type { PortError, Result } from '../../kernel/result.ts'
import type { BatchForge } from './batch.ts'

/**
 * What a red batch run is about (the loop `batch`): its failed test files run again on the same commit, where all green is
 * flaky, and then on every change since the last green run, to name each change where a file turns red.
 */

/** A test file the cause workflow runs; anything else a log names is not trusted to reach its shell. */
const TEST_FILE = /^(apps|packages|scripts|integrations|tests)\/[A-Za-z0-9._/-]+\.(test|e2e)\.tsx?$/

/** A red job of a run and the test files its log says failed. */
export interface RedJob {
  name: string
  files: string[]
}

const testFiles = (job: RedJob): string[] =>
  job.files.map((file) => file.replace(/^\.\//, '')).filter((file) => TEST_FILE.test(file))

/** What to run again: the test files the red jobs name, and the static checks where the job `static` is red. */
export function causeTargets(jobs: readonly RedJob[]): string[] {
  const targets = new Set<string>()
  for (const job of jobs) {
    const files = testFiles(job)
    for (const file of files) targets.add(file)
    if (job.name === STATIC_CHECKS) targets.add(STATIC_CHECKS)
  }
  return [...targets].sort()
}

/** The other red jobs that name no test file: nothing can run them again, so such a run is never flaky. */
export const uncheckedJobs = (jobs: readonly RedJob[]): string[] =>
  jobs.filter((job) => job.name !== STATIC_CHECKS && testFiles(job).length === 0).map((job) => job.name)

export interface Culprit {
  sha: string
  targets: string[]
}

/**
 * The changes (oldest first) where a target turns red: red there and green on the change before it. `red` holds what was red
 * on a commit, null or absent where its run could not say; a change behind such a commit is not named for the target.
 */
export function culpritsOf(input: {
  targets: readonly string[]
  changes: readonly string[]
  /** whether the commit before the first change passed a full run */
  baseGreen: boolean
  red: ReadonlyMap<string, readonly string[] | null>
}): Culprit[] {
  const found = new Map<string, string[]>()
  for (const target of input.targets) {
    let green = input.baseGreen
    for (const sha of input.changes) {
      const red = input.red.get(sha)?.includes(target)
      if (red && green) found.set(sha, [...(found.get(sha) ?? []), target])
      green = red === false
    }
  }
  return input.changes.flatMap((sha) => {
    const targets = found.get(sha)
    return targets ? [{ sha, targets }] : []
  })
}

/** After this long red with no repair landed, a lead is asked to take the named change back. */
export const TAKE_BACK_AFTER_MS = 30 * 60_000

/** A file whose change is a migration: applied once, so it is repaired forward, never taken back. */
const MIGRATION = /(^|\/)(migrations|drizzle)\/|\.sql$/

export const isMigration = (file: string): boolean => MIGRATION.test(file)

/** One change of the range as the forge knows it. */
export interface ChangeOf {
  sha: string
  /** its pull request, where it has one */
  pull: number | null
  /** the Issue whose lead landed it, read from the branch name */
  issue: number | null
  /** whether it holds a migration; true too where its files cannot all be listed */
  migration: boolean
}

/** A change a red batch run is named for. */
export type NamedChange = ChangeOf & { targets: string[] }

const fromWords = ({ pull, issue }: Pick<ChangeOf, 'pull' | 'issue'>): string => {
  const from = [...(pull === null ? [] : [`#${pull}`]), ...(issue === null ? [] : [`lead of Issue ${issue}`])].join(
    ', ',
  )
  return from ? ` (${from})` : ''
}

/** The sentence that asks a lead to take a change back, or to repair it forward where it holds a migration. */
export function takeBackWords(change: NamedChange, branch: string): string {
  const turned =
    `${branch} has been red for ${TAKE_BACK_AFTER_MS / 60_000} minutes and no repair has landed. ` +
    `Change ${short(change.sha)}${fromWords(change)} turned ${change.targets.map(named).join(', ')} red.`
  const how = change.migration
    ? 'It holds a migration, so it is not taken back: repair it forward with a new change on top, then factory land --allow-red.'
    : `Take it back now and repair it later: on a branch rebased onto origin/${branch} run git revert --no-edit ${change.sha} (every commit of it where it landed as several, -m 1 for a merge commit), then factory land --allow-red.`
  return `${turned} ${how}`
}

const short = (sha: string): string => sha.slice(0, 10)
const named = (target: string): string => (target === STATIC_CHECKS ? 'the static checks' : target)

export const flakyWords = (targets: readonly string[]): string =>
  `${targets.map(named).join(', ')} failed in the full run and passed again on the same commit.`

/** The sentence the incident for a red default branch carries. */
export function redWords(input: {
  sha: string
  base: string | null
  culprits: readonly (Pick<ChangeOf, 'sha' | 'pull' | 'issue'> & { targets: readonly string[] })[]
  /** why no change is named, where none is */
  unnamed: string
}): string {
  const range = input.base ? ` Range: ${short(input.base)}..${short(input.sha)}.` : ''
  const changes = input.culprits.map(
    (culprit) =>
      `change ${short(culprit.sha)}${fromWords(culprit)} turned ${culprit.targets.map(named).join(', ')} red`,
  )
  const who = changes.length > 0 ? changes.join('; ') : `no change is named: ${input.unnamed}`
  return `The full run of ${short(input.sha)} is red: ${who}.${range}`
}

/** A run of the cause workflow: the commit it tests, the batch it is run for and whether it ended. */
export interface CauseRun {
  id: number
  sha: string
  batch: string
  done: boolean
  conclusion: string | null
}

export interface CauseForge extends Pick<BatchForge, 'look' | 'planOnly'> {
  /** the red jobs of one full run, with the test files their logs name */
  redJobs(repo: string, runId: number, attempt: number): Promise<Result<RedJob[], PortError>>
  /** the newest runs of the cause workflow */
  causeRuns(slug: string): Promise<Result<CauseRun[], PortError>>
  /** what an ended cause run found red; null: it could not say */
  redOf(repo: string, slug: string, run: CauseRun): Promise<Result<string[] | null, PortError>>
  /** starts the cause workflow; `refused` where the repo has none */
  startCause(input: {
    slug: string
    branch: string
    sha: string
    batch: string
    targets: readonly string[]
  }): Promise<Result<void, PortError>>
  /** `before`: the commit the change sits on, for the files it holds */
  changeOf(slug: string, sha: string, before: string): Promise<Result<ChangeOf, PortError>>
}

/** A red batch run and what is known of it. */
export interface BatchVerdict {
  repo: string
  slug: string
  sha: string
  branch: string
  base: string | null
  baseGreen: boolean
  /** the landed changes after `base` up to `sha`, oldest first */
  changes: string[]
  targets: string[]
  redJobs: string[]
  /** red jobs nothing can run again (`uncheckedJobs`) */
  unchecked: string[]
  /** when a cause run was asked for, by the commit it tests */
  asked: Record<string, string>
  openedAt: Date
}

export type OpenedVerdict = Omit<BatchVerdict, 'asked'>

/** A red verdict whose named changes nobody was asked to take back yet. */
export interface UnaskedRed {
  sha: string
  redJobs: string[]
  culprits: NamedChange[]
}

/** The verdicts of red batch runs (`factory.batch_verdicts`). */
export interface VerdictStore {
  /** stores a red batch run once */
  open(verdict: OpenedVerdict): Promise<void>
  /** the repo's runs that have no verdict yet */
  undecided(repo: string): Promise<BatchVerdict[]>
  known(repo: string, sha: string): Promise<boolean>
  /** the commits whose red counts as green */
  flaky(repo: string): Promise<Set<string>>
  /** false: a run of `sha` was asked for at or after `retryBefore` */
  claimRun(input: { repo: string; batch: string; sha: string; at: Date; retryBefore: Date }): Promise<boolean>
  decide(input: {
    repo: string
    sha: string
    verdict: 'flaky' | 'red'
    words: string
    culprits: readonly NamedChange[]
    at: Date
  }): Promise<void>
  /** the red verdicts among `shas` whose changes are not asked back */
  unasked(repo: string, shas: readonly string[]): Promise<UnaskedRed[]>
  /** the named changes a lead was already asked to take back */
  askedBack(repo: string): Promise<Set<string>>
  markAskedBack(repo: string, sha: string, at: Date): Promise<void>
}
