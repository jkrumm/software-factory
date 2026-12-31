import {
  DEFAULT_PROGRAM,
  Filer,
  standingOf,
  holdKindOf,
  waitTimeWords,
  type WaitCause,
  type WaitKind,
  type ReadAccountQuota,
  type ReadAskLine,
  type ReadEdgeLine,
  type ReadErrandLine,
  type ReadEvidenceLine,
  type ReadInsights,
  type ReadIssueCard,
  type ReadGateLine,
  type ReadIssueDetail,
  type ReadTimelineLine,
} from '@software-factory/contract'
import { basename } from 'node:path'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { IssueId } from '../kernel/ids.ts'
import { DESK_EVERY_MS } from '../kernel/run.ts'
import { currentSheet, type SheetRecord } from '../kernel/sheet.ts'
import { filedByOf } from './filing-agent.ts'
import { artifactsOfIssues, byIssue, notesOfIssues, shippingOfIssues, triageOfIssues } from './issue-history.ts'
import { shipShown } from './ship-shown.ts'
import { shownOf } from './shipped.ts'
import { atOwnerOfIssues } from './at-owner.ts'
import { questionsOfIssues } from './questions.ts'
import type { StoredWait } from './stored-wait.ts'
import { orderedByOfIssues } from './ordered-by.ts'
import { askingOf, waitsOnOwner } from './waits-on-owner.ts'
import { describeEvent, startFaultSentence, stateSentence } from './describe.ts'
import type { QueueReasons } from './flow.ts'
import { holdsOf } from './now.ts'
import { DEFAULT_PRODUCTS_FILE } from './products.ts'
import { namedBy, queuedCause, readWaitNames, startedCause } from './wait-cause.ts'
import { aboutOf, firstSentence, plainText, whyOf } from './plain.ts'
import { namedChange, storedPlanName } from './short-name.ts'
import {
  deriveLeads,
  emptyInsights,
  issueNumberOf,
  leadKeyOf,
  loadAttempts,
  loadBriefs,
  type LeadSession,
  type SessionDeps,
  withUsage,
} from './sessions.ts'
import { readLeadSeats } from './seats.ts'
import type { IssueUsage } from './usage.ts'

export type IssueScope = 'open' | 'closed' | 'all'

interface IssueRow {
  id: string
  repo: string
  state: ReadIssueCard['state']
  wait_reason: string | null
  /** a timed wait's words from its lead; selected while the Issue waits on a timer */
  wait_detail: string | null
  /** the stored wait of a waiting Issue */
  wait: StoredWait | null
  outcome: string | null
  title: string | null
  /** the short name it was given; null: made from the title */
  name: string | null
  kind: string | null
  size: string | null
  /** the seat asked for at filing or by a later `seated` */
  seat: unknown
  checkpoint: string | null
  plan: string | null
  /** the `filed` payload, for what the Issue row does not hold */
  filed: { seat?: unknown; lane?: unknown; filer?: unknown } | null
  created_at: Date
  updated_at: Date
  closed_at: Date | null
  work: boolean
  filed_by: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)

/** The seat a `filed` or `seated` payload asked for, or null for an Issue that asked for none. */
function seatOf(value: unknown): ReadIssueCard['seat'] {
  if (!isRecord(value)) return null
  const tier = text(value.tier)
  const effort = text(value.effort)
  return tier && effort
    ? { tier, effort, role: text(value.role), why: text(value.why), moveUp: value.moveUp === true }
    : null
}

// The row holds the fold of its events (`issueColumnsOf`, proven by the replay pass of adapters/postgres/issue-rows.ts). A
// row written before those columns (`filed_at` null) is folded here as it always was, until the boot's pass fills it; each
// fold is a branch of a CASE, so a filled row runs none of its subqueries.
const UPDATED_AT = (sql: SQL) => sql`CASE WHEN i.filed_at IS NOT NULL THEN i.updated_at ELSE
  (SELECT max(e.at) FROM factory.issue_events e WHERE e.issue_id = i.id AND e.result = 'applied') END`

const ISSUE_COLUMNS = (sql: SQL) => sql`
  i.id, i.repo, i.state, i.wait_reason, i.outcome, i.plan, f.payload AS filed,
  CASE WHEN i.state = 'waiting' AND i.wait_reason = 'timer' THEN
    CASE WHEN i.filed_at IS NOT NULL THEN i.wait->>'detail' ELSE
      (SELECT w.wait->>'detail' FROM factory.issue_events w WHERE w.issue_id = i.id AND w.result = 'applied' ORDER BY w.version DESC LIMIT 1) END
  END AS wait_detail,
  CASE WHEN i.state = 'waiting' THEN
    CASE WHEN i.filed_at IS NOT NULL THEN i.wait ELSE
      (SELECT w.wait FROM factory.issue_events w WHERE w.issue_id = i.id AND w.result = 'applied' ORDER BY w.version DESC LIMIT 1) END
  END AS wait,
  CASE WHEN i.filed_at IS NOT NULL THEN i.title ELSE f.payload->>'title' END AS title,
  i.name,
  CASE WHEN i.filed_at IS NOT NULL THEN i.kind ELSE COALESCE(
    (SELECT s.payload->>'kind' FROM factory.issue_events s WHERE s.issue_id = i.id AND s.kind = 'settled' AND s.result = 'applied' ORDER BY s.version DESC LIMIT 1),
    f.payload->>'kind') END AS kind,
  CASE WHEN i.filed_at IS NOT NULL THEN i.size ELSE
    (SELECT s.payload->>'size' FROM factory.issue_events s WHERE s.issue_id = i.id AND s.kind = 'settled' AND s.result = 'applied' ORDER BY s.version DESC LIMIT 1) END AS size,
  CASE WHEN i.filed_at IS NOT NULL THEN i.seat ELSE
    (SELECT s.payload FROM factory.issue_events s WHERE s.issue_id = i.id AND s.kind = 'seated' AND s.result = 'applied' ORDER BY s.version DESC LIMIT 1) END AS seat,
  CASE WHEN i.filed_at IS NOT NULL THEN i.checkpoint ELSE f.payload->>'checkpoint' END AS checkpoint,
  ${filedByOf(sql)} AS filed_by,
  COALESCE(i.filed_at, f.at) AS created_at, ${UPDATED_AT(sql)} AS updated_at,
  CASE WHEN i.state = 'closed' THEN
    CASE WHEN i.filed_at IS NOT NULL THEN i.closed_at ELSE
      (SELECT max(e.at) FROM factory.issue_events e WHERE e.issue_id = i.id AND e.result = 'applied' AND e.to_state = 'closed') END
  END AS closed_at,
  NOT EXISTS (SELECT 1 FROM factory.planning_projects p WHERE p.source = 'file' AND COALESCE(p.project->>'work', 'false') <> 'true' AND (p.name = i.repo OR p.repo = i.repo OR left(i.repo, length(p.repo) + 1) = p.repo || '/')) AS work`

// The `filed` event stays joined for what the row does not hold: the lane, the filer and the loop or member that filed.
const ISSUE_JOINS = (sql: SQL) => sql`
  FROM factory.issues i
  JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1`

interface ListFilter {
  scope: IssueScope
  limit: number
  repo?: string
  /** only the Issues this session filed */
  filerSession?: string
  /** only the Issues this loop or member filed */
  filedBy?: string
}

const listWhere = (sql: SQL, input: ListFilter) => {
  const scope =
    input.scope === 'open' ? sql`i.state <> 'closed'` : input.scope === 'closed' ? sql`i.state = 'closed'` : sql`true`
  // The card's `repoName` is the last path segment of the stored repo; filter before the limit.
  const repo =
    input.repo === undefined
      ? sql`true`
      : sql`(i.repo = ${input.repo}::text OR right(i.repo, length(${input.repo}::text) + 1) = '/' || ${input.repo}::text)`
  const filer =
    input.filerSession === undefined ? sql`true` : sql`f.payload->'filer'->>'session' = ${input.filerSession}::text`
  const filedBy = input.filedBy === undefined ? sql`true` : sql`${filedByOf(sql)} = ${input.filedBy}::text`
  return sql`${scope} AND ${repo} AND ${filer} AND ${filedBy}`
}

async function listRows(sql: SQL, input: ListFilter): Promise<IssueRow[]> {
  const rows: IssueRow[] = await sql`
    SELECT ${ISSUE_COLUMNS(sql)} ${ISSUE_JOINS(sql)} WHERE ${listWhere(sql, input)}
    ORDER BY ${UPDATED_AT(sql)} DESC, i.id DESC LIMIT ${input.limit}`
  return rows
}

/** The rows of the Issues asked, in the order asked; an id with no Issue has none. */
async function rowsOf(sql: SQL, ids: readonly string[]): Promise<IssueRow[]> {
  const rows: IssueRow[] = await sql`
    SELECT ${ISSUE_COLUMNS(sql)} ${ISSUE_JOINS(sql)} WHERE i.id IN ${sql([...ids])}`
  const found = new Map(rows.map((row) => [row.id, row]))
  return ids.flatMap((id) => found.get(id) ?? [])
}

/** Reads why each queued Issue stays queued; null when it cannot. */
export type QueueOf = () => Promise<QueueReasons | null>

/** What the cards need besides the Issues' own rows, per Issue id. */
interface Extras {
  goals: Map<string, string>
  closings: Map<string, string>
  /** the ship's sentence of what there is now, where one said it */
  results: Map<string, string>
  asking: Set<string>
  heldBy: Map<string, number>
  startFaults: Map<string, { tries: number; nextAt: Date; detail: string }>
}

async function loadExtras(sql: SQL, ids: readonly string[]): Promise<Extras> {
  const goals = new Map<string, string>()
  const closings = new Map<string, string>()
  const results = new Map<string, string>()
  const asking = new Set<string>()
  const heldBy = new Map<string, number>()
  const startFaults: Extras['startFaults'] = new Map()
  if (ids.length === 0) return { goals, closings, results, asking, heldBy, startFaults }
  const signals: { issue_id: string; text: string }[] = await sql`
    SELECT DISTINCT ON (issue_id) issue_id, text FROM factory.intake_signals
    WHERE issue_id IN ${sql(ids)} ORDER BY issue_id, received_at`
  for (const row of signals) goals.set(row.issue_id, row.text)
  const ends: { issue_id: string; payload: unknown }[] = await sql`
    SELECT DISTINCT ON (issue_id) issue_id, payload FROM factory.issue_events
    WHERE issue_id IN ${sql(ids)} AND kind IN ('closed', 'cancelled') AND result = 'applied'
    ORDER BY issue_id, at DESC, version DESC`
  for (const row of ends) {
    const reason = isRecord(row.payload) ? text(row.payload.reason) : null
    if (reason) closings.set(row.issue_id, reason)
  }
  for (const [id, shown] of await shownOf(sql, ids as IssueId[])) if (shown.result) results.set(id, shown.result)
  for (const id of await askingOf(sql, ids)) asking.add(id)
  const holders: { id: string; holder: string }[] = await sql`
    SELECT i.id, min(c.issue_id) AS holder FROM factory.issues i
    JOIN factory.capacity_claims c ON c.repo = i.repo AND c.issue_id <> i.id
    WHERE i.id IN ${sql(ids)} AND i.state = 'queued' GROUP BY i.id`
  for (const row of holders) heldBy.set(row.id, issueNumberOf(row.holder))
  // An attempt with no lead yet whose start is still open and whose newest run failed.
  const faults: { issue_id: string; tries: number; not_before: Date; detail: string }[] = await sql`
    SELECT a.issue_id, a.tries, e.not_before, r.detail
    FROM factory.lead_attempts a
    JOIN factory.issue_effects e ON e.issue_id = a.issue_id AND e.kind = 'start_lead'
      AND (e.payload->>'attempt')::int = a.attempt AND e.done_at IS NULL AND e.cancelled_at IS NULL
    JOIN LATERAL (
      SELECT x.ok, x.detail FROM factory.issue_effect_runs x WHERE x.effect_key = e.key ORDER BY x.id DESC LIMIT 1
    ) r ON NOT r.ok
    WHERE a.issue_id IN ${sql(ids)} AND a.started_at IS NULL AND a.gone_at IS NULL`
  for (const row of faults) {
    startFaults.set(row.issue_id, { tries: row.tries, nextAt: row.not_before, detail: row.detail })
  }
  return { goals, closings, results, asking, heldBy, startFaults }
}

/** Whether a card has a cause to say: it waits, or it is queued and the queue was read, or it is being filed. */
const waits = (row: IssueRow, queue: QueueReasons | null): boolean =>
  (row.state === 'waiting' && row.wait_reason !== null) ||
  row.state === 'settling' ||
  (row.state === 'queued' && queue !== null)

/** Why the card waits: its queue reason, or its stored wait; none for one at work, closed or with the queue unread. */
function waitCauseOf({
  row,
  queue,
  waitNames,
}: {
  row: IssueRow
  queue: QueueReasons | null
  waitNames: Awaited<ReturnType<typeof readWaitNames>> | null
}): { waitCause?: WaitCause } {
  if (waitNames === null || !waits(row, queue)) return {}
  const product = waitNames.productOf(row.repo)
  const { change } = waitNames
  if (row.state === 'waiting' && row.wait_reason !== null) {
    const reason = row.wait_reason as WaitKind
    return {
      waitCause: waitNames.mask(startedCause({ reason, ...row.wait, product, change, closed: waitNames.closed })),
    }
  }
  const reason = queue?.get(row.id)
  const holds = holdsOf(row.state, queue ?? new Map(), row.id)
  const { time, ...cause } = queuedCause({ kind: holds[0] ?? reason?.kind ?? null, reason, product, change })
  // the time fields belong to the first reason, so they are given only when that is the hold the Issue is named by
  return { waitCause: waitNames.mask(time && holdKindOf(reason) === reason?.kind ? { ...cause, time } : cause) }
}

function cardOf(input: {
  row: IssueRow
  leadSeat: ReadIssueCard['leadSeat']
  leads: readonly LeadSession[]
  extras: Extras
  quota: ReadonlyMap<string, ReadAccountQuota>
  queue: QueueReasons | null
  /** null: no row of the page waits */
  waitNames: Awaited<ReturnType<typeof readWaitNames>> | null
  /** what the usage data says of this Issue's sessions; null when it could not be read */
  usage: IssueUsage | null
  now: Date
}): ReadIssueCard {
  const { row, leads, extras, now, usage } = input
  const open = row.state !== 'closed'
  const filedTitle = text(row.title) ?? row.id
  const latest = leads.at(-1)
  const live = open && latest?.alive ? latest : undefined
  const account = latest?.card.account ?? null
  const closing = extras.closings.get(row.id)
  const closingSentence = !open && closing ? firstSentence(plainText(closing)) : ''
  const queued = row.state === 'queued' ? input.queue?.get(row.id) : undefined
  const startFault = row.state === 'working' ? extras.startFaults.get(row.id) : undefined
  // what there is now, of a change that closed as done: it stands before how it was closed
  const result = !open && row.outcome === 'done' ? extras.results.get(row.id) : undefined
  const summary =
    (!result && closingSentence) ||
    (startFault && startFaultSentence(startFault)) ||
    stateSentence({
      state: row.state,
      reason: row.wait_reason,
      waitDetail: row.wait_detail,
      outcome: row.outcome,
      result,
      queue: queued && {
        ...queued,
        message: queued.cause ? waitTimeWords(queued.cause) : queued.message,
        repoName: basename(row.repo),
        heldBy: extras.heldBy.get(row.id) ?? null,
      },
    })
  const startedAt = row.created_at
  const turns = leads.reduce((sum, lead) => sum + lead.turns, 0)
  const total = usage?.total ?? null
  const insights: ReadInsights = withUsage(
    {
      ...emptyInsights({ startedAt, endedAt: row.closed_at, now }),
      workingMs: leads.reduce((sum, lead) => sum + lead.workingMs, 0),
      turns,
      attempts: Math.max(leads.length, 1),
    },
    // partial while a lead is alive or an Issue that ran turns has no usage row yet
    { figures: total, readable: usage !== null, partial: leads.some((lead) => lead.alive) || (turns > 0 && !total) },
  )
  return {
    id: issueNumberOf(row.id),
    ref: row.id,
    filedTitle,
    ...namedChange(row.name, filedTitle, row.repo),
    summary,
    about: aboutOf(filedTitle, extras.goals.get(row.id) ?? null),
    state: row.state,
    stands: standingOf({ state: row.state, waitReason: row.wait_reason, queueKind: holdKindOf(queued) }),
    reason: row.wait_reason,
    outcome: row.outcome,
    repo: row.repo,
    // an Issue filed by path stores the path; a card names the directory
    repoName: basename(row.repo),
    visible: row.work,
    kind: text(row.kind),
    size: text(row.size),
    gate: row.checkpoint === 'gate',
    lead: live?.card.id ?? null,
    account,
    quota: account ? (input.quota.get(account) ?? null) : null,
    insights,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    closedAt: row.closed_at?.toISOString() ?? null,
    heldBy: extras.heldBy.get(row.id) ?? null,
    waitingOnOwner:
      open && waitsOnOwner({ state: row.state, waitReason: row.wait_reason, asking: extras.asking.has(row.id) }),
    seat: seatOf(row.seat) ?? seatOf(row.filed?.seat),
    leadSeat: input.leadSeat,
    lane: text(row.filed?.lane),
    filedBy: text(row.filed_by),
    ...waitCauseOf(input),
  }
}

interface Cards {
  cards: ReadIssueCard[]
  /** the derived attempts per Issue id, oldest first */
  leads: Map<string, LeadSession[]>
}

async function build(
  deps: SessionDeps,
  rows: readonly IssueRow[],
  quota: ReadonlyMap<string, ReadAccountQuota>,
  queueOf: QueueOf | undefined,
  /** the read token asks: a ref names nothing of a work repo */
  redact: boolean,
  /** the window share is a slower view: an Issue's page reads it, a list does not */
  points = rows.length === 1,
): Promise<Cards> {
  const ids = rows.map((row) => row.id)
  // the queue order reads the host, so it is asked only when a queued card is in the page
  const queue = queueOf && rows.some((row) => row.state === 'queued') ? await queueOf() : null
  const [waitNames, attempts, briefs, extras, seats] = await Promise.all([
    rows.some((row) => waits(row, queue))
      ? readWaitNames(deps.sql, {
          productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE,
          ids: rows.flatMap((row) => [...namedBy(queue?.get(row.id)), ...(row.wait?.after ?? [])]),
          names: !redact,
        })
      : null,
    loadAttempts(deps.sql, ids, 0),
    loadBriefs(deps.sql, ids),
    loadExtras(deps.sql, ids),
    readLeadSeats(deps.sql, ids, deps.seatTable),
  ])
  const derived = await deriveLeads(deps, { attempts, briefs, quota, points })
  const leads = new Map<string, LeadSession[]>()
  for (const lead of derived.leads) {
    const list = leads.get(lead.card.issueRef ?? '') ?? []
    list.push(lead)
    leads.set(lead.card.issueRef ?? '', list)
  }
  const now = deps.clock.now()
  return {
    cards: rows.map((row) =>
      cardOf({
        row,
        leadSeat: seats.get(row.id) ?? null,
        leads: leads.get(row.id) ?? [],
        extras,
        quota,
        queue,
        waitNames,
        usage: derived.usage
          ? (derived.usage.get(issueNumberOf(row.id)) ?? { attempts: new Map(), total: null })
          : null,
        now,
      }),
    ),
    leads,
  }
}

/** How many Issues the list's filters match, whatever its `limit`. */
export async function countCards(sql: SQL, input: ListFilter): Promise<number> {
  const rows: { total: number }[] = await sql`
    SELECT count(*)::int AS total ${ISSUE_JOINS(sql)} WHERE ${listWhere(sql, input)}`
  return rows[0]?.total ?? 0
}

/** `GET /v1/issues`: the newest activity first. */
export async function listCards(
  deps: SessionDeps,
  input: ListFilter & { quota: ReadonlyMap<string, ReadAccountQuota>; queue?: QueueOf; redact?: boolean },
): Promise<ReadIssueCard[]> {
  const rows = await listRows(deps.sql, input)
  return (await build(deps, rows, input.quota, input.queue, input.redact === true)).cards
}

interface DecisionRow {
  issue_id: string
  id: string
  recommendation: string
  checked: string
  settled_by: string | null
  answered_at: Date | null
  withdrawn_at: Date | null
  question: string
  options: unknown
  no_answer: unknown
  answer: string | null
  asked_at: Date
  under_words: string | null
  under_given: Date | null
}

/**
 * The chain at one Issue, as the chain reads it: stored `after` edges and the dependency wait of an open Issue. `after` is
 * what this Issue waits on (satisfied edges included, marked; a broken edge is `held` though its blocker is closed); `before`
 * the open Issues that wait on it.
 */
export async function loadEdges(sql: SQL, id: string): Promise<ReadIssueDetail['edges']> {
  return (await edgesOfIssues(sql, [id])).get(id) ?? { after: [], before: [] }
}

interface StoredEdge {
  self: string
  other: string
  open: boolean
  satisfied: boolean
  held: boolean
  side: 'after' | 'before'
}
interface DependencyWait {
  id: string
  after: unknown
}

const afterOf = (wait: DependencyWait | undefined): string[] =>
  Array.isArray(wait?.after) ? wait.after.filter((v): v is string => typeof v === 'string') : []

async function edgesOfIssues(sql: SQL, ids: readonly string[]): Promise<Map<string, ReadIssueDetail['edges']>> {
  const asked = [...ids]
  const stored: StoredEdge[] = await sql`
    SELECT e.issue_id AS self, e.after_issue AS other, (o.state <> 'closed') AS open, (e.satisfied_at IS NOT NULL) AS satisfied,
      (e.held_at IS NOT NULL AND e.satisfied_at IS NULL) AS held, 'after' AS side
    FROM factory.planning_edges e JOIN factory.issues o ON o.id = e.after_issue
    WHERE e.issue_id IN ${sql(asked)} AND e.kind IN ('after', 'needs')
    UNION ALL
    SELECT e.after_issue AS self, e.issue_id AS other, (o.state <> 'closed') AS open, (e.satisfied_at IS NOT NULL) AS satisfied,
      (e.held_at IS NOT NULL AND e.satisfied_at IS NULL) AS held, 'before' AS side
    FROM factory.planning_edges e JOIN factory.issues o ON o.id = e.issue_id AND o.state <> 'closed'
    WHERE e.after_issue IN ${sql(asked)} AND e.kind IN ('after', 'needs')`
  const waits: DependencyWait[] = await sql`
    SELECT i.id, e.wait->'after' AS after
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.wait FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
    ) e ON true
    WHERE i.state = 'waiting' AND i.wait_reason = 'dependency'
      AND (i.id IN ${sql(asked)} OR e.wait->'after' ?| ${sql.array(asked, 'TEXT')})`
  const states = new Map<string, boolean>()
  const waitedOn = [...new Set(waits.filter((wait) => ids.includes(wait.id)).flatMap(afterOf))]
  if (waitedOn.length > 0) {
    const rows: { id: string; state: string }[] =
      await sql`SELECT id, state FROM factory.issues WHERE id IN ${sql(waitedOn)}`
    for (const row of rows) states.set(row.id, row.state !== 'closed')
  }
  const storedOf = byIssue(ids, stored, (edge) => edge.self)
  return new Map(
    ids.map((id) => [
      id,
      edgesAt({
        own: afterOf(waits.find((wait) => wait.id === id)),
        stored: storedOf.get(id) ?? [],
        dependents: waits.filter((wait) => wait.id !== id && afterOf(wait).includes(id)).map((wait) => wait.id),
        states,
      }),
    ]),
  )
}

function edgesAt({
  own,
  stored,
  dependents,
  states,
}: {
  /** what the Issue's own dependency wait names */
  own: readonly string[]
  stored: readonly StoredEdge[]
  /** the Issues whose dependency wait names this one */
  dependents: readonly string[]
  states: ReadonlyMap<string, boolean>
}): ReadIssueDetail['edges'] {
  const line = (
    issue: string,
    via: 'edge' | 'wait',
    open: boolean,
    satisfied: boolean,
    held = false,
  ): ReadEdgeLine => ({
    issue,
    via,
    open,
    satisfied,
    held,
  })
  // a lead's wait has an edge of its own (`recordDeferral`): the pair is shown once, as the wait
  const waiting = new Set(dependents)
  const after = [
    ...stored
      .filter((e) => e.side === 'after' && !own.includes(e.other))
      .map((e) => line(e.other, 'edge', e.open, e.satisfied, e.held)),
    ...own.map((issue) => line(issue, 'wait', states.get(issue) ?? false, false)),
  ]
  const before = [
    ...stored
      .filter((e) => e.side === 'before' && !waiting.has(e.other))
      .map((e) => line(e.other, 'edge', true, e.satisfied, e.held)),
    ...dependents.map((issue) => line(issue, 'wait', true, false)),
  ]
  const order = (a: ReadEdgeLine, b: ReadEdgeLine) => issueNumberOf(a.issue) - issueNumberOf(b.issue)
  return { after: after.sort(order), before: before.sort(order) }
}

interface ErrandRow {
  issue_id: string
  id: string
  summary: string
  raised_at: Date
  done_at: Date | null
  closed_kind: string | null
  answered: boolean | null
  reached_owner_at: Date | null
  check_command: string | null
  done_when: string | null
  check_at: Date | null
  check_note: string | null
}

/**
 * The Issue's Errands, oldest first. An open Errand with a check is next checked by the desk pass: six hours after the last
 * pass at the latest (the owner's return, or `factory errand check`, runs it sooner), at once when that is already past.
 */
export async function loadErrands(sql: SQL, id: string, now: Date): Promise<ReadErrandLine[]> {
  return (await errandsOfIssues(sql, [id], now)).get(id) ?? []
}

async function errandsOfIssues(sql: SQL, ids: readonly string[], now: Date): Promise<Map<string, ReadErrandLine[]>> {
  const rows: ErrandRow[] = await sql`
    SELECT issue_id, id, summary, raised_at, done_at, closed_kind, answered, reached_owner_at, check_command, done_when,
      check_at, check_note
    FROM factory.errands WHERE issue_id IN ${sql([...ids])} ORDER BY raised_at, id`
  if (rows.length === 0) return byIssue<ReadErrandLine>(ids, [], () => '')
  const [pass]: { at: Date }[] = await sql`SELECT at FROM factory.desk_pass`
  const next = new Date(Math.max(now.getTime(), (pass?.at.getTime() ?? 0) + DESK_EVERY_MS))
  const lineOf = (row: ErrandRow): ReadErrandLine => ({
    id: row.id,
    summary: row.summary,
    state: row.done_at ? 'closed' : 'open',
    raisedAt: row.raised_at.toISOString(),
    closedAt: row.done_at?.toISOString() ?? null,
    closedKind: row.closed_kind,
    answered: row.answered === true,
    reachedOwner: row.reached_owner_at !== null,
    hasCheck: (row.done_when ?? row.check_command) !== null,
    lastCheckedAt: row.check_at?.toISOString() ?? null,
    checkNote: row.check_note,
    nextCheckAt: !row.done_at && (row.done_when ?? row.check_command) !== null ? next.toISOString() : null,
  })
  return new Map([...byIssue(ids, rows, (row) => row.issue_id)].map(([id, own]) => [id, own.map(lineOf)]))
}

interface GateRow {
  issue_id: string
  id: string | number | bigint
  ref: string
  default_answer: string | null
  due: Date | null
  outcome: string | null
  answered_by: string | null
  answered_at: Date | null
  note: string | null
}

async function gatesOfIssues(sql: SQL, ids: readonly string[]): Promise<Map<string, ReadGateLine[]>> {
  const rows: GateRow[] = await sql`
    SELECT issue_id, id, ref, default_answer, due, outcome, answered_by, answered_at, note FROM factory.planning_gates
    WHERE issue_id IN ${sql([...ids])} AND kind = 'owner' ORDER BY created_at, id`
  const lineOf = (row: GateRow): ReadGateLine => ({
    id: `gate_${row.id}`,
    question: row.ref,
    default: row.default_answer,
    by: row.due?.toISOString() ?? null,
    answer: row.outcome,
    answeredBy: row.answered_by,
    answeredAt: row.answered_at?.toISOString() ?? null,
    note: row.note,
  })
  return new Map([...byIssue(ids, rows, (row) => row.issue_id)].map(([id, own]) => [id, own.map(lineOf)]))
}

interface DetailInput {
  quota: ReadonlyMap<string, ReadAccountQuota>
  queue?: QueueOf
  redact?: boolean
}

const PlanName = z.object({ id: z.string(), name: z.string().nullable(), title: z.string().nullable() })

/** Each stored plan's name by its id. */
async function planNamesOf(sql: SQL, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const found: unknown[] = await sql`SELECT id, name, title FROM factory.plans WHERE id IN ${sql(ids)}`
  return new Map(
    found.map((raw) => {
      const row = PlanName.parse(raw)
      return [row.id, storedPlanName(row.id, row)]
    }),
  )
}

/** `GET /v1/issues/:id`: the card with its timeline, evidence, asks and sessions; undefined for no such Issue. */
export async function issueDetail(
  deps: SessionDeps,
  { id, ...input }: DetailInput & { id: string },
): Promise<ReadIssueDetail | undefined> {
  return (await issueDetails(deps, { ...input, ids: [id] })).get(id)
}

/** `issueDetail` of several Issues with the queries of one: each reads all the ids at once. An id with no Issue has no entry. */
export async function issueDetails(
  deps: SessionDeps,
  input: DetailInput & { ids: readonly string[] },
): Promise<Map<string, ReadIssueDetail>> {
  const { sql } = deps
  const rows = await rowsOf(sql, input.ids)
  if (rows.length === 0) return new Map()
  const ids = rows.map((row) => row.id)
  const { cards, leads } = await build(deps, rows, input.quota, input.queue, input.redact === true, true)
  const events: (SheetRecord & { issue_id: string })[] = await sql`
    SELECT issue_id, at, kind, payload, actor, version, key FROM factory.issue_events
    WHERE issue_id IN ${sql(ids)} AND result = 'applied' ORDER BY issue_id, version`
  const proof: { issue_id: string; kind: string; at: Date; payload: unknown }[] = await sql`
    SELECT issue_id, kind, at, payload FROM factory.quality_evidence WHERE issue_id IN ${sql(ids)} ORDER BY at`
  const decisions: DecisionRow[] = await sql`
    SELECT d.issue_id, d.id, d.recommendation, d.checked, d.settled_by, d.answered_at, d.withdrawn_at, d.question, d.options,
      d.no_answer, d.holding_answer AS answer, d.asked_at, p.words AS under_words, p.given_at AS under_given
    FROM factory.decisions d
    -- the standing word it was settled under; its source begins with the word's id
    LEFT JOIN factory.permissions p ON d.settled_by = 'permission' AND p.id = split_part(d.source, ' ', 1)
    WHERE d.issue_id IN ${sql(ids)} ORDER BY d.asked_at`
  const [triage, notes, artifacts, shipping] = await Promise.all([
    triageOfIssues(sql, ids),
    notesOfIssues(sql, ids),
    artifactsOfIssues(sql, ids),
    shippingOfIssues(sql, ids),
  ])
  const gates = await gatesOfIssues(sql, ids)
  const orderedBy = await orderedByOfIssues(sql, rows)
  const planNames = await planNamesOf(
    sql,
    rows.flatMap((row) => (row.plan === null ? [] : [row.plan])),
  )
  const errands = await errandsOfIssues(sql, ids, deps.clock.now())
  const edges = await edgesOfIssues(sql, ids)
  const atOwner = await atOwnerOfIssues(sql, ids)
  const questions = await questionsOfIssues(sql, ids)
  const eventsOf = byIssue(ids, events, (event) => event.issue_id)
  const redFixes = await redFixesOfIssues(sql, events)
  const proofOf = byIssue(ids, proof, (line) => line.issue_id)
  const decisionsOf = byIssue(ids, decisions, (decision) => decision.issue_id)
  const details = await Promise.all(
    rows.map(async (row, index): Promise<[string, ReadIssueDetail] | null> => {
      const card = cards[index]
      if (!card) return null
      const own = eventsOf.get(row.id) ?? []
      const { facts } = currentSheet(own).sheet
      const ownerGates = gates.get(row.id) ?? []
      const started = own.findLast((event) => event.kind === 'lead_started')
      const ranOn = isRecord(started?.payload) ? seatOf(started.payload.seat) : null
      const filer = Filer.safeParse(row.filed?.filer)
      const ship = own.findLast((event) => event.kind === 'shipped')
      const detail: ReadIssueDetail = {
        ...card,
        ...(facts.length > 0 ? { facts } : {}),
        why: whyOf(facts),
        filer: filer.success ? filer.data : null,
        plan: row.plan,
        ...(planNames.has(row.plan ?? '') ? { planName: planNames.get(row.plan ?? '') } : {}),
        orderedBy: orderedBy.get(row.id) ?? null,
        ranOn: ranOn && {
          tier: ranOn.tier,
          effort: ranOn.effort,
          role: ranOn.role,
          program:
            isRecord(started?.payload) && isRecord(started.payload.seat)
              ? (text(started.payload.seat.program) ?? DEFAULT_PROGRAM)
              : DEFAULT_PROGRAM,
        },
        triage: triage.get(row.id) ?? [],
        notes: notes.get(row.id) ?? [],
        redBranchFix: redFixes.get(row.id) ?? null,
        timeline: timelineOf(row.id, own),
        evidence: evidenceOf(proofOf.get(row.id) ?? []),
        asks: asksOf(decisionsOf.get(row.id) ?? []),
        artifacts: artifacts.get(row.id) ?? [],
        shipping: shipping.get(row.id) ?? [],
        shown: ship ? await shipShown(ship.payload, deps.keptPicture) : null,
        errands: errands.get(row.id) ?? [],
        sessions: (leads.get(row.id) ?? []).map((lead) => lead.card),
        edges: edges.get(row.id) ?? { after: [], before: [] },
        atOwner: {
          ...(atOwner.get(row.id) ?? { decisions: [], review: null }),
          questions: questions.filter((question) => question.issue === row.id),
        },
        ...(ownerGates.length > 0 ? { ownerGates } : {}),
      }
      return [row.id, detail]
    }),
  )
  return new Map(details.flatMap((entry) => (entry ? [entry] : [])))
}

/** Per Issue, the fix of its latest red-branch note (`noted:red-branch:<fix>:<noted>`) that is still open. */
async function redFixesOfIssues(
  sql: SQL,
  events: readonly (SheetRecord & { issue_id: string })[],
): Promise<Map<string, string>> {
  const noted = events.flatMap((event) => {
    const [kind, source, fix] = event.key?.split(':') ?? []
    return kind === 'noted' && source === 'red-branch' && fix ? [{ issue: event.issue_id, fix }] : []
  })
  if (noted.length === 0) return new Map()
  const open: { id: string }[] = await sql`
    SELECT id FROM factory.issues WHERE id IN ${sql(noted.map((note) => note.fix))} AND state <> 'closed'`
  const openIds = new Set(open.map((row) => row.id))
  return new Map(noted.filter((note) => openIds.has(note.fix)).map((note) => [note.issue, note.fix]))
}

const timelineOf = (id: string, events: readonly SheetRecord[]): ReadTimelineLine[] =>
  events.map((event) => {
    const attempt = isRecord(event.payload) ? event.payload.attempt : undefined
    return {
      at: event.at.toISOString(),
      kind: event.kind,
      text: describeEvent(event.kind, event.payload, event.actor),
      session: typeof attempt === 'number' ? leadKeyOf(id, attempt) : null,
    }
  })

const evidenceOf = (proof: readonly { kind: string; at: Date; payload: unknown }[]): ReadEvidenceLine[] =>
  proof.map((line) => ({
    kind: line.kind,
    link: null,
    note: isRecord(line.payload) ? (text(line.payload.note) ?? text(line.payload.summary)) : null,
    at: line.at.toISOString(),
  }))

const asksOf = (decisions: readonly DecisionRow[]): ReadAskLine[] =>
  decisions.map((d) => ({
    id: d.id,
    recommendation: d.recommendation,
    checked: d.checked,
    status: d.answered_at ? 'answered' : d.withdrawn_at ? 'withdrawn' : 'open',
    answeredAt: d.answered_at?.toISOString() ?? null,
    settledBy: d.settled_by,
    question: d.question,
    options: Array.isArray(d.options)
      ? d.options.flatMap((option) => (isRecord(option) && typeof option.label === 'string' ? [option.label] : []))
      : [],
    default: isRecord(d.no_answer) ? text(d.no_answer.default) : null,
    answer: d.answer,
    askedAt: d.asked_at.toISOString(),
    ...(d.under_words !== null && d.under_given !== null
      ? { under: { given: d.under_given.toISOString(), words: d.under_words } }
      : {}),
  }))
