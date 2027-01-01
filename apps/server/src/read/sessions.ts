import {
  DEFAULT_PROGRAM,
  type ReadAccountQuota,
  type ReadInsights,
  type ReadSessionCard,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import type { HookFact, SessionView } from '../domains/leads/session.ts'
import type { Clock } from '../kernel/clock.ts'
import { transcriptPathNow } from '../kernel/transcript-archive.ts'
import { changeTitle } from './plain.ts'
import type { SeatTable } from './seats.ts'
import type { KeptPicture } from './ship-shown.ts'
import { loadUsage, type IssueUsage, type UsageFigures } from './usage.ts'
import { shortOf } from './short-name.ts'

/**
 * A session is one lead attempt: its id is the lead key `lead-<n>-<attempt>`, its state is what its hook events derive when
 * read (`deriveSession`, injected: `read/` may not import domain code), its terminal and account come from the attempt's row.
 */

/** The session derivation of the leads domain, passed in by the composition. */
export type DeriveSession = (facts: readonly HookFact[]) => SessionView

export interface SessionDeps {
  sql: SQL
  clock: Clock
  deriveSession: DeriveSession
  /** the products file a wait's refs take their product from; absent, the repo's own */
  productsFile?: string
  /** the role table's `lead` row, for the seat an Issue without a lead will start on; absent, such an Issue shows none */
  seatTable?: SeatTable
  /** the statement timeout of the usage reads; absent, `USAGE_TIMEOUT_MS` */
  usageTimeoutMs?: number
  /** the transcript archive: a finished attempt's transcript path names its archived copy once Claude's own is gone */
  archiveDir?: string
  /** whether a ship's picture is still kept; absent, an Issue shows none */
  keptPicture?: KeptPicture
}

/** What a session card needs to know of its Issue. */
export interface IssueBrief {
  id: string
  number: number
  repo: string
  title: string
  name: string | null
  visible: boolean
  /** when the change closed; null while it is open. A closed change has no agent at work, whatever its hooks say */
  closedAt: Date | null
}

interface AttemptRow {
  issue_id: string
  attempt: number
  account: string | null
  terminal: string | null
  tab: string | null
  space: string | null
  program: string | null
  first_try_at: Date
  started_at: Date | null
  gone_at: Date | null
}

interface FactRow {
  session: string
  key: string
  kind: string
  at: Date
  seq: string
  payload: unknown
}

export const leadKeyOf = (issueId: string, attempt: number): string =>
  `lead-${issueId.slice('issue_'.length)}-${attempt}`

/** `12`, `#12` or `issue_12` as `issue_12`; null for anything else. */
export function issueRefOf(text: string): string | null {
  const match = /^(?:issue_|#)?([1-9][0-9]*)$/.exec(text.trim())
  return match?.[1] ? `issue_${match[1]}` : null
}

export const issueNumberOf = (ref: string): number => Number(ref.slice('issue_'.length))

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The Issues' briefs: repo, filed title and whether the repo is a work repo (a project with no `project.yaml`). */
export async function loadBriefs(sql: SQL, ids: readonly string[]): Promise<Map<string, IssueBrief>> {
  const found = new Map<string, IssueBrief>()
  if (ids.length === 0) return found
  const rows: {
    id: string
    repo: string
    title: string
    name: string | null
    closed_at: Date | null
    work: boolean
  }[] = await sql`
    SELECT i.id, i.repo, CASE WHEN i.state = 'closed' THEN i.closed_at END AS closed_at, i.name,
      f.payload->>'title' AS title,
      NOT EXISTS (SELECT 1 FROM factory.planning_projects p WHERE p.source = 'file' AND COALESCE(p.project->>'work', 'false') <> 'true' AND (p.name = i.repo OR p.repo = i.repo OR left(i.repo, length(p.repo) + 1) = p.repo || '/')) AS work
    FROM factory.issues i
    JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    WHERE i.id IN ${sql(ids)}`
  for (const row of rows) {
    found.set(row.id, {
      id: row.id,
      number: issueNumberOf(row.id),
      repo: row.repo,
      title: row.title,
      name: row.name,
      visible: row.work,
      closedAt: row.closed_at,
    })
  }
  return found
}

/**
 * The attempts of these Issues (all of them), or the newest attempts of any Issue when `issueIds` is null.
 * `before` leaves out the attempts first tried at or after it: the next page of the newest-first list. `live` keeps what
 * may be live, before the limit: not marked gone, of an open Issue (a closed change has no agent at work) and with no
 * `session_ended` that no later start withdraws. That rule is `deriveSession`'s, order and `compact` included; it still
 * says which of these are live.
 */
export async function loadAttempts(
  sql: SQL,
  issueIds: readonly string[] | null,
  limit: number,
  live = false,
  before: Date | null = null,
): Promise<AttemptRow[]> {
  if (issueIds?.length === 0) return []
  const mayBeLive = live
    ? sql`a.gone_at IS NULL
          AND EXISTS (
            SELECT 1 FROM factory.issues i
            WHERE i.id = a.issue_id AND i.state <> 'closed')
          AND NOT EXISTS (
            SELECT 1 FROM factory.lead_hook_events e
            WHERE e.session = 'lead-' || substr(a.issue_id, 7) || '-' || a.attempt AND e.kind = 'session_ended'
              AND NOT EXISTS (
                SELECT 1 FROM factory.lead_hook_events s
                WHERE s.session = e.session AND s.kind = 'session_started' AND (s.at, s.seq) > (e.at, e.seq)
                  AND s.payload->>'source' IS DISTINCT FROM 'compact'))`
    : sql`true`
  const rows: unknown[] = issueIds
    ? await sql`
        SELECT issue_id, attempt, account, terminal, tab, space, program, first_try_at, started_at, gone_at
        FROM factory.lead_attempts WHERE issue_id IN ${sql(issueIds)} ORDER BY issue_id, attempt`
    : await sql`
        SELECT issue_id, attempt, account, terminal, tab, space, program, first_try_at, started_at, gone_at
        FROM factory.lead_attempts a
        WHERE ${mayBeLive} AND ${before ? sql`first_try_at < ${before}` : sql`true`}
        ORDER BY first_try_at DESC, issue_id, attempt DESC LIMIT ${limit}`
  return rows as AttemptRow[]
}

async function loadFacts(sql: SQL, keys: readonly string[]): Promise<Map<string, HookFact[]>> {
  const facts = new Map<string, HookFact[]>()
  if (keys.length === 0) return facts
  const rows: FactRow[] = await sql`
    SELECT session, key, kind, at, seq::text AS seq, payload FROM factory.lead_hook_events
    WHERE session IN ${sql(keys)} ORDER BY at, seq`
  for (const row of rows) {
    const list = facts.get(row.session) ?? []
    list.push({
      key: row.key,
      kind: row.kind as HookFact['kind'],
      at: row.at,
      seq: Number(row.seq),
      payload: isRecord(row.payload) ? row.payload : {},
    })
    facts.set(row.session, list)
  }
  return facts
}

/** Time a turn was open: started to ended or to a lost terminal, else to `until`, which nothing outlasts. */
export function workingMsOf(facts: readonly Pick<HookFact, 'kind' | 'at'>[], until: Date): number {
  let total = 0
  let openedAt: Date | null = null
  for (const fact of facts) {
    if (fact.kind === 'turn_started') openedAt ??= fact.at
    if ((fact.kind === 'turn_ended' || fact.kind === 'session_ended' || fact.kind === 'pane_gone') && openedAt) {
      total += Math.max(0, Math.min(fact.at.getTime(), until.getTime()) - openedAt.getTime())
      openedAt = null
    }
  }
  return openedAt ? total + Math.max(0, until.getTime() - openedAt.getTime()) : total
}

export const emptyInsights = (input: { startedAt: Date; endedAt: Date | null; now: Date }): ReadInsights => ({
  startedAt: input.startedAt.toISOString(),
  endedAt: input.endedAt?.toISOString() ?? null,
  elapsedMs: Math.max(0, (input.endedAt ?? input.now).getTime() - input.startedAt.getTime()),
  workingMs: 0,
  turns: 0,
  toolCalls: null,
  subagents: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  models: [],
  cost: null,
  windowPoints: null,
  attempts: 1,
  partial: true,
})

/**
 * The usage figures on an insights block. `figures` null with the usage data readable means no row has arrived (zeros,
 * and `partial` says so); `readable` false leaves cost and tokens as the dashes of an unmeasured figure.
 */
export function withUsage(
  base: ReadInsights,
  input: { figures: UsageFigures | null; readable: boolean; partial: boolean },
): ReadInsights {
  const { figures } = input
  return {
    ...base,
    subagents: figures?.subagents ?? 0,
    tokens: figures?.tokens ?? base.tokens,
    models: figures?.models ?? [],
    cost: input.readable ? (figures?.cost ?? 0) : null,
    windowPoints: figures?.windowPoints ?? null,
    partial: input.partial || !input.readable,
  }
}

/** One derived attempt: the card and what an Issue sums. */
export interface LeadSession {
  card: ReadSessionCard
  attempt: number
  alive: boolean
  workingMs: number
  turns: number
}

/** The attempts' derived sessions and what the usage data says of their Issues (null: it could not be read). */
export interface DerivedLeads {
  leads: LeadSession[]
  usage: ReadonlyMap<number, IssueUsage> | null
}

const SESSION_SENTENCE: Record<ReadSessionCard['state'], string> = {
  starting: 'Starting up.',
  working: 'Working on its current turn.',
  idle: 'Idle: its turn is done.',
  waiting: 'Waiting.',
  walled: "Paused at the account's usage limit.",
  blocked: 'Blocked on a permission prompt.',
  stuck: 'No sign of life for a long time.',
  dead: 'Ended.',
}

/** The card's sentence: an `idle` session whose turn ended on an API error is not done, it is stopped on that error. */
export function sentenceOf(state: ReadSessionCard['state'], view: SessionView): string {
  const incident = view.apiIncident
  if (state !== 'idle' || !incident) return SESSION_SENTENCE[state]
  const { kind } = incident
  if (kind.name === 'transient') {
    return `Stopped on an API error (${kind.label}): the factory sends a \`continue\`${kind.offline ? ' once the line is back' : ''}.`
  }
  if (kind.name === 'context')
    return 'Stopped: its context fills up again after every compact. The factory starts a fresh session.'
  if (kind.name === 'auth') return `Stopped on an API error (${kind.label}): waiting for the account's login.`
  return `Stopped on an API error (${kind.label}).`
}

function stateOf(attempt: AttemptRow, view: SessionView, brief: IssueBrief): ReadSessionCard['state'] {
  if (brief.closedAt || attempt.gone_at || view.state === 'gone') return 'dead'
  if (view.walled) return 'walled'
  if (view.state === 'working') return 'working'
  return view.state === 'starting' ? 'starting' : 'idle'
}

/**
 * When a dead session ended. A change that closed ended it at the latest: a session killed with it reported no end, so it
 * lived until the close, not until its last event.
 */
function endOf(attempt: AttemptRow, view: SessionView, closedAt: Date | null, now: Date): Date {
  const seen = view.lastEventAt ?? attempt.gone_at
  if (!closedAt) return seen ?? now
  const ended = view.state === 'gone' || attempt.gone_at ? seen : null
  return ended && ended < closedAt ? ended : closedAt
}

/** The session cards of these attempts, each with its figures. */
export async function deriveLeads(
  deps: SessionDeps,
  input: {
    attempts: readonly AttemptRow[]
    briefs: ReadonlyMap<string, IssueBrief>
    quota: ReadonlyMap<string, ReadAccountQuota>
    /** also read the window share (a slower view): an Issue's page, not a list */
    points?: boolean
  },
): Promise<DerivedLeads> {
  const now = deps.clock.now()
  const keys = input.attempts.map((a) => leadKeyOf(a.issue_id, a.attempt))
  const facts = await loadFacts(deps.sql, keys)
  const claudeOf = (key: string): string[] => [
    ...new Set((facts.get(key) ?? []).flatMap((fact) => text(fact.payload.claudeSessionId) ?? [])),
  ]
  const byIssue = new Map<number, { key: string; claudeSessions: string[] }[]>()
  for (const attempt of input.attempts) {
    if (!input.briefs.has(attempt.issue_id)) continue
    const key = leadKeyOf(attempt.issue_id, attempt.attempt)
    const number = issueNumberOf(attempt.issue_id)
    byIssue.set(number, [...(byIssue.get(number) ?? []), { key, claudeSessions: claudeOf(key) }])
  }
  const usage = await loadUsage(deps.sql, {
    issues: [...byIssue].map(([number, attempts]) => ({ number, attempts })),
    timeoutMs: deps.usageTimeoutMs,
    points: input.points,
  })
  const leads = input.attempts.flatMap((attempt): LeadSession[] => {
    const brief = input.briefs.get(attempt.issue_id)
    if (!brief) return []
    const id = leadKeyOf(attempt.issue_id, attempt.attempt)
    const mine = facts.get(id) ?? []
    const view = deps.deriveSession(mine)
    const state = stateOf(attempt, view, brief)
    const dead = state === 'dead'
    const startedAt = attempt.started_at ?? attempt.first_try_at
    const lastActivity = view.lastEventAt ?? attempt.started_at ?? attempt.first_try_at
    const endedAt = dead ? endOf(attempt, view, brief.closedAt, now) : null
    const workingMs = workingMsOf(mine, endedAt ?? now)
    const figures = usage?.get(issueNumberOf(attempt.issue_id))?.attempts.get(id) ?? null
    const terminal = attempt.terminal || attempt.tab || attempt.space
    return [
      {
        attempt: attempt.attempt,
        alive: !dead,
        workingMs,
        turns: view.turns,
        card: {
          id,
          issue: brief.number,
          issueRef: brief.id,
          parent: null,
          role: 'lead',
          title: `Issue lead: ${changeTitle(brief.title)}`,
          short: shortOf(brief.name, brief.title, brief.repo ?? undefined),
          summary: sentenceOf(state, view),
          state,
          status: state,
          wait: null,
          account: attempt.account,
          quota: attempt.account ? (input.quota.get(attempt.account) ?? null) : null,
          model: null,
          program: attempt.program ?? DEFAULT_PROGRAM,
          turn: view.turns,
          terminal: terminal
            ? {
                id: attempt.terminal,
                name: attempt.terminal ? id : null,
                space: attempt.space,
                tab: attempt.tab,
                workspace: null,
              }
            : null,
          address: attempt.terminal,
          tab: attempt.tab,
          transcriptPath: view.transcriptPath
            ? transcriptPathNow(deps.archiveDir, {
                issue: brief.number,
                attempt: attempt.attempt,
                path: view.transcriptPath,
              })
            : null,
          repo: brief.repo,
          visible: brief.visible,
          since: startedAt.toISOString(),
          lastActivityAt: lastActivity.toISOString(),
          insights: withUsage(
            { ...emptyInsights({ startedAt, endedAt, now }), workingMs, turns: view.turns },
            {
              figures,
              readable: usage !== null,
              // a live session is still using tokens; a session that took turns has rows by the next ingest
              partial: !dead || (view.turns > 0 && !figures),
            },
          ),
        },
      },
    ]
  })
  return { leads, usage }
}
