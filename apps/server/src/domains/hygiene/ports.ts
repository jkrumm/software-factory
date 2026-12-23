import type { HygieneFinding } from '@software-factory/contract'
import type { FixEntry, SweepReport } from './hygiene-model.ts'
import type { FindingIssue, LifecycleAction } from './hygiene-lifecycle.ts'
import type { PortError, Result } from '../../kernel/result.ts'
import type { FixCommit, FixCommitRow } from './fix-commits.ts'
import type { FixBlame, FixScan, LandedRange, ShipRange } from './fix-follow.ts'

/** What `factory-hygiene` made of a sweep's documents; `skipped` is final (nothing to judge), `failed` is retried a few times. */
export interface HygieneJudgment {
  outcome: 'answered' | 'failed' | 'skipped'
  attempts: number
  judgedAt: Date | null
  reason: string
  /** the findings that passed the factory's own check */
  findings: HygieneFinding[]
}

/** One full hygiene pass over one project as recorded (`migrations/0970_hygiene.sql`). */
export interface HygienePassRecord {
  id: string
  repo: string
  at: Date
  ref: string
  report: SweepReport
  judgment: HygieneJudgment
  filed: { key: string; title: string }[]
  /** left out by the cap or by a muted finder */
  overBudget: { key: string; title: string }[]
  failed: { key: string; reason: string }[]
  /** what the pass did to findings already filed (`migrations/1047_hygiene_lifecycle.sql`) */
  lifecycle: { key: string; issue: string; action: LifecycleAction; why: string; at: Date }[]
  /** the scripted fixes the pass ran (`migrations/1053_hygiene_fixes.sql`); a pass recorded before the column has none */
  fixes: (FixEntry & { at: Date })[]
}

/** The fix and revert commits of one project's default branch, read from git (called outside any transaction). */
export interface FixCommitReader {
  read(repo: string, since: Date): Promise<Result<FixCommit[], PortError>>
  /** the old code lines a commit removed or rewrote, by the commit they came from */
  blame(repo: string, sha: string): Promise<Result<FixBlame, PortError>>
  /** the commits `base..head` added */
  range(repo: string, base: string, head: string): Promise<Result<LandedRange, PortError>>
}

/** The hygiene loop's own tables, inside one transaction: its passes and the fix commits it stored. */
export interface HygieneStore {
  /** the newest hygiene pass of each repo */
  hygienePasses(): Promise<HygienePassRecord[]>
  /** the keys a repo's passes up to `before` left out (`overBudget`), each with when one first did */
  leftOutSince(repo: string, before: Date): Promise<Map<string, Date>>
  recordHygienePass(pass: HygienePassRecord): Promise<void>
  /** a judgment retry: the pass's judgment and the lists it extended, as the whole new values */
  updateHygieneJudgment(
    id: string,
    next: Pick<HygienePassRecord, 'judgment' | 'filed' | 'overBudget' | 'failed'>,
  ): Promise<void>
  /** a scripted fix's start, stored before its check runs (`migrations/1166_hygiene_fix_starts.sql`); a repeat is a no-op */
  startFix(repo: string, id: string, at: Date): Promise<void>
  /** the scripted fix returned with no stop raised: its start is closed */
  endFix(id: string, at: Date): Promise<void>
  /** the scripted fix starts of one repo since `since` that never ended and came after the repo's newest end (an end clears the starts before it) */
  openFixStarts(repo: string, since: Date): Promise<number>
  /** the shas of one repo's fix commits stored already (`migrations/0997_fix_commits.sql`) */
  storedFixShas(repo: string): Promise<Set<string>>
  /** a repeat is a no-op */
  recordFixCommits(rows: readonly FixCommitRow[]): Promise<void>
  /** the commits of a ship's landed range; a repeat is a no-op */
  recordLandedRange(repo: string, evidenceId: string, range: LandedRange): Promise<void>
  /** when the repo's oldest landed range landed; null while it has none */
  firstLandedAt(repo: string): Promise<Date | null>
  /** the shas of one repo's commits blamed already */
  scannedFixShas(repo: string): Promise<Set<string>>
  /** a blamed fix with its links; a repeat is a no-op */
  recordFixScan(scan: FixScan): Promise<void>
}

/** Read-only SQL on other domains' tables for the hygiene pass (`docs/architecture.md`: cross-domain SQL lives in `read/`). */
export interface HygieneReads {
  /**
   * the newest Issue each hygiene finding key of one repo filed, with how it stands (the lifecycle's input); with `keyPrefix`,
   * the newest Issue of each key that starts with it in any repo (a declared probe files in the repos that own its findings)
   */
  findingIssues(repo: string, also?: { keyPrefix: string }): Promise<FindingIssue[]>
  /** the landed ranges of the repo's ships whose commits are not stored yet */
  unreadShipRanges(repo: string): Promise<ShipRange[]>
}
