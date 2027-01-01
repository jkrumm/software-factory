import type { BatchProject } from './batch.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { PortError, Result } from '../../kernel/result.ts'
import type { CiRead, CiState, CommitRead, LedgerThread, ReviewRange, ReviewRead } from './evidence.ts'
import type { WorkflowRun } from './workflows.ts'
import type { Check, ProjectChecks } from './watch.ts'

/**
 * Every port here is called outside any transaction and answers with a `Result`. A `refused` error from `Commits` says
 * the commits cannot count and why; the other kinds are a git or an agw that did not answer.
 */
export interface Commits {
  read(input: {
    repo: string
    /** the lead's branch and where its worktree was cut, when known: what else the branch holds counts too */
    branch: string | null
    cut: string | null
    /** every attempt's branch: what `factory land` recorded for them counts for `deployAt` */
    branches?: readonly BranchCut[]
    /** the Issue's cut (its first attempt's): a commit the default branch held before it proves nothing; null: the attempt's cut */
    since: string | null
    /** the commits the ship names, as the lead wrote them, or as `landed` found them */
    reported: readonly string[]
    /** the branch the change landed on when it is not the remote's default; unset: the default branch */
    base?: string
    /** for a repo with no cut of the Issue: a commit made before this proves nothing */
    notBefore?: Date
  }): Promise<Result<CommitRead>>
  /**
   * For a ship that names no commit: what of the Issue's branches is on the remote's default branch, every attempt's
   * branch that landed, newest attempt first. Empty `commits` with `held`: some branch has work, none of it landed.
   */
  landed(input: { repo: string; branches: readonly BranchCut[]; base?: string }): Promise<Result<LandedRead>>
}

/** An attempt's branch and the commit its worktree was cut from. */
export interface BranchCut {
  branch: string
  cut: string
}

export interface LandedRead {
  /** the landed commits; empty when none of the branches has landed */
  commits: string[]
  /** whether any of the branches holds work since its cut */
  held: boolean
  /** the default branch looked at, `origin/<it>` */
  base: string
}

/** agw's review ledger: the factory only asks, and records the answer. */
export interface Review {
  /** `issue` (its number) lets a review `factory land` kept count (`AcceptedReview`). */
  read(input: { repo: string; ranges: readonly ReviewRange[]; issue?: number }): Promise<Result<ReviewRead>>
  /**
   * The ledger's record of the reviews that cover a ship (`ReviewRead.jobs`), one per thread. A job agw cannot answer for
   * is left out, never an error: the record is a measure, not a gate. Unset where nothing reads the ledger.
   */
  threads?(input: { repo: string; jobs: readonly string[] }): Promise<Result<LedgerThread[]>>
}

/** GitHub's CI, read only. Any failure is an error result: the ship records it as `unknown`, the watch does not hold on it. */
export interface Ci {
  /**
   * the pull request the named commits landed through (the first of at most three that has one) and the CI of its head;
   * with `mergedSha`, also whether that commit's tree is the head's
   */
  ofShip(input: { repo: string; commits: readonly string[]; mergedSha?: string | null }): Promise<Result<CiRead>>
  /**
   * the CI of one commit as the default branch has it. `head` names a head of the same tree: where its CI reads green,
   * the checks it ran count for the commit (`standingOnHead`, `byHead`); one that cannot be read changes nothing
   */
  /** `ownOnly`: without what a hand or a clock started on the commit (a full run, a scheduled job) */
  ofCommit(input: { repo: string; sha: string; head?: string; ownOnly?: boolean }): Promise<Result<CiState>>
  /**
   * every Actions run GitHub lists for the commits, whatever the event (`head_sha`), each with its workflow's file and how
   * it ended: what a met line on a workflow is held against (`proveWorkflows`). `runIds` are runs a met line names: each one
   * GitHub lists is added whatever its commit; one GitHub lists no run for is no run
   */
  workflowRuns(input: {
    repo: string
    shas: readonly string[]
    runIds?: readonly number[]
  }): Promise<Result<WorkflowRun[]>>
  /**
   * a successful run of the workflow file `path`, filed under the default branch (`base` names another), that stands in
   * for one of `sha`: a push run on a commit that contains it (asked where a newer push cancelled the run of `sha`), or a
   * hand-started run (`workflow_dispatch`) that tested `sha` or such a commit; null when the newest successes hold none
   */
  greenAfter(input: {
    repo: string
    sha: string
    path: string
    event: 'push' | 'workflow_dispatch'
    base?: string
  }): Promise<Result<WorkflowRun | null>>
  /** the CI of the first parent of one commit: the default branch as it stood before that commit landed */
  ofParent(input: { repo: string; sha: string }): Promise<Result<CiState>>
  /**
   * For a commit whose CI is red: the sha of a later commit of the branch (`base`; unset: the default branch) that
   * contains it and whose CI clears that red (`clearingCommit`), or null when none of those looked at does.
   */
  clearedBy(input: { repo: string; sha: string; base?: string }): Promise<Result<string | null>>
  /**
   * For a commit that shows no CI run: the sha of the first later commit of the branch (`base`; unset: the default
   * branch) that contains it and whose CI is green, or null when none of those looked at is.
   */
  coveredBy(input: { repo: string; sha: string; base?: string }): Promise<Result<string | null>>
}

/** What the watch's verify runs; `signal` is the server stopping, and nothing of a check may outlive it. */
export interface ProofInput {
  repo: string
  /** the make contract says the repo has `make verify` */
  makeVerify: boolean
  /** other make targets to run, as the project names them */
  makeTargets?: string[]
  /**
   * Set where the deployed version must hold what was shipped (a change that deploys, under deploy mode `make`): the
   * `origin/<default>` the ship found, or why there is none, which is red. Unset: the change deploys nothing.
   * `commits`, the ship's landed ones, and `landedAt` reach `make version` as `FACTORY_COMMITS`, for a repo that deploys in parts.
   */
  version?: { landedAt: string; commits?: readonly string[]; deployPaths?: string[] } | { problem: string }
  /**
   * Set where the project ships by pull request: the default branch's CI for the merged commit must be green (or red only as it already was on its first parent, or red but cleared by a later commit that contains it, `Ci.clearedBy`). `mergedSha`
   * is the commit that merged the change, `landedAt` (the default branch's tip at the ship, which a later commit of
   * someone else may have moved) stands in where it is unknown. `mergedAt` (null when unknown) and `now` are ISO times,
   * passed in so the check stays deterministic.
   */
  ci?: {
    landedAt: string
    mergedSha?: string | null
    mergedAt: string | null
    now: string
    /**
     * Set where `mergedSha` has the tree of the pull request's head and the CI ledger knows the repo. `pushOnly`: the
     * ledger holds a push run, on the branch merged into, of a workflow that never ran on a pull request.
     */
    head?: { sha: string; pushOnly: boolean }
    /** set where the project has a `batch` rule */
    batch?: BatchProject & { commits?: readonly string[] }
  }
  probes: ProjectChecks['probes']
  /** the branch the shipped change landed on when it is not the remote's default: the checkout and the scratch worktree follow `origin/<it>` */
  base?: string
}

export interface Proof {
  /** the checks, each pass or fail; an error only when the server is stopping and the checks say nothing */
  run(input: ProofInput, signal: AbortSignal): Promise<Result<Check[]>>
}

/** The ships' pictures, files on this host (`adapters/blobs/pictures.ts`). */
/** The host's deploy locks (`factory deploy-lock`). */
export interface DeployLock {
  /** whether a live caller holds the project's deploy lock; an error where the locks could not be read */
  deploying(project: string): Promise<Result<boolean, PortError>>
}

export interface Pictures {
  /** a picture already there is kept and its time renewed */
  put(picture: { name: string; bytes: Uint8Array }): Promise<Result<void>>
  get(name: string): Promise<Result<Uint8Array>>
  /** false only for a picture that is not there; one that cannot be looked at answers true, and reading it says why */
  has(name: string): Promise<boolean>
  /** deletes each file older than `olderThan` that `keep` does not name, and answers how many */
  sweep(input: { keep: ReadonlySet<string>; olderThan: Date }): Promise<Result<number>>
}

/** The project's settings for the watch and its verify. The project file brings the real values with planning. */
export interface Projects {
  /** `base`: the branch a ship landed on when it is not the default; that branch's own project file speaks for it */
  checksOf(repo: string, base?: string): Promise<Result<ProjectChecks>>
}

/**
 * What the lead's package (4) knows of an attempt: the repo's checkout it worked from, the branch it worked on and the
 * commit the worktree was cut from. Null when no lead ever started the attempt.
 */
export interface LeadCheckout {
  of(issue: IssueId, attempt: number): Promise<Result<AttemptCheckout | null>>
}

export interface AttemptCheckout {
  /** the repo's directory as the lead's package located it; null before its worktree was made */
  repo: string | null
  branch: string
  /** the commit the worktree was cut from; null before it was made */
  cut: string | null
  /** the Issue's cut: the first attempt's that has one, so a later attempt can ship what an earlier one landed */
  issueCut: string | null
  /** every attempt's branch up to this one that has a cut, newest first: where a ship that names no commit looks */
  branches: BranchCut[]
}
