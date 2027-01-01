import type { IssueOutcome } from '@software-factory/contract'
import { isFlat } from '../../kernel/flat.ts'
import { type FinderIssue, finderOf, judgedIssues, verdictOf } from './finders.ts'

/**
 * The one ledger of what a loop filed (`factory.loop_findings`, `migrations/1061_loop_ledger.sql`): the Issue a finding
 * opened, the number it was filed against (its figure) and, once the Issue closed, what that number did. Pure rules; the
 * pass reads and writes through `LoopStore` and `LoopReads`.
 */

const LEDGER_LOOPS = ['friction', 'hygiene', 'selfwatch', 'throughput', 'retro', 'telemetry', 'basalt'] as const
export type LedgerLoop = (typeof LEDGER_LOOPS)[number]

/** What the figure did after the Issue closed; a finding with no verdict yet has not been read again. */
export type Verdict = 'moved' | 'flat' | 'worse' | 'unmeasured'

/** Better, flat or worse against `before`, in the direction the figure should go (down unless said otherwise). */
export function movedDown(
  before: number,
  after: number,
  direction: 'up' | 'down' = 'down',
): 'moved' | 'flat' | 'worse' {
  const change = before === 0 ? (after === 0 ? 0 : 1) : (after - before) / Math.abs(before)
  if (isFlat(change)) return 'flat'
  return change < 0 === (direction === 'down') ? 'moved' : 'worse'
}

const DAY_MS = 86_400_000

/**
 * The days after an Issue closed (a throughput finding: after it shipped) that the finding's figure is read again, per loop.
 * Friction counts a rolling week: read sooner, the window still holds the days before the fix.
 */
export const READ_AFTER_DAYS: Readonly<Record<LedgerLoop, number>> = {
  friction: 7,
  retro: 7,
  telemetry: 7,
  hygiene: 3,
  selfwatch: 3,
  throughput: 3,
  basalt: 3,
}

/** What a finder's figure is, in words, per loop; a hygiene judgment has none (a full pass raising its key again reads as flat). */
export function figureName(loop: LedgerLoop, finder: string): string {
  switch (loop) {
    case 'friction':
      return 'occurrences in the rolling week'
    case 'hygiene':
      return finder.startsWith('judgment:')
        ? 'none: a full pass raising the key again reads as flat'
        : 'items the probe still finds'
    case 'selfwatch':
      return 'the number the condition was filed against (MiB, percent, ms or a count)'
    case 'throughput':
      return `${finder} over the days after the ship`
    case 'telemetry':
      return `${finder}: the figure the finding names (its after), read again by the first weekly review 7 days after the close; not raised again is unmeasured`
    case 'basalt':
      return 'none: the pins moving is the result'
    case 'retro':
      return `${finder}, the figure its subject names, read again 7 days after the close`
  }
}

/** One Issue a loop's finding opened that has closed, with the figure it was filed against and its verdict (null: not read yet). */
export interface ClosedFinding {
  issue: string
  loop: LedgerLoop
  repo: string
  key: string
  figure: number | null
  /** where the figure should go; null reads as down */
  direction?: 'up' | 'down' | null
  verdict: Verdict | null
  outcome: IssueOutcome
  filedAt: Date
  closedAt: Date
}

/** A verdict to store: the figure read again (null: none was read) and the verdict it gives. */
export interface Judged {
  issue: string
  /** the finding's key: an Issue may carry several findings, each judged on its own */
  key: string
  verdict: Verdict
  measured: number | null
}

/**
 * Whether a finding with no figure came again, judged from every Issue of its loop (`classes`, by finder): true when
 * another Issue of the same key was filed after this one closed. Otherwise the absence says something only if the finder may
 * file (a muted one files nothing: `undefined`) and, with `needsLater` (the retro), if the loop ran again: a finding of the
 * loop was filed at least `READ_AFTER_DAYS` after the close and a day ago or more, so that round is no longer filing.
 */
export function filedAgain(
  row: ClosedFinding,
  classes: Readonly<Record<string, readonly FinderIssue[]>>,
  { needsLater, now }: { needsLater: boolean; now: Date },
): boolean | undefined {
  const all = Object.values(classes).flat()
  const closed = row.closedAt.getTime()
  if (all.some((i) => i.issue !== row.issue && i.keys.includes(row.key) && i.filedAt.getTime() > closed)) return true
  const finder = finderOf(row.loop, row.key)
  if (verdictOf(judgedIssues(finder, classes[finder] ?? []), now).status === 'muted') return undefined
  if (!needsLater) return false
  const from = closed + READ_AFTER_DAYS[row.loop] * DAY_MS
  const to = now.getTime() - DAY_MS
  return all.some((i) => i.filedAt.getTime() >= from && i.filedAt.getTime() <= to) ? false : undefined
}

/**
 * The verdicts due: a closed Issue with none yet is `unmeasured` when it ended as noise (dropped, cancelled). Any other waits
 * until `READ_AFTER_DAYS` of its loop passed since it closed, and is judged on that pass: `read` gives the figure now (`null`:
 * the finding's source says nothing, `undefined`: it could not be read, the Issue waits for the next pass) and the verdict is
 * `movedDown` of the two. An Issue closed `healed` was fixed by the loop itself: its figure is read the same way. A finding
 * with no figure is `unmeasured`, unless the loop passes `again`: whether the same finding came again (`undefined`: nothing
 * says yet, it waits). Came again is `flat`, else `moved`.
 */
export function judgeClosed(
  rows: readonly ClosedFinding[],
  read: (row: ClosedFinding) => number | null | undefined,
  options: { now: Date; again?: (row: ClosedFinding) => boolean | undefined },
): Judged[] {
  const judged: Judged[] = []
  for (const row of rows) {
    if (row.verdict !== null) continue
    if (row.outcome === 'dropped' || row.outcome === 'cancelled') {
      judged.push({ issue: row.issue, key: row.key, verdict: 'unmeasured', measured: null })
      continue
    }
    if (options.now.getTime() < row.closedAt.getTime() + READ_AFTER_DAYS[row.loop] * DAY_MS) continue
    if (row.figure === null) {
      if (options.again === undefined) {
        judged.push({ issue: row.issue, key: row.key, verdict: 'unmeasured', measured: null })
        continue
      }
      const found = options.again(row)
      if (found !== undefined)
        judged.push({ issue: row.issue, key: row.key, verdict: found ? 'flat' : 'moved', measured: null })
      continue
    }
    const now = read(row)
    if (now === undefined) continue
    judged.push(
      now === null
        ? { issue: row.issue, key: row.key, verdict: 'unmeasured', measured: null }
        : {
            issue: row.issue,
            key: row.key,
            verdict: movedDown(row.figure, now, row.direction ?? 'down'),
            measured: now,
          },
    )
  }
  return judged
}

const num = (value: number): string => {
  const text = value.toFixed(2)
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text
}

/**
 * What a finding says when its key was filed before and that Issue closed: the Issue, the figure it was filed against, the
 * figure now, and what the earlier one did. Null for a key with no closed Issue. `previous` carries any verdict judged this pass.
 */
export function lastTime(previous: ClosedFinding | undefined, now: number | null): string | null {
  if (!previous) return null
  const was = previous.figure === null ? 'no figure' : `figure ${num(previous.figure)}`
  const closed = previous.outcome === 'done' || previous.outcome === 'healed' ? '' : `, closed ${previous.outcome}`
  const verdict = previous.verdict === null ? '' : ` (${previous.verdict})`
  return `Last time: Issue ${previous.issue} at ${was}, now ${now === null ? 'no figure' : num(now)}${closed}${verdict}.`
}

/** The newest closed Issue of each key. */
export function newestByKey(rows: readonly ClosedFinding[]): Map<string, ClosedFinding> {
  const newest = new Map<string, ClosedFinding>()
  for (const row of rows) {
    const seen = newest.get(row.key)
    if (
      !seen ||
      row.filedAt > seen.filedAt ||
      (row.filedAt.getTime() === seen.filedAt.getTime() && row.issue > seen.issue)
    )
      newest.set(row.key, row)
  }
  return newest
}
