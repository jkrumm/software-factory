// The fix-follow half of the fix-causes pass: each ship's landed range stored as commits, and each fix or revert commit
// not blamed yet blamed. Git runs outside any transaction.

import type { FixCommit } from '../../domains/hygiene/fix-commits.ts'
import type { FixCommitReader, HygieneReads, HygieneStore } from '../../domains/hygiene/ports.ts'
import type { Clock } from '../../kernel/clock.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { UnitOfWork } from '../unit-of-work.ts'

export interface FixFollowDeps {
  uow: UnitOfWork<{ loops: HygieneStore; loopReads: HygieneReads }>
  clock: Clock
  reader: FixCommitReader
}

/** Commits blamed per repo and pass, so a backlog does not hold the pass for an hour; the rest follow next pass. */
const BLAMES_PER_PASS = 100

interface FixFollowPass {
  /** fix and revert commits blamed this pass */
  blamed: number
  /** a commit or a range that could not be read, one line each; it is read again next pass */
  problems: string[]
}

/**
 * `commits` are the repo's fix and revert commits as just fetched. Only a commit at or after the repo's oldest landed
 * range is blamed: an older one cannot follow a ship that has one.
 */
export async function followFixes(
  deps: FixFollowDeps,
  repo: string,
  commits: readonly FixCommit[],
): Promise<Result<FixFollowPass, PortError>> {
  const pass: FixFollowPass = { blamed: 0, problems: [] }
  const problem = (what: string, error: PortError) =>
    pass.problems.push(`${repo}: ${what}: ${error.kind}: ${error.detail}`.slice(0, 300))

  const unread = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.unreadShipRanges(repo)))
  if (!unread.ok) return unread
  for (const ship of unread.value) {
    const range = await deps.reader.range(repo, ship.base, ship.head)
    if (!range.ok) {
      problem(`range ${ship.base.slice(0, 9)}..${ship.head.slice(0, 9)}`, range.error)
      continue
    }
    const recorded = await deps.uow.run(async ({ loops }) =>
      ok(await loops.recordLandedRange(repo, ship.evidenceId, range.value)),
    )
    if (!recorded.ok) return recorded
  }

  const known = await deps.uow.run(async ({ loops }) =>
    ok({ first: await loops.firstLandedAt(repo), scanned: await loops.scannedFixShas(repo) }),
  )
  if (!known.ok) return known
  const { first, scanned } = known.value
  if (first === null) return ok(pass)
  // oldest first, so a backlog is worked through in order and the newest wait a pass
  const due = commits
    .filter((commit) => commit.committedAt >= first && !scanned.has(commit.sha))
    .toSorted((a, b) => a.committedAt.getTime() - b.committedAt.getTime())
    .slice(0, BLAMES_PER_PASS)
  for (const commit of due) {
    const blame = await deps.reader.blame(repo, commit.sha)
    if (!blame.ok) {
      problem(`blame ${commit.sha.slice(0, 9)}`, blame.error)
      continue
    }
    const scan = {
      repo,
      sha: commit.sha,
      committedAt: commit.committedAt,
      scannedAt: deps.clock.now(),
      ...blame.value,
    }
    const recorded = await deps.uow.run(async ({ loops }) => ok(await loops.recordFixScan(scan)))
    if (!recorded.ok) return recorded
    pass.blamed++
  }
  return ok(pass)
}
