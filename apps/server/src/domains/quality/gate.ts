import { globMatches } from '../../kernel/glob.ts'
import type { Result } from '../../kernel/result.ts'
import {
  type CommitRead,
  type AcceptanceEvidence,
  type CiEvidence,
  type CiRead,
  ciOf,
  type CommitsEvidence,
  deploys,
  MAX_RECORDED,
  type ReviewEvidence,
  type ReviewRead,
  reviewOf,
} from './evidence.ts'
import { workflowFiles } from './workflows.ts'

export type ShipVerdict =
  | {
      accepted: true
      commits: CommitsEvidence
      review: ReviewEvidence
      acceptance: AcceptanceEvidence
      ci: CiEvidence | null
    }
  /** `error` is the verb's own: what the lead reads, naming what is missing */
  | { accepted: false; error: string }

/** What came back from agw for the ship's ranges: its answer, or why there is none. */
export interface ReviewOutcome {
  read: ReviewRead | null
  problem: string | null
}

/** What came back from the CI port for the ship's commits: its answer, or why there is none. */
export interface CiOutcome {
  read: CiRead | null
  problem: string | null
}

/**
 * The ship gate. A ship names merged commits, and git must have found them on the default branch: without that the
 * ship is refused, with the error named. A review is recorded as evidence when it exists and its absence is recorded
 * with its reason; it never refuses a ship (NL23); nor does this gate judge CI (a ship after a CI regression is held in `quality-ship.ts`, NL42). Pure: the same answers give the same verdict.
 */
export function judgeShip(input: {
  reported: readonly string[]
  commits: Result<CommitRead>
  review: ReviewOutcome
  /** the pull request's CI; recorded like the review, never judged; null where the project ships by push (nothing recorded) */
  ci: CiOutcome | null
  /** the lead's acceptance lines, parsed; recorded, never judged */
  acceptance: AcceptanceEvidence
  /** the project's `deploy.paths`; empty: every path that is not inert deploys */
  deployPaths?: readonly string[]
  /** the project's `views`; empty: no ship is asked for a picture */
  views?: readonly string[]
  /** the call carries a picture, or why there is none */
  pictured?: boolean
  /** the other repo the commits landed in, by name; unset: the Issue's own */
  elsewhere?: string
}): ShipVerdict {
  const refuse = (why: string): ShipVerdict => ({ accepted: false, error: `ship refused: ${why}` })
  if (input.reported.length === 0) return refuse('ship names no merged commit')
  if (!input.commits.ok) {
    const { kind, detail } = input.commits.error
    return refuse(kind === 'refused' ? detail : `the commits could not be read: ${detail}`)
  }
  const read = input.commits.value
  if (read.commits.length === 0) return refuse('ship names no merged commit')
  const seen = input.pictured
    ? undefined
    : read.paths.find((path) => input.views?.some((glob) => globMatches(glob, path)))
  if (seen) return refuse(`${seen} changes what a user sees: add --picture <file> or --no-picture "<why>"`)
  const pull = input.ci?.read
  const workflows = workflowFiles(read.paths)
  const head =
    read.mergedSha && pull?.headSha && pull.base && pull.sameTree !== undefined
      ? { sha: pull.headSha, sameTree: pull.sameTree, branch: pull.base }
      : null
  return {
    accepted: true,
    commits: {
      commits: read.commits.slice(0, MAX_RECORDED),
      ...(read.branchCommits?.length ? { branchCommits: read.branchCommits.slice(0, MAX_RECORDED) } : {}),
      landedAt: read.landedAt,
      ...(read.base ? { base: read.base } : {}),
      mergedSha: read.mergedSha,
      // A range of another repo is left off: what reads it traces later fixes in the Issue's own.
      ...(read.landedRange && !input.elsewhere ? { landedRange: read.landedRange } : {}),
      ...(input.elsewhere ? { repo: input.elsewhere } : {}),
      ...(head ? { head } : {}),
      mergedAt: read.mergedAt?.toISOString() ?? null,
      deploys: deploys(read.paths, input.deployPaths),
      paths: read.paths.slice(0, MAX_RECORDED),
      ...(workflows.length > 0 ? { workflows } : {}),
    },
    review: reviewOf({ ranges: read.reviewRanges, ...input.review }),
    acceptance: input.acceptance,
    ci: input.ci && ciOf(input.ci),
  }
}
