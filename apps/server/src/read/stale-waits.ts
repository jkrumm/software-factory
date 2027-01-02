import type { SQL } from 'bun'
import * as z from 'zod'
import {
  STALE_WAIT_HOURS,
  type StaleWaitEntry,
  type StaleWaitGroup,
  type StaleWaitKind,
  type StaleWaitParked,
  type StaleWaitsModel,
  holdKindOf,
  isHoldKind,
} from '@software-factory/contract'
import { LOOP_ACTORS } from '../kernel/events.ts'
import { projectOf } from '../kernel/project-of.ts'
import { notBeforeMs } from './chain.ts'
import { liveQueueRows, QueueRow, type QueueReasons, readOpenIssueRows, switchesOf } from './flow.ts'
import { holdOf, type PulseFacts, type PulseIssue } from './pulse.ts'
import { isWorkRepo, loadOpenProjects, REDACTED_REPO } from './work.ts'

const HOUR_MS = 3_600_000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** What the log records of one open Issue's wait: when it began, who began it and what it names. */
export interface WaitFacts {
  began: Date | null
  /** the actor of the event that began the wait */
  by: string | null
  after: readonly string[]
  until: string | null
  /** the checkpoint a person's wait holds */
  holds: string | null
}

/** What keeps one Issue from starting or resuming, beside a drain or a pause: its open edges, gates and pending rows. */
export interface OpenWaits {
  /** `until`: the end of a days hold after a closed blocker; `broken`: the blocker closed without shipping */
  edges: readonly { after: string; until: string | null; broken: boolean }[]
  gates: readonly { kind: string; ref: string }[]
  /** it waits for a row that has no Issue yet */
  pending: boolean
}

export interface LastAct {
  at: Date
  actor: string
  kind: string
}

export interface StaleWaitFacts {
  now: Date
  queueRead: boolean
  issues: readonly PulseIssue[]
  /** per waiting Issue */
  waits: ReadonlyMap<string, WaitFacts>
  lastActs: ReadonlyMap<string, LastAct>
  /** the `working` Issues whose attempt's lead is gone or dormant, since when: nothing runs them */
  leadless: ReadonlyMap<string, Date>
  /** per Issue; absent: nothing but its own state holds it */
  openWaits: ReadonlyMap<string, OpenWaits>
  switches: PulseFacts['switches']
  blockers: PulseFacts['blockers']
  projectOf: PulseFacts['projectOf']
  hidden: PulseFacts['hidden']
  nameOf: PulseFacts['nameOf']
}

const kindOfWait = (reason: string | null): StaleWaitKind => {
  switch (reason) {
    case 'timer':
      return 'timer'
    case 'dependency':
    case 'release':
      return 'dependency'
    case 'decision':
    case 'errand':
    case 'review':
      return 'gate'
    case 'external':
      return 'review'
    case 'paused':
      return 'paused'
    default:
      return 'stalled'
  }
}

/** A gate hold waits on something outside the factory (a pull request, a date): the nearest word is a reviewer's; its root names the gate. */
const kindOfHold = (kind: string): StaleWaitKind =>
  kind === 'drain'
    ? 'drain'
    : kind === 'date'
      ? 'timer'
      : kind === 'chain'
        ? 'dependency'
        : kind === 'gate'
          ? 'review'
          : kind === 'plan_paused'
            ? 'paused'
            : 'gate'

const dayOf = (iso: string): string => {
  const date = new Date(iso)
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
}

/** The setter the log records; the factory's own code is nobody. */
const setterOf = (actor: string | null): string => (actor === null || actor === 'factory' ? 'none' : actor)

/**
 * Whether an Issue's wait ends by itself or was stopped on purpose: a drain, a timer, date or date gate still ahead, a
 * pause of it or its plan, or edges whose every blocker is open and not stale itself (`isStale`). A wait with no stated
 * end, a time that has passed and a cycle are not.
 */
function parkedBy(
  facts: StaleWaitFacts,
  isStale: (issue: PulseIssue, parked: () => boolean) => boolean,
): (id: string) => boolean {
  const nowMs = facts.now.getTime()
  const issues = new Map(facts.issues.map((issue) => [issue.id, issue]))
  const ahead = (at: string | null | undefined): boolean => at != null && notBeforeMs(at) > nowMs
  const parked = (id: string, path: Set<string>): boolean => {
    const issue = issues.get(id)
    if (!issue || path.has(id)) return false
    const waits = facts.openWaits.get(id)
    const behind: string[] = []
    const ends: boolean[] = []
    if (issue.state === 'waiting') {
      if (issue.waitReason === 'paused') return true
      if (issue.waitReason === 'timer') return ahead(facts.waits.get(id)?.until)
      if (issue.waitReason !== 'dependency') return false
      // a blocker the wait names with no edge of its own
      const edged = new Set(waits?.edges.map((edge) => edge.after))
      behind.push(...(facts.waits.get(id)?.after ?? []).filter((after) => issues.has(after) && !edged.has(after)))
    } else if (issue.state === 'queued' || issue.state === 'settling') {
      const kind = holdKindOf(issue.queue)
      // the queue names a drain only when nothing of the Issue's own holds it: a gate or a chain follows its roots
      if (kind === 'plan_paused' || kind === 'plan_later' || kind === 'drain') return true
      if (kind === 'date') ends.push(ahead(issue.queue?.opensAt))
    } else return false
    for (const edge of waits?.edges ?? []) {
      if (edge.broken) ends.push(false)
      else if (edge.until !== null) ends.push(ahead(edge.until))
      else behind.push(edge.after)
    }
    ends.push(...(waits?.gates ?? []).map((gate) => gate.kind === 'date' && ahead(gate.ref)))
    if (waits?.pending) ends.push(false)
    path.add(id)
    ends.push(...behind.map((after) => moving(after, path)))
    path.delete(id)
    return ends.length > 0 && ends.every(Boolean)
  }
  /**
   * A blocker that moves: open and not stale itself. A closed one and one already on the path (a cycle) do not, nor a
   * queued one whose hold is unread.
   */
  const moving = (id: string, path: Set<string>): boolean => {
    const issue = issues.get(id)
    if (issue === undefined || path.has(id)) return false
    if (!facts.queueRead && (issue.state === 'queued' || issue.state === 'settling')) return false
    return !isStale(issue, () => parked(id, path))
  }
  return (id) => parked(id, new Set())
}

const parkedModel = (kinds: ReadonlyMap<StaleWaitKind, number>): StaleWaitParked => ({
  count: [...kinds.values()].reduce((sum, count) => sum + count, 0),
  byKind: [...kinds]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind)),
})

/**
 * The Issues whose wait or hold has run `STALE_WAIT_HOURS` or more with no act touching them in that time, grouped by
 * project, kind and setter. Pure over its facts, so a fixture answers it. A wait is a `waiting` Issue; a hold is a queued
 * one the Pulse counts as held (a drain, a date, a gate, a chain or a paused plan), read with the Pulse's own
 * `holdOf`; and a `working` one with no live lead. A later plan's Issues are counted out; a parked one (`parkedBy`) is counted apart.
 */
export function staleWaitsOf(facts: StaleWaitFacts): StaleWaitsModel {
  const limit = STALE_WAIT_HOURS * HOUR_MS
  const nowMs = facts.now.getTime()
  const entries: StaleWaitEntry[] = []
  /** since when a working Issue has had no live lead; null for any other */
  const leadlessSince = (issue: PulseIssue): Date | null => {
    const lost = issue.state === 'working' ? facts.leadless.get(issue.id) : undefined
    return lost ? new Date(Math.max(issue.since.getTime(), lost.getTime())) : null
  }
  /** since when an Issue has waited, been held or had no lead; null for none of these */
  const waitingSince = (issue: PulseIssue): Date | null => {
    const leadless = leadlessSince(issue)
    if (leadless) return leadless
    if (issue.state === 'waiting') return facts.waits.get(issue.id)?.began ?? issue.since
    // only what is held on purpose goes stale here: a full product or a red line ends by itself
    if (issue.state !== 'queued' || !isHoldKind(holdKindOf(issue.queue))) return null
    // held since the later of the Issue's own move into the queue and the switch that holds it
    return new Date(Math.max(issue.since.getTime(), Date.parse(holdOf(issue, facts).since)))
  }
  const quiet = (at: Date): boolean => nowMs - at.getTime() >= limit
  const unacted = (id: string): boolean => {
    const act = facts.lastActs.get(id)
    return !act || quiet(act.at)
  }
  const isParked = parkedBy(facts, (issue, parked) => {
    const since = waitingSince(issue)
    return since !== null && quiet(since) && unacted(issue.id) && !parked()
  })
  const parked = new Map<StaleWaitKind, number>()
  for (const issue of facts.issues) {
    const waiting = issue.state === 'waiting'
    const since = waitingSince(issue)
    if (since === null || (!waiting && holdKindOf(issue.queue) === 'plan_later')) continue
    let kind: StaleWaitKind
    let setter: string
    let root: string | null
    if (issue.state === 'working') {
      kind = 'stalled'
      setter = 'none'
      root = 'no live lead'
    } else if (waiting) {
      const wait = facts.waits.get(issue.id)
      kind = kindOfWait(issue.waitReason)
      setter = setterOf(wait?.by ?? null)
      root =
        kind === 'timer'
          ? (wait?.until ?? null)
          : kind === 'dependency'
            ? (wait?.after.join(', ') ?? '') || null
            : kind === 'gate' || kind === 'review'
              ? (wait?.holds ?? null)
              : kind === 'stalled'
                ? issue.waitReason
                : null
    } else {
      const hold = holdOf(issue, facts)
      // an owner gate waits on the owner, not on a reviewer
      kind = issue.queue && 'gate' in issue.queue && issue.queue.gate === 'owner' ? 'gate' : kindOfHold(hold.kind)
      setter = setterOf(hold.setBy)
      // a drain is always parked, so its root is never shown
      // the queue's words belong to its first reason, so they stand only for that one
      const said = holdKindOf(issue.queue) === issue.queue?.kind ? issue.queue?.message : undefined
      root = hold.kind === 'date' ? hold.until : hold.kind === 'chain' ? hold.after : (said ?? hold.kind)
    }
    if (!quiet(since) || !unacted(issue.id)) continue
    const act = facts.lastActs.get(issue.id) ?? null
    if (isParked(issue.id)) {
      // a gate that is parked is a date gate: it waits for the clock
      const as = kind === 'gate' || kind === 'review' ? 'timer' : kind
      parked.set(as, (parked.get(as) ?? 0) + 1)
      continue
    }
    const project = facts.projectOf(issue.repo)
    const redacted = facts.hidden(project)
    entries.push({
      issue: issue.id,
      repo: redacted ? REDACTED_REPO : issue.repo,
      project: facts.nameOf(project),
      kind,
      root: redacted ? null : root,
      setter,
      since: since.toISOString(),
      hours: Math.floor((nowMs - since.getTime()) / HOUR_MS),
      lastAct: act && { at: act.at.toISOString(), actor: act.actor, kind: act.kind },
    })
  }
  entries.sort((a, b) => a.since.localeCompare(b.since) || a.issue.localeCompare(b.issue, 'en', { numeric: true }))

  const grouped = new Map<string, StaleWaitGroup>()
  for (const entry of entries) {
    const key = JSON.stringify([entry.project, entry.kind, entry.setter])
    const seen = grouped.get(key)
    // entries are oldest first, so the first of a group is its oldest
    const since = seen?.since ?? entry.since
    const count = (seen?.count ?? 0) + 1
    grouped.set(key, {
      project: entry.project,
      kind: entry.kind,
      setter: entry.setter,
      count,
      since,
      words: `${entry.project} ${entry.kind} x${count} since ${dayOf(since)}, setter ${entry.setter}`,
    })
  }
  return {
    at: facts.now.toISOString(),
    thresholdHours: STALE_WAIT_HOURS,
    queueRead: facts.queueRead,
    count: entries.length,
    parked: parkedModel(parked),
    groups: [...grouped.values()].sort((a, b) => b.count - a.count || a.since.localeCompare(b.since)),
    entries,
  }
}

const WaitRow = z.object({
  id: z.string(),
  wait: z
    .object({
      after: z.array(z.string()).optional(),
      gates: z.array(z.string()).optional(),
      until: z.string().optional(),
      holds: z.object({ id: z.string() }).loose().optional(),
    })
    .loose()
    .nullable(),
  began: z.date().nullable(),
  by: z.string().nullable(),
})
const LeadlessRow = z.object({ id: z.string(), since: z.date() })
const ActRow = z.object({ id: z.string(), at: z.date(), actor: z.string(), kind: z.string() })
const EdgeRow = z.object({
  issue_id: z.string(),
  after_issue: z.string(),
  days: z.number().nullable(),
  broken: z.boolean(),
  after_closed: z.boolean(),
  closed_at: z.date().nullable(),
})
const GateRow = z.object({ issue_id: z.string(), kind: z.string(), ref: z.string() })
const PendingRow = z.object({ issue_id: z.string() })
const ProjectRow = z.object({ name: z.string(), repo: z.string() })

/**
 * The stale waits over the database and the capacity use case's queue reasons (a held Issue is queued, and only that read
 * says why). Open Issues only: one read of each wait and of the newest act per waiting or queued Issue. Read-only SQL.
 */
export async function readStaleWaits(
  sql: SQL,
  options: {
    now: Date
    queue?: QueueReasons | null
    /** the read token: a work repo's name and root go */
    redact?: boolean
  },
): Promise<StaleWaitsModel> {
  const { now } = options
  const openProjects = options.redact ? await loadOpenProjects(sql) : []
  const hidden = (project: string): boolean => options.redact === true && isWorkRepo(project, openProjects)
  const [open, waitRows, actRows, leadlessRows, edgeRows, gateRows, pendingRows, projectRows, switchRows] =
    await Promise.all([
      readOpenIssueRows(sql),
      sql`
      SELECT i.id, e.wait, s.at AS began, s.actor AS by
      FROM factory.issues i
      JOIN LATERAL (
        SELECT x.wait FROM factory.issue_events x
        WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
      ) e ON true
      LEFT JOIN factory.issue_events s
        ON s.issue_id = i.id AND s.result = 'applied' AND s.version = (e.wait->>'since')::int
      WHERE i.state = 'waiting'` as Promise<unknown[]>,
      sql`
      SELECT i.id, a.at, a.actor, a.kind
      FROM factory.issues i
      JOIN LATERAL (
        (SELECT x.at, x.actor, x.kind FROM factory.issue_events x
          WHERE x.issue_id = i.id AND x.result = 'applied' AND x.actor NOT IN ${sql([...LOOP_ACTORS])}
            AND (x.actor NOT LIKE 'plan:%' OR x.kind = 'amended')
          ORDER BY x.version DESC LIMIT 1)
        UNION ALL
        -- an edge someone wrote (a plan row's file or a verb), never one triage or the queue inferred
        (SELECT g.at, CASE WHEN g.source LIKE 'file:%' THEN 'plan:' || substr(g.source, 6) ELSE g.actor END,
            'edge_added'
          FROM factory.edge_events g
          WHERE g.issue_id = i.id AND g.op = 'added' AND g.kind IN ('after', 'needs')
            AND (g.source LIKE 'file:%' OR g.source IN ('verb', 'owner'))
          ORDER BY g.id DESC LIMIT 1)
        ORDER BY 1 DESC LIMIT 1
      ) a ON true
      WHERE i.state IN ('waiting', 'queued', 'settling', 'working')` as Promise<unknown[]>,
      sql`
      SELECT i.id, coalesce(a.gone_at, a.dormant_at) AS since
      FROM factory.issues i JOIN factory.lead_attempts a ON a.issue_id = i.id AND a.attempt = i.attempt
      WHERE i.state = 'working' AND (a.gone_at IS NOT NULL OR a.dormant_at IS NOT NULL)` as Promise<unknown[]>,
      // every unsatisfied edge that holds: an open blocker, a days hold still running and a broken one
      sql`
      SELECT e.issue_id, e.after_issue, e.days, e.held_at IS NOT NULL AS broken, b.state = 'closed' AS after_closed,
        c.at AS closed_at
      FROM factory.planning_edges e
      JOIN factory.issues i ON i.id = e.issue_id AND i.state <> 'closed'
      JOIN factory.issues b ON b.id = e.after_issue
      LEFT JOIN LATERAL (
        SELECT x.at FROM factory.issue_events x
        WHERE b.state = 'closed' AND x.issue_id = b.id AND x.result = 'applied' AND x.to_state = 'closed'
        ORDER BY x.version DESC LIMIT 1
      ) c ON true
      WHERE e.satisfied_at IS NULL AND e.kind IN ('after', 'needs')
        AND (b.state <> 'closed' OR e.held_at IS NOT NULL OR e.days IS NOT NULL)
      ORDER BY e.issue_id, e.after_issue` as Promise<unknown[]>,
      sql`
      SELECT g.issue_id, g.kind, g.ref FROM factory.planning_gates g
      JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
      WHERE g.passed_at IS NULL` as Promise<unknown[]>,
      // a row file's wait on a row that has no Issue yet: the last event of the pair is `added`
      sql`
      SELECT p.issue_id FROM (
        SELECT DISTINCT ON (issue_id, target, kind) issue_id, kind, op
        FROM factory.edge_events WHERE position(':' in target) > 0
        ORDER BY issue_id, target, kind, id DESC
      ) p JOIN factory.issues i ON i.id = p.issue_id AND i.state <> 'closed'
      WHERE p.op = 'added' AND p.kind IN ('after', 'needs')` as Promise<unknown[]>,
      sql`SELECT name, repo FROM factory.planning_projects` as Promise<unknown[]>,
      sql`SELECT project, state, prio, set_at, set_by, reason, until, paused FROM factory.capacity_queue_states` as Promise<
        unknown[]
      >,
    ])
  const projects = projectRows.map((raw) => ProjectRow.parse(raw))
  const queue = options.queue ?? null
  const waits = new Map<string, WaitFacts>()
  for (const raw of waitRows) {
    const row = WaitRow.parse(raw)
    waits.set(row.id, {
      began: row.began,
      by: row.by,
      after: [...(row.wait?.after ?? []), ...(row.wait?.gates ?? [])],
      until: row.wait?.until ?? null,
      holds: row.wait?.holds?.id ?? null,
    })
  }
  const lastActs = new Map<string, LastAct>()
  for (const raw of actRows) {
    const row = ActRow.parse(raw)
    lastActs.set(row.id, { at: row.at, actor: row.actor, kind: row.kind })
  }
  const edges = edgeRows.map((raw) => EdgeRow.parse(raw))
  const openWaits = new Map<
    string,
    { edges: OpenWaits['edges'][number][]; gates: OpenWaits['gates'][number][]; pending: boolean }
  >()
  const waitsOf = (id: string) => {
    const seen = openWaits.get(id) ?? { edges: [], gates: [], pending: false }
    openWaits.set(id, seen)
    return seen
  }
  for (const edge of edges) {
    const until =
      edge.days !== null && edge.closed_at !== null
        ? new Date(edge.closed_at.getTime() + edge.days * 24 * HOUR_MS).toISOString()
        : null
    waitsOf(edge.issue_id).edges.push({ after: edge.after_issue, until, broken: edge.broken })
  }
  for (const raw of gateRows) {
    const row = GateRow.parse(raw)
    waitsOf(row.issue_id).gates.push({ kind: row.kind, ref: row.ref })
  }
  for (const raw of pendingRows) waitsOf(PendingRow.parse(raw).issue_id).pending = true
  const projectName = (repo: string): string => projectOf(projects, repo)?.name ?? repo
  return staleWaitsOf({
    now,
    queueRead: queue !== null,
    issues: open.map((row) => ({
      id: row.id,
      repo: row.repo,
      state: row.state,
      waitReason: row.wait_reason,
      since: row.since,
      queue: row.state === 'queued' || row.state === 'settling' ? (queue?.get(row.id) ?? null) : null,
    })),
    waits,
    lastActs,
    leadless: new Map(leadlessRows.map((raw) => LeadlessRow.parse(raw)).map((row) => [row.id, row.since])),
    openWaits,
    switches: switchesOf(
      liveQueueRows(
        switchRows.map((raw) => QueueRow.parse(raw)),
        now,
      ),
    ),
    blockers: new Map(
      edges.filter((edge) => !edge.after_closed).map((edge) => [edge.issue_id, edge.after_issue] as const),
    ),
    projectOf: projectName,
    hidden,
    nameOf: (project) => (hidden(project) ? REDACTED_REPO : project),
  })
}
