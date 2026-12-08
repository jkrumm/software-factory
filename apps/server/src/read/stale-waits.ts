import type { SQL } from 'bun'
import * as z from 'zod'
import {
  pulseStateOf,
  STALE_WAIT_HOURS,
  type StaleWaitEntry,
  type StaleWaitGroup,
  type StaleWaitKind,
  type StaleWaitsModel,
} from '@software-factory/contract'
import { projectOf } from '../kernel/project-of.ts'
import { liveQueueRows, QueueRow, type QueueReasons, readOpenIssueRows, switchesOf } from './flow.ts'
import { holdOf, type PulseFacts, type PulseIssue } from './pulse.ts'
import { isWorkRepo, loadOpenProjects, REDACTED_REPO } from './work.ts'

const HOUR_MS = 3_600_000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The actors that are the factory's own loops: what they do to an Issue is no act. */
const LOOP_ACTORS = ['factory', 'steward', 'judge', 'plan-steward']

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
 * The Issues whose wait or hold has run `STALE_WAIT_HOURS` or more with no act touching them in that time, grouped by
 * project, kind and setter. Pure over its facts, so a fixture answers it. A wait is a `waiting` Issue; a hold is a queued
 * one the Pulse counts as held (a drain, a date, a gate, a chain, a Spec or a paused plan), read with the Pulse's own
 * `holdOf`. A shelved plan's Issues are counted out.
 */
export function staleWaitsOf(facts: StaleWaitFacts): StaleWaitsModel {
  const limit = STALE_WAIT_HOURS * HOUR_MS
  const nowMs = facts.now.getTime()
  const entries: StaleWaitEntry[] = []
  for (const issue of facts.issues) {
    const waiting = issue.state === 'waiting'
    if (!waiting && pulseStateOf({ state: issue.state, queueKind: issue.queue?.kind ?? null }) !== 'held') continue
    if (!waiting && issue.queue?.kind === 'plan_shelved') continue
    let kind: StaleWaitKind
    let since: Date
    let setter: string
    let root: string | null
    if (waiting) {
      const wait = facts.waits.get(issue.id)
      kind = kindOfWait(issue.waitReason)
      since = wait?.began ?? issue.since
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
      // held since the later of the Issue's own move into the queue and the switch that holds it
      since = new Date(Math.max(issue.since.getTime(), Date.parse(hold.since)))
      setter = setterOf(hold.setBy)
      root =
        hold.kind === 'drain'
          ? `switch ${hold.project ?? 'queue'}`
          : hold.kind === 'date'
            ? hold.until
            : hold.kind === 'chain'
              ? hold.after
              : hold.kind === 'gate' || hold.kind === 'plan_paused'
                ? (issue.queue?.message ?? hold.kind)
                : 'spec'
    }
    if (nowMs - since.getTime() < limit) continue
    const act = facts.lastActs.get(issue.id) ?? null
    if (act && nowMs - act.at.getTime() < limit) continue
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
const ActRow = z.object({ id: z.string(), at: z.date(), actor: z.string(), kind: z.string() })
const EdgeRow = z.object({ issue_id: z.string(), after_issue: z.string() })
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
  const [open, waitRows, actRows, edgeRows, projectRows, switchRows] = await Promise.all([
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
        SELECT x.at, x.actor, x.kind FROM factory.issue_events x
        WHERE x.issue_id = i.id AND x.result = 'applied' AND x.actor NOT IN ${sql(LOOP_ACTORS)} AND x.actor NOT LIKE 'plan:%'
        ORDER BY x.version DESC LIMIT 1
      ) a ON true
      WHERE i.state IN ('waiting', 'queued', 'settling')` as Promise<unknown[]>,
    sql`
      SELECT e.issue_id, e.after_issue FROM factory.planning_edges e
      JOIN factory.issues i ON i.id = e.issue_id AND i.state <> 'closed'
      JOIN factory.issues b ON b.id = e.after_issue AND b.state <> 'closed'
      WHERE e.satisfied_at IS NULL AND e.kind IN ('after', 'needs') ORDER BY e.issue_id, e.after_issue` as Promise<
      unknown[]
    >,
    sql`SELECT name, repo FROM factory.planning_projects` as Promise<unknown[]>,
    sql`SELECT project, state, prio, set_at, set_by, reason, until FROM factory.capacity_queue_states` as Promise<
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
    switches: switchesOf(
      liveQueueRows(
        switchRows.map((raw) => QueueRow.parse(raw)),
        now,
      ),
    ),
    blockers: new Map(edgeRows.map((raw) => EdgeRow.parse(raw)).map((row) => [row.issue_id, row.after_issue] as const)),
    projectOf: projectName,
    hidden,
    nameOf: (project) => (hidden(project) ? REDACTED_REPO : project),
  })
}
