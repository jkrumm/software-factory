import type { SQL } from 'bun'
import * as z from 'zod'
import { boundedRead } from './bounded.ts'
import { reportCauseOnce } from './report-cause.ts'
import { recordsOfSessions, spawnSessionIds, USAGE_TIMEOUT_MS } from './usage.ts'

const Reported = z.array(z.object({ issue_id: z.string(), claude: z.string() }))
const ReportedAttempts = z.array(
  z.object({ issue_id: z.string(), attempt: z.coerce.number().int(), claude: z.string() }),
)
const Spawns = z.array(z.object({ issue_id: z.string(), key: z.string() }))
const Tagged = z.array(z.object({ id: z.coerce.string(), number: z.string() }))
const Sessions = z.array(z.object({ id: z.coerce.string(), claude: z.string() }))
const Spend = z.array(z.object({ id: z.coerce.string(), cost: z.coerce.number() }))

/** What usage bills an Issue under: its `usage.sessions` ids, and the spawn ids of its leads (`recordsOfSessions`). */
interface Billed {
  sessions: Set<string>
  spawned: Set<string>
}

const unionOf = (sets: Iterable<ReadonlySet<string>>): string[] => {
  const all = new Set<string>()
  for (const set of sets) for (const id of set) all.add(id)
  return [...all]
}

/**
 * The usage sessions of each Issue. A session is an Issue's when usage tagged it with the Issue's number, or when it is (or
 * is a subagent of) a Claude session a lead of the Issue reported in its hook events (`claudeSessionId`), or runs under a
 * lead's spawn id; one session can be two Issues'. All sides are looked up from lists, never joined row by row: an OR join
 * with a correlated subselect could use no index and ran past 100 s on the shared database.
 */
async function billedOf(tx: SQL, issues: readonly string[]): Promise<Map<string, Billed>> {
  const billed = new Map(issues.map((issue): [string, Billed] => [issue, { sessions: new Set(), spawned: new Set() }]))
  if (billed.size === 0) return billed
  const ids = tx.array([...billed.keys()], 'TEXT')
  const issuesOf = new Map<string, Set<string>>()
  const own = (claude: string, issue: string) => {
    const owners = issuesOf.get(claude) ?? new Set<string>()
    issuesOf.set(claude, owners.add(issue))
  }
  const reported = Reported.parse(
    await tx`
      SELECT DISTINCT issue_id, payload->>'claudeSessionId' AS claude FROM factory.lead_hook_events
      WHERE issue_id = ANY(${ids}) AND payload->>'claudeSessionId' IS NOT NULL`,
  )
  for (const row of reported) own(row.claude, row.issue_id)
  // an OpenCode lead's gateway rows bind to its spawn id, not to a Claude session its hooks reported
  const spawns = Spawns.parse(
    await tx`
      SELECT DISTINCT issue_id, 'lead-' || substr(issue_id, 7) || '-' || (payload->>'attempt') AS key
      FROM factory.issue_events
      WHERE kind = 'lead_started' AND result = 'applied' AND payload->>'attempt' IS NOT NULL AND issue_id = ANY(${ids})`,
  )
  for (const row of spawns)
    for (const id of spawnSessionIds(row.key)) {
      own(id, row.issue_id)
      billed.get(row.issue_id)?.spawned.add(id)
    }
  const numbers = [...billed.keys()].map((issue) => issue.slice('issue_'.length))
  const tagged = Tagged.parse(
    await tx`
      SELECT s.id, s.issue_id AS number FROM usage.sessions s WHERE s.issue_id = ANY(${tx.array(numbers, 'TEXT')})`,
  )
  for (const row of tagged) billed.get(`issue_${row.number}`)?.sessions.add(row.id)
  if (issuesOf.size === 0) return billed
  for (const row of await sessionsUnder(tx, [...issuesOf.keys()]))
    for (const issue of issuesOf.get(row.claude) ?? []) billed.get(issue)?.sessions.add(row.id)
  return billed
}

/** The usage sessions of these Claude sessions and spawn ids, with their subagents (`<session>:<agent>`). */
const sessionsUnder = async (tx: SQL, claude: readonly string[]) =>
  Sessions.parse(
    await tx`
      SELECT s.id, split_part(s.source_session_id, ':', 1) AS claude FROM usage.sessions s
      WHERE split_part(s.source_session_id, ':', 1) = ANY(${tx.array([...claude], 'TEXT')})`,
  )

/** The usage sessions of all these Issues, each once. */
export async function sessionsOfIssues(tx: SQL, issues: readonly string[]): Promise<string[]> {
  return unionOf([...(await billedOf(tx, issues)).values()].map((of) => of.sessions))
}

export interface Attempt {
  issue_id: string
  attempt: number
}

export const attemptKey = (a: Attempt): string => `${a.issue_id}#${a.attempt}`

export interface IssueCosts {
  /** Dollars of the sessions of these Issues, a session two of them share counted once. */
  readonly ofIssues: (issues: readonly string[]) => Promise<number | null>
  /**
   * Dollars per attempt (`attemptKey`), by the Claude sessions its hooks reported with their subagents, and its spawn ids.
   * A session usage tagged with an Issue's number but no hook ever reported belongs to no attempt and is not counted here.
   */
  readonly ofAttempts: (attempts: readonly Attempt[]) => Promise<Map<string, number> | null>
}

/**
 * The dollars the usage schema priced, for the groups one request asks about: it finds the sessions of an Issue once and
 * sums a session once, so a caller that first asks for all its Issues pays for them in one pass and each group after that is
 * added up in memory. Made per request, never kept: it does not see a later record. A figure is null (never zero, and not
 * remembered) when the schema is not there, the role may not read it or a statement ran past the timeout.
 */
export function issueCosts(sql: SQL, timeoutMs = USAGE_TIMEOUT_MS): IssueCosts {
  const billed = new Map<string, Billed>()
  const spent = new Map<string, number>()

  const read = async <T>(fn: (tx: SQL) => Promise<T>): Promise<T | null> => {
    try {
      return await boundedRead(sql, timeoutMs, async (tx) => {
        const [row] =
          await tx`SELECT to_regclass('usage.sessions') IS NOT NULL AND to_regclass('usage.records_unique') IS NOT NULL AS present`
        return z.object({ present: z.boolean() }).parse(row).present ? await fn(tx) : null
      })
    } catch (error) {
      reportCauseOnce('issue.costs', error, { 'limit.ms': timeoutMs })
      return null
    }
  }

  const known = (ids: readonly string[]): boolean => ids.every((id) => spent.has(id))
  /** One id unknown reads them all again: a record the usage side links meanwhile is then never counted under both its ids. */
  const load = async (tx: SQL, sessions: readonly string[], spawned: readonly string[]): Promise<void> => {
    if (known(sessions) && known(spawned)) return
    const rows = Spend.parse(
      await tx`
        SELECT coalesce(r.session_id::text, r.lane_detail->>'session') AS id, coalesce(sum(r.cost_usd), 0)::float8 AS cost
        FROM ${recordsOfSessions(tx, sessions, spawned)}
        GROUP BY 1`,
    )
    for (const id of [...sessions, ...spawned]) spent.set(id, 0)
    for (const row of rows) spent.set(row.id, row.cost)
  }
  const sum = (ids: readonly string[]): number => ids.reduce((total, id) => total + (spent.get(id) ?? 0), 0)

  return {
    ofIssues: async (issues) => {
      if (issues.length === 0) return 0
      const idsOf = () => {
        const of = issues.flatMap((issue) => billed.get(issue) ?? [])
        return { sessions: unionOf(of.map((b) => b.sessions)), spawned: unionOf(of.map((b) => b.spawned)) }
      }
      const total = () => {
        const { sessions, spawned } = idsOf()
        return known(sessions) && known(spawned) ? sum(sessions) + sum(spawned) : null
      }
      const missing = issues.filter((issue) => !billed.has(issue))
      const kept = missing.length === 0 ? total() : null
      if (kept !== null) return kept
      return read(async (tx) => {
        for (const [issue, of] of await billedOf(tx, missing)) billed.set(issue, of)
        const { sessions, spawned } = idsOf()
        await load(tx, sessions, spawned)
        return sum(sessions) + sum(spawned)
      })
    },
    ofAttempts: async (attempts) => {
      if (attempts.length === 0) return new Map()
      return read(async (tx) => {
        const cost = new Map(attempts.map((a): [string, number] => [attemptKey(a), 0]))
        const issues = [...new Set(attempts.map((a) => a.issue_id))]
        const reported = ReportedAttempts.parse(
          await tx`
            SELECT DISTINCT issue_id, attempt, payload->>'claudeSessionId' AS claude FROM factory.lead_hook_events
            WHERE issue_id = ANY(${tx.array(issues, 'TEXT')}) AND payload->>'claudeSessionId' IS NOT NULL`,
        )
        const attemptOf = new Map<string, string>()
        for (const r of reported) {
          const key = attemptKey(r)
          if (cost.has(key) && !attemptOf.has(r.claude)) attemptOf.set(r.claude, key)
        }
        const spawned = new Set<string>()
        for (const a of attempts)
          for (const id of spawnSessionIds(`lead-${a.issue_id.slice('issue_'.length)}-${a.attempt}`)) {
            attemptOf.set(id, attemptKey(a))
            spawned.add(id)
          }
        const sessions = await sessionsUnder(tx, [...attemptOf.keys()])
        await load(
          tx,
          sessions.map((s) => s.id),
          [...spawned],
        )
        const add = (key: string | undefined, id: string) => {
          if (key !== undefined) cost.set(key, (cost.get(key) ?? 0) + (spent.get(id) ?? 0))
        }
        for (const s of sessions) add(attemptOf.get(s.claude), s.id)
        // an unlinked gateway record is summed under its spawn id
        for (const id of spawned) add(attemptOf.get(id), id)
        return cost
      })
    },
  }
}
