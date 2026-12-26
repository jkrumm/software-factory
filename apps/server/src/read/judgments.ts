import type { SQL } from 'bun'
import * as z from 'zod'
import {
  ANSWER_OUTCOMES,
  type AnswerOutcome,
  type JudgmentAnswer,
  type JudgmentsModel,
  LEDGER_JUDGES,
  type LedgerJudge,
  STALL_CAUSES,
  THRESHOLDS,
} from '@software-factory/contract'
import { isCut } from '../kernel/epoch.ts'
import { foldAnswers, HORIZON_MS, SETTLED_PATTERN } from '../kernel/judgments.ts'
import { callAnswer } from '../adapters/postgres/call-store.ts'
import { scrub } from '../kernel/scrub.ts'
import { boundedRead } from './bounded.ts'
import { edgeFacts } from './edge-need.ts'
import { windowOf } from './stats.ts'
import { isWorkRepo, loadOpenProjects, REDACTED_SUMMARY } from './work.ts'

/**
 * The judge ledger: what became of each judge's answers, read from the events that followed, with no column of its own
 * (`docs/architecture.md`, "The judge ledger"). Each judge has one SQL expression, `outcomeOf`, that says from the stored
 * facts whether an answer stood, was overruled, or came back (`raised_again`); an answer whose horizon has not passed and
 * that nothing contradicted is `unknown` and is left out of the share. The case file's precedents use the same expressions.
 */

/** Rows read per judge: a window of the busiest judge (the screen) is hundreds, never this many. */
const CAP = 5_000
const TEXT = 300
/** The steward's checked lines keep their line breaks and their own length (`StewardAnswer.checked`). */
const CHECKED = 4_000

const secs = (ms: number): number => ms / 1000

/**
 * The outcome of one answer as a SQL expression over the aliases of its table (`c` loop_calls, `s` intake_signals, `e`
 * errands); `now` is when the read runs.
 */
export function outcomeOf(sql: SQL, judge: LedgerJudge, now: Date) {
  switch (judge) {
    case 'steward':
      // the stall is that of the subject's version (`wait:<version>[:turn<n>]`); a repeat is the same stall when its first line says
      // the same (digits masked, as a window or a time moves on). A call about an idle lead, whose Issue is still working, names no
      // stall event there: its repeat is any `unreported` stall (`app/loops/steward.ts`)
      return sql`CASE
        WHEN c.loop <> 'steward' OR c.outcome IS DISTINCT FROM 'answered' OR ${callAnswer(sql)}->>'action' NOT IN ('wake', 'requeue') THEN 'unknown'
        WHEN EXISTS (SELECT 1 FROM factory.issue_events r
          WHERE r.issue_id = c.issue_id AND r.result = 'applied' AND r.to_state = 'waiting' AND r.from_state IS DISTINCT FROM 'waiting'
            AND r.at > c.finished_at AND r.at <= c.finished_at + make_interval(secs => ${secs(HORIZON_MS.stewardStalled)}::float8)
            AND r.wait->>'reason' IN ${sql([...STALL_CAUSES])}
            AND COALESCE(${stallLine(sql, sql`r.wait`)} = (SELECT ${stallLine(sql, sql`w.wait`)} FROM factory.issue_events w
              WHERE w.issue_id = c.issue_id AND w.result = 'applied' AND w.to_state = 'waiting'
                AND w.wait->>'reason' IN ${sql([...STALL_CAUSES])}
                AND w.version = substring(c.subject from '^wait:([0-9]+)')::int LIMIT 1), r.wait->>'reason' = 'unreported')) THEN 'raised_again'
        WHEN EXISTS (SELECT 1 FROM factory.issue_events m
          WHERE m.issue_id = c.issue_id AND m.result = 'applied' AND m.kind <> 'woken' AND m.to_state IS DISTINCT FROM m.from_state
            AND m.at > c.finished_at AND m.at <= c.finished_at + make_interval(secs => ${secs(HORIZON_MS.stewardMoved)}::float8)) THEN 'stood'
        WHEN EXISTS (SELECT 1 FROM factory.lead_hook_events h
          WHERE h.issue_id = c.issue_id AND h.kind = 'turn_started'
            AND h.at > c.finished_at AND h.at <= c.finished_at + make_interval(secs => ${secs(HORIZON_MS.stewardMoved)}::float8)) THEN 'stood'
        WHEN c.finished_at + make_interval(secs => ${secs(HORIZON_MS.stewardMoved)}::float8) <= ${now} THEN 'overruled'
        ELSE 'unknown' END`
    case 'triage':
      // an amend of a signal stood unless the same words came back as an Issue of their own; an ask it found covered stood unless
      // the same alert came back as work (the dismissal rule of the screen). A settled verdict is filed all the same
      // (`SETTLED_PATTERN`): the same rule, counted from its filing
      return sql`CASE
        WHEN s.state = 'filed' AND s.text ~ ${SETTLED_PATTERN} THEN ${raisedAsWork(sql, now, sql`s.received_at`)}
        WHEN s.state = 'amended' THEN CASE
          WHEN EXISTS (SELECT 1 FROM factory.intake_signals t
            WHERE t.source = s.source AND t.fingerprint = s.fingerprint AND t.state = 'filed'
              AND t.received_at > s.received_at AND t.received_at <= s.received_at + make_interval(secs => ${secs(HORIZON_MS.raisedAgain)}::float8)) THEN 'raised_again'
          WHEN s.received_at + make_interval(secs => ${secs(HORIZON_MS.raisedAgain)}::float8) <= ${now} THEN 'stood'
          ELSE 'unknown' END
        ELSE ${dismissalOutcome(sql, now, 'triage')} END`
    case 'screen':
      // came back as work: its own Issue, or a promotion (by whoever). A repeat that only noted an open Issue (`amended`, `incident`) is
      // the alert firing again, which a dismissal does not say is wrong (on the first live read every repeat of one dismissed alert counted)
      return dismissalOutcome(sql, now, 'screen')
    case 'errand':
      return raisedAgain(sql, now, 'errand')
    case 'errandNeeded':
      return raisedAgain(sql, now, 'errandNeeded')
  }
}

/**
 * A stall's first line with its digits masked: the gate it names is the same stall on a repeat, a wall's window or an idle lead's time is not.
 */
function stallLine(sql: SQL, wait: unknown) {
  return sql`regexp_replace(split_part(COALESCE(${wait}->>'detail', ''), chr(10), 1), '[0-9]+', '#', 'g')`
}

/**
 * A signal dismissed by `by` (`triage` or `screen`): it stood unless the same fingerprint came back as an Issue or a promotion. A
 * dismissal by anyone else, an old `judge` row included, is not this judge's to say: unknown.
 */
function dismissalOutcome(sql: SQL, now: Date, by: 'triage' | 'screen') {
  return sql`CASE
    WHEN s.state IS DISTINCT FROM 'dismissed' OR s.dismissed_by IS DISTINCT FROM ${by}::text THEN 'unknown'
    ELSE ${raisedAsWork(sql, now, sql`s.dismissed_at`)} END`
}

/** Judged `at`: the same fingerprint coming back as work within the horizon is `raised_again`, else it stood once that passed. */
function raisedAsWork(sql: SQL, now: Date, at: unknown) {
  return sql`CASE
    WHEN EXISTS (SELECT 1 FROM factory.intake_signals t
      WHERE t.source = s.source AND t.fingerprint = s.fingerprint AND t.state IN ('filed', 'promoted')
        AND t.received_at > ${at} AND t.received_at <= ${at} + make_interval(secs => ${secs(HORIZON_MS.raisedAgain)}::float8)) THEN 'raised_again'
    WHEN ${at} + make_interval(secs => ${secs(HORIZON_MS.raisedAgain)}::float8) <= ${now} THEN 'stood'
    ELSE 'unknown' END`
}

/**
 * An Errand closed by a judge (`at`, `when`): it stood unless the same need, in the same repo, was raised again within the
 * horizon (the same match key, or the same one-line ask).
 */
function raisedAgain(sql: SQL, now: Date, kind: 'errand' | 'errandNeeded') {
  const turned = kind === 'errand'
  const at = turned ? sql`e.turned_away_at` : sql`e.done_at`
  const when = turned ? sql`e.screen_by = 'judge'` : sql`e.closed_by = 'judge' AND e.closed_kind = 'not_needed'`
  return sql`CASE
    WHEN NOT COALESCE(${when}, false) OR ${at} IS NULL THEN 'unknown'
    WHEN EXISTS (SELECT 1 FROM factory.errands f
      LEFT JOIN factory.issues fi ON fi.id = f.issue_id
      LEFT JOIN factory.issues ei ON ei.id = e.issue_id
      WHERE f.id <> e.id AND f.raised_at > ${at} AND f.raised_at <= ${at} + make_interval(secs => ${secs(HORIZON_MS.raisedAgain)}::float8)
        AND fi.repo IS NOT DISTINCT FROM ei.repo
        AND ((e.match_key IS NOT NULL AND f.match_key = e.match_key) OR lower(f.summary) = lower(e.summary))) THEN 'raised_again'
    WHEN ${at} + make_interval(secs => ${secs(HORIZON_MS.raisedAgain)}::float8) <= ${now} THEN 'stood'
    ELSE 'unknown' END`
}

const Row = z.object({
  at: z.coerce.date(),
  issue: z.string().nullable(),
  repo: z.string().nullable(),
  subject: z.string().nullable(),
  answer: z.string().nullable(),
  /** the steward's rows only */
  checked: z.string().nullish(),
  outcome: z.enum(ANSWER_OUTCOMES),
})

const EdgeRow = z.object({
  at: z.coerce.date(),
  issue: z.string(),
  repo: z.string().nullable(),
  after: z.string(),
  removed: z.boolean(),
  removalKind: z.string().nullable(),
  outcome: z.enum(ANSWER_OUTCOMES),
})

const words = (text: string | null): string =>
  scrub(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TEXT)

interface Span {
  from: Date
  to: Date
  now: Date
}

/** The answers of one judge given in `[from, to)`, newest first, each with its outcome. */
async function answersOf(
  tx: SQL,
  judge: LedgerJudge,
  span: Span,
): Promise<(JudgmentAnswer & { repo: string | null })[]> {
  const { from, to, now } = span
  const outcome = outcomeOf(tx, judge, now)
  let rows: unknown[] = []
  switch (judge) {
    case 'steward':
      rows = await tx`
        SELECT c.finished_at AS at, c.issue_id AS issue, i.repo,
          COALESCE(f.payload->>'title', c.issue_id) AS subject,
          (${callAnswer(tx)}->>'action') || ': ' || COALESCE(${callAnswer(tx)}->>'reason', '') AS answer,
          ${callAnswer(tx)}->>'checked' AS checked, ${outcome} AS outcome
        FROM factory.loop_calls c
        JOIN factory.issues i ON i.id = c.issue_id
        LEFT JOIN factory.issue_events f ON f.issue_id = c.issue_id AND f.kind = 'filed' AND f.version = 1
        WHERE c.loop = 'steward' AND c.outcome = 'answered'
          AND c.finished_at >= ${from} AND c.finished_at < ${to}
        ORDER BY c.finished_at DESC LIMIT ${CAP}`
      break
    case 'triage': {
      // an amend of a signal, an ask filed as settled by a closed Issue and an ask found covered: a subject (source and fingerprint) is one answer in the window, its first
      const signals: unknown[] = await tx`
        SELECT * FROM (
          SELECT DISTINCT ON (s.source, COALESCE(s.fingerprint, s.id))
            COALESCE(s.dismissed_at, s.received_at) AS at, s.issue_id AS issue, s.repo, s.title AS subject,
            CASE s.state WHEN 'amended' THEN 'amended into ' || s.issue_id
              WHEN 'filed' THEN 'filed as ' || s.issue_id || ', settled by ' || substring(s.text from ${SETTLED_PATTERN})
              ELSE 'dismissed: ' || COALESCE(s.dismissed_reason, '') END AS answer,
            ${outcome} AS outcome
          FROM factory.intake_signals s
          WHERE (s.state = 'amended' AND s.key IS NULL AND s.issue_id IS NOT NULL AND s.received_at >= ${from} AND s.received_at < ${to})
            OR (s.state = 'filed' AND s.text ~ ${SETTLED_PATTERN} AND s.received_at >= ${from} AND s.received_at < ${to})
            OR (s.state = 'dismissed' AND s.dismissed_by = 'triage' AND s.dismissed_at >= ${from} AND s.dismissed_at < ${to})
          ORDER BY s.source, COALESCE(s.fingerprint, s.id), COALESCE(s.dismissed_at, s.received_at)) first
        ORDER BY first.at DESC LIMIT ${CAP}`
      rows = [...signals, ...(await edgeAnswers(tx, 'triage', span))]
      break
    }
    case 'screen':
      // one answer per subject (source and fingerprint) in the window, its first dismissal; an old `judge` row is listed here as unknown (it is neither judge's to decide)
      rows = await tx`
        SELECT * FROM (
          SELECT DISTINCT ON (s.source, COALESCE(s.fingerprint, s.id))
            s.dismissed_at AS at, s.issue_id AS issue, s.repo, s.title AS subject,
            'dismissed: ' || COALESCE(s.dismissed_reason, '') AS answer, ${outcome} AS outcome
          FROM factory.intake_signals s
          WHERE s.state = 'dismissed' AND s.dismissed_by IN ('screen', 'judge') AND s.dismissed_at >= ${from} AND s.dismissed_at < ${to}
          ORDER BY s.source, COALESCE(s.fingerprint, s.id), s.dismissed_by = 'screen' DESC, s.dismissed_at) first
        ORDER BY first.at DESC LIMIT ${CAP}`
      break
    case 'errand':
      rows = await tx`
        SELECT e.turned_away_at AS at, e.issue_id AS issue, i.repo, e.summary AS subject,
          'turned away: ' || COALESCE(e.screen_note, '') AS answer, ${outcome} AS outcome
        FROM factory.errands e
        LEFT JOIN factory.issues i ON i.id = e.issue_id
        WHERE e.screen_by = 'judge' AND e.turned_away_at >= ${from} AND e.turned_away_at < ${to}
        ORDER BY e.turned_away_at DESC LIMIT ${CAP}`
      break
    case 'errandNeeded':
      rows = await tx`
        SELECT e.done_at AS at, e.issue_id AS issue, i.repo, e.summary AS subject,
          'not needed: ' || COALESCE(e.done_note, '') AS answer, ${outcome} AS outcome
        FROM factory.errands e
        LEFT JOIN factory.issues i ON i.id = e.issue_id
        WHERE e.closed_by = 'judge' AND e.closed_kind = 'not_needed' AND e.done_at >= ${from} AND e.done_at < ${to}
        ORDER BY e.done_at DESC LIMIT ${CAP}`
      break
  }
  return rows
    .map((raw) => Row.parse(raw))
    .map((row) => {
      const checked = scrub(row.checked ?? '')
        .trim()
        .slice(0, CHECKED)
      return {
        at: row.at.toISOString(),
        issue: row.issue,
        repo: row.repo,
        subject: words(row.subject),
        answer: words(row.answer),
        outcome: row.outcome,
        ...(checked ? { checked } : {}),
      }
    })
}

/**
 * What became of an edge: taken back because the Issues share no file, or touching none, was overruled; needed stood; the rest is
 * not known yet. A removal for `owner_wait` says nothing of the edge (the blocker waited on the owner): it is read as if it stayed.
 */
const edgeOutcome = (sql: SQL) =>
  sql`CASE WHEN f.removal_kind = 'disjoint' THEN 'overruled' WHEN f.measured AND f.shared THEN 'stood' WHEN f.measured THEN 'overruled' ELSE 'unknown' END`

/**
 * The edges one source (`triage`; the queue loop's too, before it left) added in `[from, to)`, each with its outcome: the one expression the ledger
 * and the case file's precedents share. `issues` keeps the edges of those Issues only.
 */
export async function edgeOutcomes(
  tx: SQL,
  options: { source: 'triage'; from: Date; to: Date; issues?: readonly string[] },
): Promise<
  {
    at: Date
    issue: string
    repo: string | null
    after: string
    removed: boolean
    removalKind: string | null
    outcome: AnswerOutcome
  }[]
> {
  const { source, from, to, issues } = options
  if (issues?.length === 0) return []
  const rows: unknown[] = await tx`
    SELECT f.added_at AS at, f.issue_id AS issue, i.repo, f.after_issue AS after, f.removed, f.removal_kind AS "removalKind", ${edgeOutcome(tx)} AS outcome
    FROM (${edgeFacts(tx, { from, to }, issues)}) f
    JOIN factory.issues i ON i.id = f.issue_id
    WHERE f.source = ${source}
    ORDER BY f.added_at DESC LIMIT ${CAP}`
  return rows.map((raw) => EdgeRow.parse(raw))
}

/** The edges one source added in the window, as answers. */
async function edgeAnswers(tx: SQL, source: 'triage', { from, to }: Span): Promise<unknown[]> {
  const edges = await edgeOutcomes(tx, { source, from, to })
  return edges.map((edge) => ({
    at: edge.at,
    issue: edge.issue,
    repo: edge.repo,
    subject: `${edge.issue} waits for ${edge.after}`,
    answer: `edge added by ${source}${edge.removed ? `, taken back (${edge.removalKind})` : ''}`,
    outcome: edge.outcome,
  }))
}

/**
 * What became of a loop call by the edges it added: one overruled edge overrules it, else one that stood lets it stand.
 * `edges` are the edges of the call's Issue added while the call ran.
 */
export function callOutcome(edges: readonly { outcome: AnswerOutcome }[]): AnswerOutcome {
  if (edges.some((edge) => edge.outcome === 'overruled')) return 'overruled'
  return edges.some((edge) => edge.outcome === 'stood') ? 'stood' : 'unknown'
}

/**
 * The ledger of every judge over the last `days` days (cut at the counting epoch): its answers by what became of them, the
 * share that did not stand, and the newest that did not (three, or `newest`). `redact` hides the words of a work repo's answers.
 */
export function readJudgments(
  sql: SQL,
  options: { now: Date; days: number; epoch?: Date | null; redact?: boolean; newest?: number },
): Promise<JudgmentsModel> {
  const { now, days } = options
  const w = windowOf(now, days)
  const since = isCut(w.from, options.epoch ?? null) ? (options.epoch ?? null) : null
  const span = { from: since ?? w.from, to: w.to, now }
  return boundedRead(sql, 30_000, async (tx) => {
    const open = options.redact ? await loadOpenProjects(tx) : []
    const judges = []
    for (const judge of LEDGER_JUDGES) {
      const rows = (await answersOf(tx, judge, span)).map(({ repo, checked, ...row }) => {
        // a case with no repo may be about a work repo
        if (options.redact && (repo === null || isWorkRepo(repo, open)))
          return { ...row, subject: REDACTED_SUMMARY, answer: '' }
        return checked ? { ...row, checked } : row
      })
      judges.push(foldAnswers(judge, rows, options.newest))
    }
    return {
      at: now.toISOString(),
      days,
      window: { from: span.from.toISOString(), to: span.to.toISOString() },
      since: since?.toISOString() ?? null,
      findingShare: THRESHOLDS.judges.share,
      findingMinAnswers: THRESHOLDS.judges.minAnswers,
      judges,
    }
  })
}
