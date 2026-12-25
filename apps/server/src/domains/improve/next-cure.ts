/**
 * The cure of the present limit goes first by itself, one at a time (plan row overview/ov-next-cure): what a finding of the
 * loop cures, which limit has stood long enough, which Issue gets the place, and which one `GET /v1/limit` shows. Pure.
 */

import { type CureLimit, isCureLimit, LIMIT_NOW_STALE_MS, type LimitCureState } from '@software-factory/contract'
import { type IssueId, issueNumber } from '../../kernel/ids.ts'

const HOUR_MS = 3_600_000
/** A limit of this minute that has stood this long wants its cure. */
const LIMIT_STOOD_MS = HOUR_MS
/** Or one that was the limit of this many of the last `JUDGED_HOURS` judged hours. */
const LIMIT_HOURS_HELD = 2
export const JUDGED_HOURS = 3
/** An hour is judged 90 minutes after it ends: older judged hours say nothing about now. */
const JUDGED_STALE_MS = 5 * HOUR_MS

/** What a finding of the throughput loop cures, read from its figure; null: nothing. */
export function findingCure(kpi: string, subject: string): CureLimit | null {
  const of = (kind: CureLimit['kind']): CureLimit => ({ kind, project: null })
  // the review's questions to the owner are filed under the figure they ask about, and repair nothing (`itemSubject`)
  if (subject.startsWith('revert-ask:') || subject.startsWith('mute-finder:')) return null
  switch (kpi) {
    case 'queued_minutes':
      return subject === 'memory' ? of('memory') : subject === 'account' ? of('accounts') : null
    case 'kept_home_minutes':
    case 'failed_run_minutes':
    case 'slot_minutes_per_issue':
      return of('processor')
    case 'step_peak_mib':
    case 'process_growth_mib':
    case 'tenant_class_mib':
    case 'tenant_growth_mib':
      return of('memory')
    default:
      return null
  }
}

export interface PresentLimit {
  kind: string
  project: string | null
  since: Date
  seenAt: Date
}

export interface JudgedHour {
  hour: Date
  kind: string
  project: string | null
}

/**
 * The limits that have stood long enough, the one of this minute first: it has held for an hour, or a kind was the limit
 * of two of the last three judged hours.
 */
export function standingLimits(input: {
  now: Date
  present: PresentLimit | null
  /** the newest judged hours, newest first */
  hours: readonly JudgedHour[]
}): CureLimit[] {
  const { now, present, hours } = input
  const found: CureLimit[] = []
  const add = (kind: string, project: string | null): void => {
    if (isCureLimit(kind) && !found.some((limit) => limit.kind === kind && limit.project === project))
      found.push({ kind, project })
  }
  if (
    present &&
    now.getTime() - present.seenAt.getTime() <= LIMIT_NOW_STALE_MS &&
    now.getTime() - present.since.getTime() >= LIMIT_STOOD_MS
  )
    add(present.kind, present.project)
  const last = hours.slice(0, JUDGED_HOURS)
  const [newest] = last
  if (newest && now.getTime() - newest.hour.getTime() <= JUDGED_STALE_MS) {
    for (const { kind, project } of last) {
      if (last.filter((h) => h.kind === kind).length >= LIMIT_HOURS_HELD) add(kind, project)
    }
  }
  return found
}

/** One thing an Issue cures: what a person said, or what its finding's figure says. */
export interface Cure extends CureLimit {
  issue: IssueId
}

/** A cure of one project says nothing about another's limit; a limit of no project takes every cure of its kind. */
export const curesLimit = (cure: CureLimit, limit: CureLimit): boolean =>
  cure.kind === limit.kind && (cure.project === null || limit.project === null || cure.project === limit.project)

const byNumber = (a: IssueId, b: IssueId): number => issueNumber(a) - issueNumber(b)

/**
 * The Issue the rule puts first, or null: one automatic entry at a time, then the oldest Issue that cures the first
 * standing limit, that nothing but capacity holds, and whose place was never taken back.
 */
export function chooseCure(input: {
  limits: readonly CureLimit[]
  cures: readonly Cure[]
  /** an entry the rule made is open */
  autoOpen: boolean
  /** the unstarted Issues nothing but capacity holds, not in `queue next` already */
  free: ReadonlySet<IssueId>
  undone: ReadonlySet<IssueId>
}): { issue: IssueId; limit: CureLimit } | null {
  if (input.autoOpen) return null
  for (const limit of input.limits) {
    const [issue] = input.cures
      .filter((cure) => curesLimit(cure, limit) && input.free.has(cure.issue) && !input.undone.has(cure.issue))
      .map((cure) => cure.issue)
      .toSorted(byNumber)
    if (issue) return { issue, limit }
  }
  return null
}

/** An Issue that cures the present limit, as `GET /v1/limit` ranks it. */
export interface CureIssue {
  issue: IssueId
  state: LimitCureState
  since: Date | null
  auto: boolean
  undone: boolean
}

const SHOWN_FIRST: readonly LimitCureState[] = ['next', 'building', 'live', 'waiting']

/** The cure the read names, and the further open ones: what is next, then what is built, then what shipped, then the oldest. */
export function shownCure(issues: readonly CureIssue[]): { cure: CureIssue | null; others: CureIssue[] } {
  const sorted = issues.toSorted(
    (a, b) =>
      SHOWN_FIRST.indexOf(a.state) - SHOWN_FIRST.indexOf(b.state) ||
      // the newest shipped one, the oldest of every other state
      (a.state === 'live' && b.state === 'live' ? (b.since?.getTime() ?? 0) - (a.since?.getTime() ?? 0) : 0) ||
      byNumber(a.issue, b.issue),
  )
  const [cure = null, ...rest] = sorted
  return { cure, others: rest.filter((one) => one.state !== 'live').toSorted((a, b) => byNumber(a.issue, b.issue)) }
}
