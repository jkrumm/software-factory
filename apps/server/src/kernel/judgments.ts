import {
  type AnswerOutcome,
  type JudgmentAnswer,
  type JudgmentLedger,
  type LedgerJudge,
  judgeOverTheLine,
} from '@software-factory/contract'

// What became of a judge's answers, judged from the events that followed (`read/judgments.ts`). Pure: the read hands it rows.

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** How long after its answer each judge's answer is watched, in ms: an answer nothing contradicted by then stood. */
export const HORIZON_MS = {
  /** the Issue moved, or its lead started a turn, this soon after a wake or a requeue */
  stewardMoved: 30 * MINUTE,
  /** the Issue stalled again with the same first line of its stall text within this long */
  stewardStalled: DAY,
  /** a dismissed fingerprint, a split-off amend, a turned-away or not-needed Errand came back */
  raisedAgain: 14 * DAY,
} as const

/** Every ledger judge in the order the screen shows them, with what it is called and the rule that says an answer did not stand. */
const LEDGER: Readonly<Record<LedgerJudge, { label: string; rule: string }>> = {
  steward: {
    label: 'The steward (stalled Issues)',
    rule: 'after a wake or requeue the Issue neither moved nor had its lead start a turn within 30 minutes, or stalled again with the same first line of its stall text within a day; other actions are not judged',
  },
  triage: {
    label: 'Triage (amends, covered asks and edges)',
    rule: 'an amend whose words came back as their own Issue within 14 days, an ask it found covered that came back as work within 14 days, or an edge whose Issues touched no file in common',
  },
  screen: {
    label: 'The screen (quarantined signals)',
    rule: 'a dismissed signal came back as an Issue of its own, or was promoted, within 14 days',
  },
  errand: {
    label: 'The Errand screen (turned away)',
    rule: 'the same need was raised again within 14 days of the turn-away',
  },
  errandNeeded: {
    label: 'The Errand check (closed as not needed)',
    rule: 'the same need was raised again within 14 days of the close',
  },
}

const DID_NOT_STAND: ReadonlySet<AnswerOutcome> = new Set(['overruled', 'raised_again'])

/** The share of decided answers that did not stand; null when none was decided. */
function shareOf(stood: number, didNotStand: number): number | null {
  const decided = stood + didNotStand
  return decided === 0 ? null : didNotStand / decided
}

const NEWEST = 3

/** One judge's ledger from its answers (any order): counts by outcome, the share and the `newest` (three) that did not stand. */
export function foldAnswers(judge: LedgerJudge, rows: readonly JudgmentAnswer[], newest = NEWEST): JudgmentLedger {
  const stood = rows.filter((row) => row.outcome === 'stood').length
  const failed = rows.filter((row) => DID_NOT_STAND.has(row.outcome))
  return {
    judge,
    label: LEDGER[judge].label,
    rule: LEDGER[judge].rule,
    answers: rows.length,
    decided: stood + failed.length,
    stood,
    didNotStand: failed.length,
    unknown: rows.length - stood - failed.length,
    share: shareOf(stood, failed.length),
    newest: failed.toSorted((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, newest),
  }
}

/** Whether a judge's ledger is a finding (`judgeOverTheLine`, the one rule `factory read judgments` shares). */
export const isFinding = (ledger: Pick<JudgmentLedger, 'stood' | 'didNotStand' | 'share'>): boolean =>
  judgeOverTheLine(ledger)

/**
 * The line a request carries when triage took it for a closed Issue and it is filed all the same. It is appended to the
 * signal's text (`app/intake-signals.ts`), and the judge ledger reads it back (`SETTLED_PATTERN`): change them together.
 */
export const settledLine = (closed: string, how: string, reason: string | undefined): string =>
  `Triage took this for ${closed}, ${how}${reason ? `: ${reason}` : ''}. Look there first; if nothing is left to do, close this one dropped.`

/**
 * A Postgres regular expression for a text ending in `settledLine`, its capture the closed Issue. A reason may hold line
 * breaks, and words quoted higher up are not the line: the leading greedy part takes the last one.
 */
export const SETTLED_PATTERN = String.raw`^(?:.*\n\n)?Triage took this for (issue_[0-9]+), closed.*Look there first; if nothing is left to do, close this one dropped\.$`
