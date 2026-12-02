import type { SQL } from 'bun'
import * as z from 'zod'
import type { ChainModel, NeedItem, NeedKind, NeedsModel, OwnerLoad } from '@software-factory/contract'
import {
  ERRAND_NEEDS,
  INTAKE_KINDS,
  PLAN_SHIPPED_OUTCOMES,
  UNSTARTED_ISSUE_STATES,
  YOURS_KINDS,
} from '@software-factory/contract'
import { readChain } from './chain.ts'
import { holdsOf, nodeName } from './holds.ts'
import { readOwnerLoad } from './kpis.ts'
import {
  CHECK_BROKEN_NOTE,
  RUN_STATUSES,
  SCREEN_WAIT_LINES,
  SCREEN_WAITS,
  STILL_NEEDED_NOTE,
  triedLine,
} from '../kernel/run.ts'
import { hostOf } from '../kernel/hands.ts'
import { readLongWaits } from './long-waits.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { type SeatTable, readLeadSeats } from './seats.ts'
import { readSetByYou, type ScopedSetting, settingsModel } from './set-by-you.ts'
import { specAtOwner } from './spec-path.ts'
import { DEFAULT_LONG_WAIT_MS } from './needs-settings.ts'
import { plain } from './words.ts'
import { isWorkRepo, loadOpenProjects, type OpenProject, REDACTED_SUMMARY, REDACTED_TITLE } from './work.ts'

export { isWorkRepo, REDACTED_SUMMARY, REDACTED_TITLE }

/** Waiting longer than this is stale. */
const STALE_MS = 24 * 3_600_000

/** A need with the scope the redaction needs; the scope never leaves the server. */
export type ScopedNeed = Omit<NeedItem, 'redacted'> & { work: boolean }

type Unseated = Omit<ScopedNeed, 'seat' | 'holds'>

export interface ScopedNeeds {
  at: Date
  load: OwnerLoad
  items: ScopedNeed[]
  setByYou: ScopedSetting[]
}

const KIND_ORDER: readonly NeedKind[] = ['decision', 'review', 'errand', 'held_signal', 'long_wait']

/** The needs as the contract has them; for the read token every work-repo item loses its title and summary. */
export function needsModel(needs: ScopedNeeds, options: { redact: boolean }): NeedsModel {
  const items = needs.items.map(({ work, ...item }): NeedItem => {
    const hide = options.redact && work
    return {
      ...item,
      title: hide ? REDACTED_TITLE : item.title,
      summary: hide ? REDACTED_SUMMARY : item.summary,
      judge: hide ? null : item.judge,
      command: hide ? null : item.command,
      sourceLink: hide ? null : item.sourceLink,
      tried: hide ? null : item.tried,
      redacted: hide,
    }
  })
  const count = (kind: NeedKind) => items.filter((item) => item.kind === kind).length
  const sum = (kinds: readonly NeedKind[]) => kinds.reduce((total, kind) => total + count(kind), 0)
  return {
    at: needs.at.toISOString(),
    load: needs.load,
    items,
    counts: {
      decision: count('decision'),
      review: count('review'),
      errand: count('errand'),
      held_signal: count('held_signal'),
      long_wait: count('long_wait'),
      yours: sum(YOURS_KINDS),
      intake: sum(INTAKE_KINDS),
    },
    setByYou: settingsModel(needs.setByYou, options),
  }
}

/** A quarantined signal's source in a person's word: the origin's, or what the tool watches; never the tool's own name. */
function sourceWords(source: string, origin: string): string {
  if (source === 'kuma') return 'an uptime check'
  if (source === 'launchd') return 'a background job'
  if (source === 'hyperdx') return 'the application'
  if (source === 'github' || source === 'checks') return 'GitHub'
  if (source.startsWith('feedback')) return 'feedback'
  if (source.startsWith('owner')) return 'you'
  return origin
}

/**
 * The repo the Judge's note on an unrouted monitor names: the one open project whose name the note mentions as a whole
 * word; none, or more than one, is no proposal (the owner types the repo).
 */
function proposalOf(note: string | null, open: readonly OpenProject[]): string | null {
  if (note === null) return null
  const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const named = open.filter((p) => new RegExp(`(?<![\\w-])${escaped(p.name)}(?![\\w-])`, 'i').test(note))
  return named.length === 1 ? (named[0]?.name ?? null) : null
}

const DecisionRow = z.object({
  id: z.string(),
  issue_id: z.string(),
  repo: z.string(),
  question: z.string(),
  artifact_id: z.string().nullable(),
  recommendation: z.string(),
  asked_at: z.date(),
  no_answer: z.object({ default: z.string().nullable().optional(), waitMinutes: z.number().nullable().optional() }),
  judge: z.string().nullable(),
  origin: z.string().nullable(),
})

const ReviewRow = z.object({
  issue_id: z.string(),
  repo: z.string(),
  artifact_id: z.string(),
  title: z.string().nullable(),
  kind: z.string().nullable(),
  summary: z.string().nullable(),
  at: z.date(),
  origin: z.string().nullable(),
  /** an owner gate: no default is taken, so the card says so */
  gate: z.boolean(),
})

const ErrandRow = z.object({
  id: z.string(),
  issue_id: z.string().nullable(),
  repo: z.string().nullable(),
  summary: z.string(),
  detail: z.string().nullable(),
  raised_at: z.date(),
  screen_note: z.string().nullable(),
  origin: z.string().nullable(),
  source: z.string().nullable(),
  command: z.string().nullable(),
  host: z.enum(['macbook', 'iphone', 'portal', 'any']).nullable(),
  run_status: z.enum(RUN_STATUSES).nullable(),
  run_exit: z.number().int().nullable(),
  run_at: z.date().nullable(),
  run_attempts: z.number().int(),
  run_head: z.string().nullable(),
  check_at: z.date().nullable(),
  check_note: z.string().nullable(),
  screen_wait: z.enum(SCREEN_WAITS).nullable(),
  need: z.enum(ERRAND_NEEDS).nullable(),
  joined: z.number().int(),
  joined_issues: z.array(z.string()),
})

/** What the last attempt at an Errand said, newest first: a run that came back unsuccessful, or a check that overruled a done. */
function triedOf(row: z.infer<typeof ErrandRow>): string | null {
  const run =
    row.run_status && row.run_at
      ? {
          at: row.run_at,
          line: triedLine({
            status: row.run_status,
            exit: row.run_exit,
            head: row.run_head ?? '',
            attempts: row.run_attempts,
          }),
        }
      : null
  const check =
    (row.check_note?.startsWith(STILL_NEEDED_NOTE) || row.check_note?.startsWith(CHECK_BROKEN_NOTE)) && row.check_at
      ? { at: row.check_at, line: row.check_note }
      : null
  const latest = run && check ? (run.at.getTime() >= check.at.getTime() ? run : check) : (run ?? check)
  return latest ? plain(latest.line, 300) : null
}

const SignalRow = z.object({
  id: z.string(),
  repo: z.string().nullable(),
  title: z.string(),
  text: z.string(),
  received_at: z.date(),
  issue_id: z.string().nullable(),
  screen_note: z.string().nullable(),
  origin: z.string(),
  source: z.string(),
  link: z.string().nullable(),
  /** the monitor of a signal that is a monitor down with no route */
  unrouted_monitor: z.string().nullable(),
})

/**
 * The rows that are the owner's to act on: Decisions (the owner's step is open, or a default still runs down its wait), Concepts and Specs under review, open Errands (a lead's, whose Issue is still
 * open, and requests no Issue raised). `read needs` draws them and `read overview` counts them, so the two give one number.
 * Age takes nothing off. Read-only SQL.
 */
async function readYoursRows(sql: SQL): Promise<{ decisions: unknown[]; reviews: unknown[]; errands: unknown[] }> {
  const decisions: unknown[] = await sql`
    SELECT d.id, d.issue_id, d.repo, d.question, d.artifact_id, d.recommendation, d.asked_at, d.no_answer,
      (SELECT j.detail FROM factory.decision_steps j WHERE j.decision_id = d.id AND j.step = 'judge') AS judge,
      (SELECT f.payload->>'origin' FROM factory.issue_events f WHERE f.issue_id = d.issue_id AND f.kind = 'filed' AND f.version = 1) AS origin
    FROM factory.decisions d
    WHERE d.answered_at IS NULL AND d.withdrawn_at IS NULL
      AND (
        EXISTS (SELECT 1 FROM factory.decision_steps s WHERE s.decision_id = d.id AND s.step = 'owner' AND s.outcome = 'open')
        -- a default still running down its wait records no owner step (and pages no one), but the Issue waits on the owner and
        -- he can answer now
        OR d.no_answer->>'default' IS NOT NULL
      )
    ORDER BY d.asked_at DESC, d.id DESC`
  // A Spec its filer attached holds its Issue in the queue, not in a wait: it is under review while it has no verdict on
  // its latest revision and the Issue has no lead yet (the same predicate as `spec_pending` in `read/planning.ts`).
  const reviews: unknown[] = await sql`
    SELECT * FROM (
      SELECT i.id AS issue_id, i.repo, e.wait->'holds'->>'id' AS artifact_id, a.title, a.kind,
        e.wait->'holds'->>'summary' AS summary, e.at,
        (SELECT f.payload->>'origin' FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1) AS origin,
        EXISTS (SELECT 1 FROM factory.issue_events g WHERE g.issue_id = i.id AND g.kind = 'filed' AND g.version = 1 AND g.payload->>'checkpoint' = 'gate') AS gate
      FROM factory.issues i
      JOIN LATERAL (
        SELECT x.wait, x.at FROM factory.issue_events x
        WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
      ) e ON true
      LEFT JOIN factory.artifacts a ON a.id = e.wait->'holds'->>'id'
      WHERE i.state = 'waiting' AND i.wait_reason = 'review' AND e.wait->>'verdictGiven' IS NULL
        AND ${specAtOwner(sql)}
      UNION ALL
      SELECT i.id AS issue_id, i.repo, a.id AS artifact_id, a.title, a.kind, NULL::text AS summary, r.created_at AS at,
        (SELECT f.payload->>'origin' FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1) AS origin,
        EXISTS (SELECT 1 FROM factory.issue_events g WHERE g.issue_id = i.id AND g.kind = 'filed' AND g.version = 1 AND g.payload->>'checkpoint' = 'gate') AS gate
      FROM factory.artifacts a
      JOIN factory.issues i ON i.id = a.issue_id AND i.state = ANY(${sql.array([...UNSTARTED_ISSUE_STATES], 'TEXT')})
      JOIN LATERAL (
        SELECT n, created_at FROM factory.artifact_revisions WHERE artifact_id = a.id ORDER BY n DESC LIMIT 1
      ) r ON true
      WHERE a.key LIKE 'filed-spec:%'
        AND NOT EXISTS (SELECT 1 FROM factory.verdicts v WHERE v.artifact_id = a.id AND v.revision = r.n)
        AND ${specAtOwner(sql)}
    ) reviews
    ORDER BY at DESC, issue_id DESC`
  const errands: unknown[] = await sql`
    SELECT r.id, r.issue_id, i.repo, r.summary, r.detail, r.raised_at, r.screen_note, r.source, r.command, r.host,
      r.run_status, r.run_exit, r.run_at, r.run_attempts, r.run_head, r.check_at, r.check_note, r.screen_wait,
      r.need,
      (SELECT count(*)::int FROM factory.errand_joins j WHERE j.errand_id = r.id) AS joined,
      ARRAY(SELECT j.issue_id FROM factory.errand_joins j WHERE j.errand_id = r.id ORDER BY j.joined_at, j.issue_id) AS joined_issues,
      (SELECT f.payload->>'origin' FROM factory.issue_events f WHERE f.issue_id = r.issue_id AND f.kind = 'filed' AND f.version = 1) AS origin
    FROM factory.errands r LEFT JOIN factory.issues i ON i.id = r.issue_id
    WHERE r.done_at IS NULL AND r.reached_owner_at IS NOT NULL AND (r.issue_id IS NULL OR i.state <> 'closed')
    ORDER BY r.raised_at DESC, r.id DESC`
  return { decisions, reviews, errands }
}

/** How many things wait on the owner (`counts.yours`). */
export async function countYours(sql: SQL): Promise<number> {
  const { decisions, reviews, errands } = await readYoursRows(sql)
  return decisions.length + reviews.length + errands.length
}

/**
 * Everything on the owner's list; within a kind, the item that holds the most first (`holds`), then newest. Three groups:
 * what is his (`readYoursRows`), intake (held signals, and the long timed waits other Issues wait behind, `longWaitMs` and
 * up, whose time has passed) and what he set himself (`set-by-you.ts`, never counted). Read-only SQL.
 */
export async function readNeeds(
  sql: SQL,
  now: Date,
  options: {
    longWaitMs?: number
    seatTable?: SeatTable
    /** the chain, when the caller read it already; read here otherwise */
    chain?: ChainModel
    /** the counting epoch, for the owner's load figures; absent or null, the whole window counts */
    epoch?: Date | null
  } = {},
): Promise<ScopedNeeds> {
  const open = await loadOpenProjects(sql)
  // A timer that is still running is information, not a request: Flow shows the waiting Issue. It reaches the owner only once
  // its time has passed and the Issue is still not awake.
  const longWaits = (await readLongWaits(sql, options.longWaitMs ?? DEFAULT_LONG_WAIT_MS)).filter(
    (wait) => Date.parse(wait.until) <= now.getTime(),
  )

  const { decisions, reviews, errands } = await readYoursRows(sql)
  const signals: unknown[] = await sql`
    SELECT id, repo, title, text, received_at, issue_id, screen_note, origin, source, link,
      CASE WHEN alert->'facts'->>'unrouted' = 'true' THEN coalesce(alert->>'monitor', alert->>'subject') END AS unrouted_monitor
    FROM factory.intake_signals WHERE state = 'held'
    ORDER BY received_at DESC, id DESC`

  const base = (since: Date) => ({
    since: since.toISOString(),
    ageMs: Math.max(0, now.getTime() - since.getTime()),
    stale: now.getTime() - since.getTime() > STALE_MS,
  })

  const unseated: Unseated[] = [
    ...decisions.map((raw): Unseated => {
      const row = DecisionRow.parse(raw)
      const wait = row.no_answer.default ? row.no_answer.waitMinutes : null
      return {
        ...base(row.asked_at),
        kind: 'decision',
        id: row.id,
        issue: row.issue_id,
        repo: row.repo,
        title: plain(row.question, 120),
        summary: plain(row.recommendation, 200),
        defaultAt: typeof wait === 'number' ? new Date(row.asked_at.getTime() + wait * 60_000).toISOString() : null,
        judge: row.judge === null ? null : plain(row.judge, 200),
        link: { type: 'decision', id: row.id },
        artifact: row.artifact_id,
        origin: row.origin,
        source: null,
        command: null,
        host: null,
        sourceLink: null,
        unrouted: null,
        tried: null,
        screenWait: null,
        need: null,
        joined: 0,
        joinedIssues: [],
        wait: null,
        work: isWorkRepo(row.repo, open),
      }
    }),
    ...reviews.map((raw): Unseated => {
      const row = ReviewRow.parse(raw)
      const noun = row.kind === 'spec' ? 'A spec' : row.kind === 'concept' ? 'A concept' : 'An artifact'
      return {
        ...base(row.at),
        kind: 'review',
        id: row.artifact_id,
        issue: row.issue_id,
        repo: row.repo,
        title: plain(row.title ?? row.summary ?? `${noun} waits for your verdict`, 120),
        summary: plain(
          `${row.summary ?? `${noun} waits for your verdict.`}${row.gate ? ' An owner gate: no default is taken, and what is after it waits.' : ''}`,
          200,
        ),
        defaultAt: null,
        judge: null,
        link: { type: 'artifact', id: row.artifact_id },
        artifact: null,
        origin: row.origin,
        source: null,
        command: null,
        host: null,
        sourceLink: null,
        unrouted: null,
        tried: null,
        screenWait: null,
        need: null,
        joined: 0,
        joinedIssues: [],
        wait: null,
        work: isWorkRepo(row.repo, open),
      }
    }),
    ...errands.map((raw): Unseated => {
      const row = ErrandRow.parse(raw)
      return {
        ...base(row.raised_at),
        kind: 'errand',
        id: row.id,
        issue: row.issue_id,
        repo: row.repo,
        title: plain(row.summary, 120),
        summary: plain(row.detail ?? row.summary, 200),
        defaultAt: null,
        judge: row.screen_note === null ? null : plain(row.screen_note, 300),
        link: { type: 'errand', id: row.id },
        artifact: null,
        origin: row.origin,
        source: row.source,
        command: row.command,
        // a lead's Errand names no host: it is read from its words, as a request's is at intake
        host: row.host ?? hostOf(`${row.summary}\n${row.detail ?? ''}`),
        sourceLink: null,
        unrouted: null,
        tried: triedOf(row),
        screenWait: row.screen_wait === null ? null : SCREEN_WAIT_LINES[row.screen_wait],
        need: row.need,
        joined: row.joined,
        joinedIssues: row.joined_issues,
        wait: null,
        // a request no Issue raised names no repo, so it may be about a work repo: the read token never sees its words
        work: row.repo === null || isWorkRepo(row.repo, open),
      }
    }),
    ...signals.map((raw): Unseated => {
      const row = SignalRow.parse(raw)
      return {
        ...base(row.received_at),
        kind: 'held_signal',
        id: row.id,
        issue: row.issue_id,
        repo: row.repo,
        title: plain(row.title, 120),
        summary: plain(row.text, 200),
        defaultAt: null,
        judge: row.screen_note === null ? null : plain(row.screen_note, 300),
        link: { type: 'signal', id: row.id },
        artifact: null,
        origin: row.origin,
        source: sourceWords(row.source, row.origin),
        command: null,
        host: null,
        sourceLink: row.link,
        unrouted:
          row.unrouted_monitor === null
            ? null
            : {
                source: sourceWords(row.source, row.origin),
                monitor: plain(row.unrouted_monitor, 120),
                proposal: proposalOf(row.screen_note, open),
              },
        tried: null,
        screenWait: null,
        need: null,
        joined: 0,
        joinedIssues: [],
        wait: null,
        work: isWorkRepo(row.repo, open),
      }
    }),
    ...longWaits.map((wait): Unseated => ({
      ...base(wait.since),
      kind: 'long_wait',
      id: wait.issue,
      issue: wait.issue,
      repo: wait.repo,
      title: plain(wait.title, 120),
      summary: `Deferred to a later time; ${wait.held === 1 ? '1 open Issue waits' : `${wait.held} open Issues wait`} behind it.`,
      defaultAt: null,
      judge: null,
      link: { type: 'issue', id: wait.issue },
      artifact: null,
      origin: wait.origin,
      source: null,
      command: null,
      host: null,
      sourceLink: null,
      unrouted: null,
      tried: null,
      screenWait: null,
      need: null,
      joined: 0,
      joinedIssues: [],
      wait: { reason: 'timer', until: wait.until, held: wait.held },
      work: isWorkRepo(wait.repo, open),
    })),
  ]
  const seats = await readLeadSeats(
    sql,
    unseated.flatMap((item) => (item.issue ? [item.issue] : [])),
    options.seatTable,
  )
  const holding = await readHoldings(
    sql,
    unseated.flatMap((item) => (item.issue ? [{ issue: item.issue, since: item.since }] : [])),
    options.chain ?? (await readChain(sql, now)),
  )
  const items = unseated.map((item): ScopedNeed => ({
    ...item,
    holds: (item.issue && holding.get(`${item.issue}@${item.since}`)) || NOTHING_HELD,
    seat: (item.issue && seats.get(item.issue)) || null,
  }))
  const weight = (item: ScopedNeed): number => item.holds.issues.length + item.holds.rows
  // stable: within a kind and an equal weight, the SQL's newest-first order stands
  return {
    at: now,
    load: await readOwnerLoad(sql, now, options.epoch ?? null),
    setByYou: await readSetByYou(sql, open),
    items: items.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || weight(b) - weight(a)),
  }
}

type Holds = ScopedNeed['holds']
const NOTHING_HELD: Holds = { issues: [], rows: 0, wentAhead: { issues: [], rows: 0 } }

const SnapshotRow = z.object({
  head_issue: z.string(),
  created_at: z.date(),
  held: z.object({ issues: z.array(z.string()), rows: z.array(z.string()) }),
})
const OutcomeRow = z.object({ id: z.string(), state: z.string(), outcome: z.string().nullable() })
const FiledRowKey = z.object({ row: z.string() })
/** What counts as shipped for a row that needs it (`after_needs: shipped`). */
const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

/**
 * What each item's Issue holds now (the chain's open edges), and what went ahead without the answer: what the plan steward freed
 * behind that Issue during this wait (its call's `applied`), or what the newest stalled Replan filed for it found behind it
 * (older Replans), and no longer waits on it. An Issue that went ahead is open
 * or shipped (a cancelled one went nowhere); a row is still a row of a plan or was filed. Keyed by `issue@since`.
 */
async function readHoldings(
  sql: SQL,
  heads: readonly { issue: string; since: string }[],
  chain: ChainModel,
): Promise<Map<string, Holds>> {
  if (heads.length === 0) return new Map()
  const holds = holdsOf(chain)
  const ids = [...new Set(heads.map((head) => head.issue))]
  const replans = (
    (await sql`
      SELECT head_issue, created_at, held FROM factory.replans
      WHERE head_issue IN ${sql(ids)} AND held IS NOT NULL ORDER BY created_at DESC`) as unknown[]
  ).map((raw) => SnapshotRow.parse(raw))
  // a plan steward call about a head: the Issues it freed and the rows whose edit it handed to a plan-edit Issue
  const steward = (
    (await sql`
      SELECT split_part(c.subject, ':', 2) AS head_issue, c.finished_at AS created_at,
        jsonb_build_object('issues', COALESCE(c.applied->'freed', '[]'::jsonb), 'rows', COALESCE(c.applied->'rows', '[]'::jsonb)) AS held
      FROM factory.loop_calls c
      WHERE c.loop = 'plan-steward' AND c.applied IS NOT NULL AND split_part(c.subject, ':', 2) IN ${sql(ids)}`) as unknown[]
  ).map((raw) => SnapshotRow.parse(raw))
  const snapshots = [...steward, ...replans].sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
  const named = [...new Set(snapshots.flatMap((s) => s.held.issues))]
  const outcomes =
    named.length === 0
      ? new Map<string, z.infer<typeof OutcomeRow>>()
      : new Map(
          (
            (await sql`SELECT i.id, i.state, ${sql.unsafe(PLAN_OUTCOME_SQL)} AS outcome FROM factory.issues i WHERE i.id IN ${sql(named)}`) as unknown[]
          ).map((raw) => {
            const row = OutcomeRow.parse(raw)
            return [row.id, row] as const
          }),
        )
  const filed =
    snapshots.length === 0
      ? new Set<string>()
      : new Set(
          ((await sql`SELECT project || ':' || row_key AS row FROM factory.planning_filed_rows`) as unknown[]).map(
            (raw) => FiledRowKey.parse(raw).row,
          ),
        )
  const rowsNow = new Set(chain.nodes.filter((node) => node.kind === 'row').map((node) => nodeName(node.id)))
  const wentOn = (issue: string): boolean => {
    const row = outcomes.get(issue)
    return row !== undefined && (row.state !== 'closed' || (row.outcome !== null && SHIPPED.has(row.outcome)))
  }

  const out = new Map<string, Holds>()
  for (const head of heads) {
    const now = holds(head.issue)
    const issues = new Set(now.issues.map((held) => held.issue))
    const rows = new Set(now.rows.map((held) => held.row))
    const snapshot = snapshots.find(
      (s) => s.head_issue === head.issue && s.created_at.getTime() >= Date.parse(head.since),
    )
    out.set(`${head.issue}@${head.since}`, {
      issues: [...issues],
      rows: rows.size,
      wentAhead: {
        issues: (snapshot?.held.issues ?? []).filter((issue) => !issues.has(issue) && wentOn(issue)),
        rows: (snapshot?.held.rows ?? []).filter((row) => !rows.has(row) && (rowsNow.has(row) || filed.has(row)))
          .length,
      },
    })
  }
  return out
}
