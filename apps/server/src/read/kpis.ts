import type { SQL } from 'bun'
import * as z from 'zod'
import {
  DEFAULT_DAYS,
  HISTORY_WINDOWS,
  type Kpi,
  type KpiModel,
  type KpiPart,
  type OwnerLoad,
  THRESHOLDS,
} from '@software-factory/contract'
import { boundedRead } from './bounded.ts'
import { MIN_SAMPLES, percentile, per, shareOf, windowOf } from './stats.ts'
import { catalogFields, type CatalogField } from './kpi-fields.ts'
import { ERRAND_CLASSES, ERRAND_SOURCES, errandClass, errandSource } from './errand-class.ts'
import { countedFrom } from '../kernel/epoch.ts'
import { QUEUE_GROUPS, admissionWaits, hoursByKind, isWait, queuedHours } from './queue-time.ts'
import { cycleBesideFigures, SHIPPED_OUTCOMES } from './kpis-cycle.ts'
import { firstWatches, flowFigures, passedWithCiRead, verificationParts } from './kpis-flow.ts'
import { FOLLOW_MS, followFigures, followGroups, readFollowShips } from './fix-follow.ts'
import { costBySeat, recordsOfSessions, spawnSessionIds, USAGE_TIMEOUT_MS, type SeatCost } from './usage.ts'

/** The owner's actions on an Issue that the factory should have settled; the events that count are these kinds. */
export const TOUCH_EVENTS = ['noted', 'woken', 'cancelled', 'reopened'] as const

/** The kinds of avoidable touch in words: the friction loop's `touch:<kind>` counts. */
export const TOUCH_LABELS: Readonly<Record<string, string>> = {
  decision_answered: 'Decisions the owner answered with the recommendation and no note',
  noted: 'Notes the owner sent to a lead',
  woken: 'Waits the owner woke by hand',
  cancelled: 'Issues the owner cancelled',
  reopened: 'Issues the owner reopened',
}

/**
 * The owner events that count as touches, of the given kinds. The orchestrator has its own actor, so it is excluded by
 * construction. A `noted` event counts only when it is a note the owner sent with `issue note`
 * (`noted:issue_<n>:owner:<call>`). The `via` guard keeps an old orchestrator client that still sends the owner's token
 * (and `--via orchestrator`) out of the count; it can go once the orchestrator's token is in use everywhere.
 * The first note of a filing, an Errand done and a verdict note are the owner's request or answer, not a touch.
 * `avoidableTouches` and the touch evidence of `readFrictionEvidence` both use this predicate; the count then collapses a burst
 * of one kind within `TOUCH_BURST_MS` into one action, while the evidence lists every Issue touched.
 */
export const ownerTouch = (sql: SQL, kinds: readonly string[]) => sql`
  actor = 'owner' AND result = 'applied' AND kind IN ${sql([...kinds])}
  AND (kind <> 'noted' OR (key ~ '^noted:issue_[0-9]+:owner:' AND payload->>'via' IS DISTINCT FROM 'orchestrator'))`

/**
 * The orchestrator's steering events, of the given kinds: its own actor, and the legacy rows from before it had a token
 * (the owner's actor with `via: orchestrator`, as `issue note` sent them), so history reads continuously. Reported beside
 * the owner's touches, never in them. A `noted` event counts only when sent by `issue note`
 * (`noted:issue_<n>:orchestrator:<call>`), not the first note of a filing.
 */
export const orchestratorSteer = (sql: SQL, kinds: readonly string[]) => sql`
  result = 'applied' AND kind IN ${sql([...kinds])} AND (
    (actor = 'orchestrator' AND (kind <> 'noted' OR key ~ '^noted:issue_[0-9]+:orchestrator:'))
    OR (actor = 'owner' AND payload->>'via' = 'orchestrator'
        AND (kind <> 'noted' OR key ~ '^noted:issue_[0-9]+:owner:'))
  )`

/**
 * The acts of the team members (`team:<name>`, one actor each), of the given kinds. A member is neither the owner nor the
 * orchestrator: `ownerTouch` and `orchestratorSteer` match their own actors by name, so a member's act is in neither, and
 * `owner_acts` does not grow by a member's work. Reported on its own (the friction group `team_act`). A `noted` event counts
 * only when sent by `issue note` (`noted:issue_<n>:<actor>:<call>`), not the first note of a filing.
 */
export const teamAct = (sql: SQL, kinds: readonly string[]) => sql`
  result = 'applied' AND kind IN ${sql([...kinds])} AND actor LIKE 'team:%'
  AND (kind <> 'noted' OR key ~ '^noted:issue_[0-9]+:team%3A')`

const Count = z.object({ n: z.coerce.number().int() })
const Duration = z.object({ ms: z.coerce.number() })

export interface Window {
  from: Date
  to: Date
}

const one = async (rows: Promise<unknown[]>): Promise<number> => Count.parse((await rows)[0]).n

/**
 * The owner's own verdicts on a Concept, Spec or Report: one the factory gave for him (a wait that ran out, `verdict_given`
 * by actor `factory`), one his delegate gave (`by` orchestrator, until he replaces it) and a withdrawal (`no_longer_applies`) are not his. Shared by the verdict KPI and the retro's taste.
 */
export const ownerVerdict = (sql: SQL, w: Window) => sql`
  v.verdict IN ('looks_good', 'with_notes', 'changes') AND v.at >= ${w.from} AND v.at < ${w.to} AND v.by <> 'orchestrator'
  AND NOT EXISTS (
    SELECT 1 FROM factory.issue_events e
    WHERE e.key = 'verdict_given:' || v.artifact_id || ':' || v.revision AND e.actor = 'factory')`

/**
 * The owner's own verdicts on an ask: a Concept or a Spec (a Report is for information and asks nothing). `v` is the verdict
 * row, `a` its artifact.
 */
export const askVerdict = (sql: SQL, w: Window) => sql`${ownerVerdict(sql, w)} AND a.kind IN ('concept', 'spec')`

/**
 * A verdict that changed nothing: Looks good with no note (a stored `with_notes` reads as Looks good) and no comment of his on
 * that revision. The lead applies a note and every comment, so either one is a word he had to say.
 */
export const verdictChangedNothing = (sql: SQL) => sql`
  v.verdict IN ('looks_good', 'with_notes') AND COALESCE(btrim(v.note), '') = ''
  AND NOT EXISTS (
    SELECT 1 FROM factory.annotations n
    WHERE n.artifact_id = v.artifact_id AND n.revision = v.revision AND n.author = 'owner')`

/** The Decisions the owner himself answered in the window (`d`); the Judge's, a default's and his delegate's answers are not his. */
export const ownerDecision = (sql: SQL, w: Window) =>
  sql`d.settled_by = 'owner' AND d.answered_at >= ${w.from} AND d.answered_at < ${w.to}`

/** A Decision answered with the lead's recommendation and nothing else: an answer is an option or his own words, and his words differ. */
export const decisionChangedNothing = (sql: SQL) => sql`lower(btrim(d.answer)) = lower(btrim(d.recommendation))`

/**
 * The lead's recommendation taken with no note beside it. An answer's note is the `noted` event the answer applies under
 * `noted:answer:<decision>`; a note sent later on its own is a touch of its own.
 */
export const tookRecommendation = (sql: SQL) => sql`${decisionChangedNothing(sql)} AND NOT EXISTS (
  SELECT 1 FROM factory.issue_events n
  WHERE n.issue_id = d.issue_id AND n.key = 'noted:answer:' || d.id AND n.result = 'applied')`

/**
 * Every Errand that took the owner in the window: one that reached him, or one he closed whatever `reached_owner_at` says (a
 * request closed on its dialog within the minute never reached the screen). Each counts once, at the time it reached him,
 * else the time he closed it.
 */
async function errandsTaken(sql: SQL, w: Window) {
  const rows: unknown[] = await sql`
    SELECT need, command, source, issue_id FROM (
      SELECT need, command, source, issue_id,
        COALESCE(reached_owner_at, CASE WHEN closed_by = 'owner' THEN done_at END) AS taken_at
      FROM factory.errands) e
    WHERE taken_at >= ${w.from} AND taken_at < ${w.to}`
  const errands = rows.map((raw) =>
    z
      .object({
        need: z.string().nullable(),
        command: z.string().nullable(),
        source: z.string().nullable(),
        issue_id: z.string().nullable(),
      })
      .parse(raw),
  )
  const classes: Record<string, number> = {}
  const sources: Record<string, number> = {}
  for (const errand of errands) {
    const cls = errandClass(errand)
    const source = errandSource({ issueId: errand.issue_id, source: errand.source })
    classes[cls] = (classes[cls] ?? 0) + 1
    sources[source] = (sources[source] ?? 0) + 1
  }
  const noSecretNoHands = errands.filter((errand) => errand.need === 'place' || errand.need === 'approval').length
  const days = (w.to.getTime() - w.from.getTime()) / 86_400_000
  return { n: errands.length, noSecretNoHands, days, perDay: per(errands.length, days), classes, sources }
}

/** The kinds of act of the owner's that `owner_acts` counts, with their words. */
const ACT_LABELS: Readonly<Record<string, string>> = {
  decision: 'Decisions he answered',
  verdict: 'Verdicts he gave on a Concept, Spec or Report',
  errand: 'Errands of an Issue he closed',
  noted: 'Notes he sent to a lead',
  woken: 'Waits he woke by hand',
  cancelled: 'Issues he cancelled',
  reopened: 'Issues he reopened',
}

/**
 * The owner's acts in the window by kind (his answered Decisions, his verdicts, the Errands of an Issue he closed, and the
 * notes, wakes, cancels and reopens, a burst of one kind counting once) over the Issues that closed done or healed in it,
 * and how many of those Issues had at least one such act on them, at any time up to the window's end. The orchestrator's
 * acts are not his. An Errand no Issue raised is only in `errands_reached`.
 */
async function ownerActs(sql: SQL, w: Window) {
  const counts: Record<string, number> = {
    decision: await one(sql`SELECT count(*) AS n FROM factory.decisions d WHERE ${ownerDecision(sql, w)}`),
    verdict: await one(sql`SELECT count(*) AS n FROM factory.verdicts v WHERE ${ownerVerdict(sql, w)}`),
    errand: await one(sql`
      SELECT count(*) AS n FROM factory.errands
      WHERE closed_by = 'owner' AND issue_id IS NOT NULL AND done_at >= ${w.from} AND done_at < ${w.to}`),
    ...(await touchEvents(sql, w)),
  }
  const ever = { from: new Date(0), to: w.to }
  const [row] = await sql`
    WITH shipped AS (
      SELECT issue_id FROM (
        SELECT DISTINCT ON (issue_id) issue_id, outcome FROM factory.issue_events
        WHERE result = 'applied' AND to_state = 'closed' AND at >= ${w.from} AND at < ${w.to}
        ORDER BY issue_id, at DESC) closed
      WHERE outcome IN ('done', 'healed')),
    acted AS (
      SELECT d.issue_id FROM factory.decisions d WHERE d.issue_id IN (SELECT issue_id FROM shipped) AND ${ownerDecision(sql, ever)}
      UNION SELECT a.issue_id FROM factory.verdicts v JOIN factory.artifacts a ON a.id = v.artifact_id
        WHERE a.issue_id IN (SELECT issue_id FROM shipped) AND ${ownerVerdict(sql, ever)}
      UNION SELECT issue_id FROM factory.errands WHERE closed_by = 'owner' AND done_at < ${w.to}
      UNION SELECT j.issue_id FROM factory.errand_joins j JOIN factory.errands r ON r.id = j.errand_id
        WHERE r.closed_by = 'owner' AND r.done_at < ${w.to}
      UNION SELECT issue_id FROM factory.issue_events
        WHERE issue_id IN (SELECT issue_id FROM shipped) AND ${ownerTouch(sql, TOUCH_EVENTS)} AND at < ${w.to})
    SELECT count(*) AS n, count(*) FILTER (WHERE issue_id IN (SELECT issue_id FROM acted WHERE issue_id IS NOT NULL)) AS acted
    FROM shipped`
  const shipped = z.object({ n: z.coerce.number().int(), acted: z.coerce.number().int() }).parse(row)
  const acts = Object.values(counts).reduce((a, b) => a + b, 0)
  return {
    counts,
    acts,
    shipped: shipped.n,
    per100: shipped.n === 0 ? null : (acts / shipped.n) * 100,
    neededHim: shareOf(shipped.acted, shipped.n),
  }
}

/** The owner's two load figures over the last `DEFAULT_DAYS` days, cut at the counting epoch: what `read needs` and his list show. */
export async function readOwnerLoad(sql: SQL, now: Date, epoch: Date | null): Promise<OwnerLoad> {
  const asked = windowOf(now, DEFAULT_DAYS)
  const from = countedFrom(asked.from, epoch)
  const w = from < asked.to ? { from, to: asked.to } : asked
  const acts = await ownerActs(sql, w)
  const errands = await errandsTaken(sql, w)
  return {
    days: DEFAULT_DAYS,
    ownerActs: { per100: acts.per100, acts: acts.acts, shipped: acts.shipped, neededHim: acts.neededHim },
    errandsReached: { perDay: errands.perDay ?? 0, errands: errands.n },
  }
}

/**
 * Errands and requests a rule refused at the raise in the window (`errand_refusals`: nothing else of them is stored), and
 * those raised (the rows of `errands`): the share the rules turn away before the owner or an Issue waits on it.
 */
async function errandRaises(sql: SQL, w: Window) {
  const [row] = await sql`
    SELECT
      (SELECT count(*) FROM factory.errand_refusals WHERE at >= ${w.from} AND at < ${w.to}) AS refused,
      (SELECT count(*) FROM factory.errands WHERE raised_at >= ${w.from} AND raised_at < ${w.to}) AS raised`
  return z.object({ refused: z.coerce.number().int(), raised: z.coerce.number().int() }).parse(row)
}

/** Issues filed in the window: what every per-Issue figure divides by. */
export const issuesFiled = (sql: SQL, w: Window): Promise<number> =>
  one(
    sql`SELECT count(*) AS n FROM factory.issue_events WHERE kind = 'filed' AND result = 'applied' AND at >= ${w.from} AND at < ${w.to}`,
  )

/**
 * Issues filed in the window that no loop of the factory filed: what a person, an agent or an alert asked for. A loop files
 * through intake with a finding, so its Issue's intake subject is a finding key (`finding:`, the `FINDING_PREFIX` of intake's rules, which a test holds equal): the
 * friction patterns and the weekly retro, hygiene, selfwatch and throughput alike; `loop_findings` holds the rows the ledger
 * imported from before.
 */
const issuesFiledOutsideLoops = (sql: SQL, w: Window): Promise<number> =>
  one(sql`
    SELECT count(*) AS n FROM factory.issue_events e
    WHERE e.kind = 'filed' AND e.result = 'applied' AND e.at >= ${w.from} AND e.at < ${w.to}
      AND NOT EXISTS (SELECT 1 FROM factory.loop_findings lf WHERE lf.issue_id = e.issue_id)
      AND NOT EXISTS (SELECT 1 FROM factory.intake_subjects s WHERE s.issue_id = e.issue_id AND s.subject LIKE 'finding:%')`)

/** Owner touches of one kind this close together are one action: a person sending the same steer to a dozen Issues, or an owner script cancelling a re-planned batch. */
const TOUCH_BURST_MS = 60_000

/**
 * The owner's notes, wakes, cancels and reopens of the window by kind. Touches of one kind within `TOUCH_BURST_MS` of the one
 * before count once (one action fanned across Issues).
 */
async function touchEvents(sql: SQL, w: Window): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const kind of TOUCH_EVENTS) counts[kind] = 0
  const events: unknown[] = await sql`
    WITH t AS (
      SELECT kind, at, lag(at) OVER (PARTITION BY kind ORDER BY at) AS prev FROM factory.issue_events
      WHERE ${ownerTouch(sql, TOUCH_EVENTS)} AND at >= ${w.from} AND at < ${w.to})
    SELECT kind, count(*) FILTER (WHERE prev IS NULL OR at - prev > ${TOUCH_BURST_MS / 1000}::int * interval '1 second') AS n
    FROM t GROUP BY kind`
  for (const raw of events) {
    const row = z.object({ kind: z.string() }).and(Count).parse(raw)
    counts[row.kind] = row.n
  }
  return counts
}

/**
 * Avoidable touches by kind: an owner action on an Issue the factory should have settled. A Decision the owner answered with
 * the recommendation and no note, an owner note sent to a lead, an owner wake, a cancel, a reopen. Not the first note of a
 * filing, not the orchestrator steering a lead, not a verdict on a Concept or Spec and not an Errand done: the owner
 * wanted those. The friction loop counts these by kind.
 */
export async function avoidableTouches(sql: SQL, w: Window): Promise<Record<string, number>> {
  return {
    decision_answered: await one(sql`
      SELECT count(*) AS n FROM factory.decisions d WHERE ${ownerDecision(sql, w)} AND ${tookRecommendation(sql)}`),
    ...(await touchEvents(sql, w)),
  }
}

/**
 * The orchestrator's steering by kind (the touch kinds plus `decision_answered` for a Decision it answered with the
 * recommendation and no note). Not part of `avoidableTouches`: the owner-touch figures read the owner alone.
 */
export async function orchestratorSteering(sql: SQL, w: Window): Promise<Record<string, number>> {
  const counts: Record<string, number> = {
    decision_answered: await one(sql`
      SELECT count(*) AS n FROM factory.decisions d
      WHERE d.settled_by = 'orchestrator' AND d.answered_at >= ${w.from} AND d.answered_at < ${w.to}
        AND ${tookRecommendation(sql)}`),
  }
  for (const kind of TOUCH_EVENTS) counts[kind] = 0
  const events: unknown[] = await sql`
    SELECT kind, count(*) AS n FROM factory.issue_events
    WHERE ${orchestratorSteer(sql, TOUCH_EVENTS)} AND at >= ${w.from} AND at < ${w.to}
    GROUP BY kind`
  for (const raw of events) {
    const row = z.object({ kind: z.string() }).and(Count).parse(raw)
    counts[row.kind] = row.n
  }
  return counts
}

/** The kinds of act a team member writes (`SENDERS` in the work domain): what `teamActs` and its evidence count. */
export const TEAM_ACT_KINDS = ['filed', 'noted', 'amended', 'seated', 'cancelled', 'errand_turned_back'] as const

/** The members' acts by kind, all members together, in the window. Not part of `avoidableTouches` or `orchestratorSteering`. */
export async function teamActs(sql: SQL, w: Window): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const kind of TEAM_ACT_KINDS) counts[kind] = 0
  const events: unknown[] = await sql`
    SELECT kind, count(*) AS n FROM factory.issue_events
    WHERE ${teamAct(sql, TEAM_ACT_KINDS)} AND at >= ${w.from} AND at < ${w.to}
    GROUP BY kind`
  for (const raw of events) {
    const row = z.object({ kind: z.string() }).and(Count).parse(raw)
    counts[row.kind] = row.n
  }
  return counts
}

const durations = async (rows: Promise<unknown[]>): Promise<number[]> =>
  (await rows).map((raw) => Duration.parse(raw).ms)

/** Filed to closed, for each Issue that closed done or healed in the window: a dropped or cancelled Issue is no cycle. */
const cycleTimes = (sql: SQL, w: Window) =>
  durations(sql`
    SELECT extract(epoch FROM (c.at - f.at)) * 1000 AS ms
    FROM factory.issue_events c
    JOIN factory.issue_events f ON f.issue_id = c.issue_id AND f.kind = 'filed' AND f.version = 1
    WHERE c.result = 'applied' AND c.to_state = 'closed' AND c.outcome IN ${sql([...SHIPPED_OUTCOMES])}
      AND c.at >= ${w.from} AND c.at < ${w.to}`)

/** `session_window_share` aggregates every quota interval whatever the filter, so a computed figure is reused this long. */
const POINTS_TTL_MS = 15 * 60_000

export interface PointsCache {
  get(key: string, now: Date): number | undefined
  set(key: string, points: number, now: Date): void
}

/** An in-memory cache of window points by session set; entries expire `POINTS_TTL_MS` after they were computed. */
export function pointsCache(): PointsCache {
  const entries = new Map<string, { points: number; at: number }>()
  return {
    get: (key, now) => {
      const hit = entries.get(key)
      if (hit && now.getTime() - hit.at < POINTS_TTL_MS && now.getTime() >= hit.at) return hit.points
      entries.delete(key)
      return undefined
    },
    set: (key, points, now) => void entries.set(key, { points, at: now.getTime() }),
  }
}

const sharedPoints = pointsCache()

const Ids = z.array(z.object({ id: z.union([z.string(), z.number(), z.bigint()]) }))
const Texts = z.array(z.object({ v: z.string() }))

/**
 * The usage sessions of the Issues filed in the window. A session is an Issue's when usage tagged it with the Issue's
 * number, or when it is (or is a subagent of) a Claude session a lead of the Issue reported in its hook events
 * (`claudeSessionId`). Both sides are looked up from lists, never joined row by row: an OR join with a correlated subselect
 * could use no index and ran past 100 s on the shared database.
 */
async function sessionsOf(tx: SQL, w: Window): Promise<Array<string | number | bigint>> {
  const filed = Texts.parse(
    await tx`
      SELECT DISTINCT issue_id AS v FROM factory.issue_events
      WHERE kind = 'filed' AND result = 'applied' AND at >= ${w.from} AND at < ${w.to}`,
  ).map((r) => r.v)
  return sessionsOfIssues(tx, filed)
}

/** The spawn ids of these Issues' leads: an OpenCode lead's gateway rows bind to them, not to a Claude session its hooks reported. */
async function spawnedOf(tx: SQL, filed: readonly string[]): Promise<string[]> {
  if (filed.length === 0) return []
  return Texts.parse(
    await tx`
      SELECT DISTINCT 'lead-' || substr(issue_id, 7) || '-' || (payload->>'attempt') AS v FROM factory.issue_events
      WHERE kind = 'lead_started' AND result = 'applied' AND payload->>'attempt' IS NOT NULL
        AND issue_id = ANY(${tx.array([...filed], 'TEXT')})`,
  ).flatMap((r) => spawnSessionIds(r.v))
}

/** The usage sessions of these Issues, by the same two lookups as `sessionsOf`. */
async function sessionsOfIssues(
  tx: SQL,
  filed: readonly string[],
  spawned?: readonly string[],
): Promise<Array<string | number | bigint>> {
  if (filed.length === 0) return []
  const numbers = filed.map((id) => id.slice('issue_'.length))
  const claude = Texts.parse(
    await tx`
      SELECT DISTINCT payload->>'claudeSessionId' AS v FROM factory.lead_hook_events
      WHERE issue_id = ANY(${tx.array([...filed], 'TEXT')}) AND payload->>'claudeSessionId' IS NOT NULL`,
  ).map((r) => r.v)
  const byNumber = Ids.parse(
    await tx`SELECT s.id FROM usage.sessions s WHERE s.issue_id = ANY(${tx.array(numbers, 'TEXT')})`,
  )
  claude.push(...(spawned ?? (await spawnedOf(tx, filed))))
  const byClaude =
    claude.length === 0
      ? []
      : Ids.parse(
          await tx`
            SELECT s.id FROM usage.sessions s
            WHERE split_part(s.source_session_id, ':', 1) = ANY(${tx.array(claude, 'TEXT')})`,
        )
  const unique = new Map<string, string | number | bigint>()
  for (const row of [...byNumber, ...byClaude]) unique.set(String(row.id), row.id)
  return [...unique.values()]
}

/**
 * Cost and window points of the Issues filed in the window, joined from the `usage` schema, which another component owns
 * in this database. The five-hour window's points come from `usage.session_window_share`. Each figure is its own bounded
 * transaction: a statement past the timeout, a missing schema, table or column, or a role that may not read the schema
 * leaves that figure null (unmeasured) and holds no connection. The points are reused for a few minutes, because the view
 * costs seconds for any filter.
 */
interface Usage {
  cost: number | null
  points: number | null
  /** why a figure is null; null when both were read */
  reason: string | null
}

async function usageOf(
  sql: SQL,
  w: Window,
  options: { now: Date; timeoutMs: number; cache: PointsCache },
): Promise<Usage> {
  let sessions: Array<string | number | bigint>
  let cost: number
  let shares: boolean
  try {
    const found = await boundedRead(sql, options.timeoutMs, async (tx) => {
      // inside the try: `to_regclass` raises "permission denied for schema usage" when the factory's role has no USAGE on it
      const [row] = await tx`
        SELECT to_regclass('usage.sessions') IS NOT NULL AND to_regclass('usage.records_unique') IS NOT NULL AS records,
          to_regclass('usage.session_window_share') IS NOT NULL AS shares`
      const present = z.object({ records: z.boolean(), shares: z.boolean() }).parse(row)
      if (!present.records) return null
      const ids = await sessionsOf(tx, w)
      if (ids.length === 0) return { ids, cost: 0, shares: present.shares }
      const [sum] = await tx`
        SELECT coalesce(sum(r.cost_usd), 0)::float8 AS cost FROM usage.records_unique r
        WHERE r.session_id = ANY(${tx.array(ids, 'BIGINT')})`
      return { ids, cost: z.object({ cost: z.coerce.number() }).parse(sum).cost, shares: present.shares }
    })
    if (!found) return { cost: null, points: null, reason: 'The usage schema is not in this database' }
    ;({ ids: sessions, cost, shares } = found)
  } catch {
    return {
      cost: null,
      points: null,
      reason: 'The usage schema could not be read: no access, or the read timed out',
    }
  }
  if (!shares) {
    return { cost, points: null, reason: 'The usage view session_window_share is not in this database' }
  }
  if (sessions.length === 0) {
    return { cost: null, points: null, reason: 'No usage session is linked to an Issue filed in the window' }
  }

  const key = String(Bun.hash(sessions.map(String).sort().join(',')))
  const cached = options.cache.get(key, options.now)
  if (cached !== undefined) return { cost, points: cached, reason: null }
  try {
    const points = await boundedRead(sql, options.timeoutMs, async (tx) => {
      const [sum] = await tx`
        SELECT coalesce(sum(m.five_hour_pct), 0)::float8 AS points FROM usage.session_window_share m
        WHERE m.session_id = ANY(${tx.array(sessions, 'BIGINT')})`
      return z.object({ points: z.coerce.number() }).parse(sum).points
    })
    options.cache.set(key, points, options.now)
    return { cost, points, reason: null }
  } catch {
    return { cost, points: null, reason: 'The window points read timed out' }
  }
}

/**
 * Dollars the usage schema priced for these Issues' sessions, in one bounded transaction; null when the schema is not
 * there, the role may not read it or the read ran past the timeout (unmeasured, never a zero).
 */
export async function costOfIssues(sql: SQL, issues: readonly string[], timeoutMs = USAGE_TIMEOUT_MS) {
  if (issues.length === 0) return 0
  try {
    return await boundedRead(sql, timeoutMs, async (tx) => {
      const [row] =
        await tx`SELECT to_regclass('usage.sessions') IS NOT NULL AND to_regclass('usage.records_unique') IS NOT NULL AS present`
      if (!z.object({ present: z.boolean() }).parse(row).present) return null
      const spawned = await spawnedOf(tx, issues)
      const ids = await sessionsOfIssues(tx, [...issues], spawned)
      const [sum] = await tx`
        SELECT coalesce(sum(r.cost_usd), 0)::float8 AS cost FROM ${recordsOfSessions(tx, ids, spawned)}`
      return z.object({ cost: z.coerce.number() }).parse(sum).cost
    })
  } catch {
    return null
  }
}

/**
 * The reviewer-agent dollars (the usage side's tool `reviewer`) of these Issues' sessions, split by the seat that ran
 * them: the haiku tier is the cheap seat, any other the rest. Null when the usage schema cannot be read.
 */
export async function reviewerCostOfIssues(
  sql: SQL,
  issues: readonly string[],
  timeoutMs = USAGE_TIMEOUT_MS,
): Promise<{ cheap: number; plain: number } | null> {
  if (issues.length === 0) return { cheap: 0, plain: 0 }
  try {
    const sessions = await boundedRead(sql, timeoutMs, async (tx) => {
      const [row] =
        await tx`SELECT to_regclass('usage.sessions') IS NOT NULL AND to_regclass('usage.records_unique') IS NOT NULL AS present`
      return z.object({ present: z.boolean() }).parse(row).present ? await sessionsOfIssues(tx, [...issues]) : null
    })
    if (sessions === null) return null
    const seats = await costBySeat(sql, { sessions, timeoutMs })
    const reviewer = seats.filter((seat) => seat.tool === 'reviewer')
    const sum = (rows: SeatCost[]) => rows.reduce((total, seat) => total + seat.cost, 0)
    return {
      cheap: sum(reviewer.filter((seat) => seat.model.includes('haiku'))),
      plain: sum(reviewer.filter((seat) => !seat.model.includes('haiku'))),
    }
  } catch {
    return null
  }
}

type Figure = Omit<Kpi, CatalogField | 'history' | 'parts' | 'beside' | 'reason'> & {
  parts?: KpiPart[]
  beside?: KpiPart[]
  reason?: string
}

const kpi = (k: Figure): Omit<Kpi, 'history'> => ({
  ...k,
  ...catalogFields(k.key),
  parts: k.parts ?? [],
  beside: k.beside ?? [],
  reason: k.reason ?? null,
})

/** A figure as a part, or nothing when it has no number: a part is never a null. */
const partOf = (key: string, label: string, value: number | null, unit: KpiPart['unit']): KpiPart[] =>
  value === null || !Number.isFinite(value) ? [] : [{ key, label, value, unit }]

/** The units a KPI under `MIN_SAMPLES` has no figure in (`measured` false, the reason says how many it had); a rate per Issue stands on its Issues and has no floor beyond one. */
const FLOORED_UNITS: ReadonlySet<Kpi['unit']> = new Set(['share', 'ms'])

/**
 * A KPI with no figure says so and why, never a zero: nothing counted at all (a ratio over an empty denominator), or
 * fewer samples than the floor. A KPI the source did not measure already carries its own reason.
 */
function withReason(k: Omit<Kpi, 'history'>): Omit<Kpi, 'history'> {
  if (!k.measured) return { ...k, value: null, reason: k.reason ?? 'The factory has no data for this figure yet' }
  // a count that is zero is a result; every other figure over nothing has no value
  if (k.value === null || (k.n === 0 && k.unit !== 'count'))
    return { ...k, value: null, measured: false, reason: 'Nothing was counted in the window' }
  if (FLOORED_UNITS.has(k.unit) && k.n < MIN_SAMPLES)
    return {
      ...k,
      value: null,
      measured: false,
      reason: `Only ${k.n} counted in the window; at least ${MIN_SAMPLES} are needed for a figure`,
    }
  return k
}

/**
 * Queued time that fell in the window, in ms, by the group of its reason. The groups are the owner's four (capacity, an
 * after edge, a draining queue, production red); everything else (a Spec at the owner, another Issue finalizing, no reason
 * recorded) is `other`; a filed date or a gate is no wait. Empty when nothing waited.
 */
async function queueWaitParts(sql: SQL, w: Window): Promise<Kpi['parts']> {
  const byKind = hoursByKind((await queuedHours(sql, w)).filter(isWait))
  const grouped = new Set(QUEUE_GROUPS.flatMap(([, , kinds]) => kinds))
  const other = [...byKind].filter(([kind]) => !grouped.has(kind)).reduce((sum, [, hours]) => sum + hours, 0)
  return [
    ...QUEUE_GROUPS.map(([key, label, kinds]) => ({
      key,
      label,
      value: kinds.reduce((sum, kind) => sum + (byKind.get(kind) ?? 0), 0) * 3_600_000,
      unit: 'ms' as const,
    })),
    { key: 'other', label: 'Other', value: other * 3_600_000, unit: 'ms' as const },
  ]
    .filter((part) => part.value > 0)
    .toSorted((a, b) => b.value - a.value)
}

/**
 * Quota used at reset, as the figure beside `queue_wait_p90`: the share of its weekly quota each account had used when its window
 * reset, weighted by capacity, from the reset ledger the accounts package keeps (0 to 1, its `count` the resets under it). A window
 * with no reset has no figure: a figure beside a KPI is never a null. A ledger this process cannot read, or does not read at all,
 * is the part `quota_ledger_unread` (its label says why), so a screen never reads it as a week with no reset.
 */
function quotaAtReset(read: QuotaAtResetReader | undefined, w: Window): KpiPart[] {
  const unread = (why: string): KpiPart[] => [
    { key: 'quota_ledger_unread', label: `The accounts’ reset ledger was not read: ${why}`, value: 1, unit: 'count' },
  ]
  if (!read) return unread('no reader in this process')
  try {
    const found = read({ from: w.from, to: w.to })
    if (found?.percent == null || found.resets <= 0) return []
    return [
      {
        key: 'quota_at_reset',
        label: 'Weekly quota used at reset, weighted by plan size',
        value: found.percent / 100,
        unit: 'share',
        count: found.resets,
      },
    ]
  } catch (error) {
    return unread(error instanceof Error ? error.message : String(error))
  }
}

/** What the reset ledger of the accounts says of a span: the capacity-weighted mean weekly percent at reset, and how many resets stand under it. */
export type QuotaAtResetReader = (span: { from: Date; to: Date }) => { percent: number | null; resets: number } | null

type KpiOptions = { now: Date; usageTimeoutMs?: number; pointsCache?: PointsCache; quotaAtReset?: QuotaAtResetReader }

/**
 * The KPIs of one window. `detail` reads their parts and the figures beside them, and the usage schema behind the cost
 * figures: only the current window shows those, so the history windows read the headlines alone.
 */
async function kpisOf(
  sql: SQL,
  w: Window,
  options: KpiOptions,
  { detail, usage }: { detail: boolean; usage: boolean },
): Promise<Array<Omit<Kpi, 'history'>>> {
  const acts = await ownerActs(sql, w)
  const taken = await errandsTaken(sql, w)
  const verified = await firstWatches(sql, w)
  const firstPassed = verified.filter(passedWithCiRead).length
  const followed = await fixFollowOf(sql, w, options.now, detail)
  const cycles = await cycleTimes(sql, w)
  const waits = (await admissionWaits(sql, w)).map((wait) => wait.ms)
  // every Issue filed, loops' included: the Errand and Spec rates and the cost figures divide by these
  const issues = await issuesFiled(sql, w)

  const side = detail ? await detailOf(sql, w, { ...options, usage }, { issues, acts, taken, cycles }) : null

  const figures = [
    kpi({
      key: 'owner_acts',
      value: acts.per100,
      unit: 'per_100_issues',
      n: acts.shipped,
      count: acts.acts,
      measured: true,
      definition:
        'The owner’s acts in the window per 100 Issues that closed done or healed in it: the Decisions he answered, the verdicts he gave on a Concept, Spec or Report, the Errands of an Issue he closed, and his notes, wakes, cancels and reopens (one burst of a kind within a minute counts once). The orchestrator’s acts, the first note of a filing, the factory’s defaults and an Errand no Issue raised are not counted here. The parts are the acts by kind, per 100, and `needed_him`: the share of those Issues with at least one such act on them (an Errand they joined counts too), at any time up to the window’s end.',
      parts: side?.actParts ?? [],
      beside: side?.actBeside ?? [],
    }),
    kpi({
      key: 'errands_reached',
      value: taken.perDay,
      unit: 'per_day',
      n: Math.max(1, Math.round(taken.days)),
      count: taken.n,
      measured: true,
      definition:
        'Errands that took the owner per day of the window: every one the screen let through to him, and every one he closed himself, whether or not it reached the screen first; each counts once, at the time it reached him, else when he closed it. The parts are those per day by class (a secret; a command that only moves or reads files; withheld: his yes, sudo or a ruleset write; any other command; hands) and by who raised it (a lead, ask-human, other), the class derived from the stored row. Beside it: the share that needed neither a secret nor hands, the share of raised Errands the screen turned away, and the share of Errands and requests a rule refused when they were raised.',
      parts: side?.errandParts ?? [],
      beside: side?.errandBeside ?? [],
    }),
    kpi({
      key: 'first_verification_passes',
      value: per(firstPassed, verified.length),
      unit: 'share',
      n: verified.length,
      count: firstPassed,
      measured: true,
      definition:
        "Of the first watches (the window after an Issue's first ship) that ended in the window as passed or regressed, the share that passed with CI read. CI is unread where the last run could not read it, or found no run for the commit ten minutes after the merge: such a watch passes, holds no Issue, and is counted apart as the part Passed, CI unread. A watch that ended because its Issue moved on is not counted. The parts with the key proof: say what each passed first watch proved in its last run, the CI-unread ones included, so they add up to the watches that passed. Each counts once, under the first that holds: the project's verify ran · the deployed version holds the landed commit · CI was read green · CI was not read · none of these (nothing else was checked, the verify did not finish, or the CI was red as on the commit before). The other parts are the shares of first watches that regressed, by what failed in the last run: the CI, the project's verify, a deployed version that lacks the landed commit, a missing version probe, the checkout, another check (the first of these in that order names a regression that failed several). A pass is as strong as its watch, so beside it: the first watch's median dwell; the share of passed first watches with a full proof (the verify ran or the deployed version held, and no CI check was unread, so CI was read where the project has CI); and the later watches (an Issue's second on) that regressed in the window, with how many of them followed a first watch that passed.",
      parts: side ? verificationParts(verified) : [],
      beside: side?.flow.passBeside ?? [],
    }),
    kpi({
      key: 'fix_follow_72h',
      value: followed.value,
      unit: 'share',
      n: followed.n,
      count: followed.count,
      measured: true,
      definition:
        "Of the shipped Issues whose 72 hours after landing ended in the window, the share whose code lines another Issue's fix or revert commit changed in those 72 hours: three lines or more that are 30 % of what the fix changed, found by git blame on the lines it removed or rewrote. A ship with no landed range, or one the fix-causes loop has not read, is counted apart (`factory read fix-follow`). A fix that only adds lines is linked to nothing. The parts are the repos with a follow, each its own share.",
      parts: followed.parts,
    }),
    kpi({
      key: 'cycle_p50',
      value: percentile(cycles, 0.5),
      unit: 'ms',
      n: cycles.length,
      count: null,
      measured: true,
      definition:
        'The median time from filed to closed of the Issues that closed done or healed in the window; from 2 December 2026 a dropped or cancelled Issue is no cycle, and every window of history reads under that definition. The parts are the time every Issue spent in each state and wait reason, for the intervals that ended in the window, dropped and cancelled ones included. Beside it: the 90th percentile of the same Issues; the oldest open Issue, with its age and the word that says why it is open; the Issues closed dropped or cancelled, and the share of closes dropped or cancelled after a lead started; the share of working and waiting spent working; list dollars per done Issue by the seat of its first lead (the Issues whose first lead started in the window), and the share of those lead dollars that went to Issues whose first lead ran on the strong tier (a move-up from a lighter seat counts under that first seat); CI runs and failed runs per Issue closed, per repo. Dollars are list prices on subscription tokens: good for ratios, not for sums.',
      parts: side?.flow.cycleParts ?? [],
      beside: [...(side?.flow.cycleBeside ?? []), ...(side?.cycleMore ?? [])],
    }),
    kpi({
      key: 'queue_wait_p90',
      value: percentile(waits, 0.9),
      unit: 'ms',
      n: waits.length,
      count: null,
      measured: true,
      definition:
        'The 90th percentile of the time from filed or reopened to admitted (a lead started), over the admissions in the window; settling and the chain are part of the wait, the time up to a date an Issue was filed to wait for is not. The parts are the queued time of the window by what held it: capacity (a seat, a cap, an account window, memory, load), an after edge, a draining queue, production red (a fix is queued and only fixes are admitted), and the rest. Beside it: the share of queued hours in which an account had room; those hours per repo (an Issue no after edge held, not started, queued while an account had room); and the weekly percent each account stood at when its weekly window reset, weighted by the account’s weekly capacity, over the resets in the window (the reset ledger of packages/accounts, read in the server’s process), with the points of the five-hour window and the dollars the sessions of the Issues filed in the window used, per Issue (from the usage schema; absent while it cannot be read).',
      parts: side?.queueParts ?? [],
      beside: [...(side?.flow.queueBeside ?? []), ...(side?.quotaBeside ?? [])],
    }),
  ]
  return figures.map(withReason)
}

/** The acts by kind per 100 shipped Issues, largest first, and the share of shipped Issues that needed him. */
function actPartsOf(acts: Awaited<ReturnType<typeof ownerActs>>): KpiPart[] {
  if (acts.shipped === 0) return []
  const kinds = Object.entries(acts.counts)
    .filter(([, count]) => count > 0)
    .toSorted((a, b) => b[1] - a[1])
    .map(([kind, count]): KpiPart => ({
      key: `act:${kind}`,
      label: ACT_LABELS[kind] ?? kind,
      value: (count / acts.shipped) * 100,
      unit: 'per_100_issues',
      count,
      n: acts.acts,
    }))
  return [
    ...kinds,
    ...partOf(
      'needed_him',
      `Shipped Issues that needed him (target at most ${THRESHOLDS.ownerNeededHimShare * 100}%)`,
      acts.neededHim,
      'share',
    ),
  ]
}

/** The Errands per day by class (each with its count, so the friction loop starts at the largest class) and by source. */
function errandPartsOf(taken: Awaited<ReturnType<typeof errandsTaken>>): KpiPart[] {
  const rows = (group: string, names: readonly (readonly [string, string])[], counts: Record<string, number>) =>
    names.flatMap(([key, label]) => {
      const count = counts[key] ?? 0
      return count === 0 || taken.days <= 0 ? [] : [{ key: `${group}:${key}`, label, value: count / taken.days, count }]
    })
  const part = (p: { key: string; label: string; value: number; count: number }, counted: boolean): KpiPart => ({
    key: p.key,
    label: p.label,
    value: p.value,
    unit: 'per_day',
    ...(counted ? { count: p.count, n: taken.n } : {}),
  })
  return [
    ...rows('class', ERRAND_CLASSES, taken.classes)
      .toSorted((a, b) => b.value - a.value)
      .map((p) => part(p, true)),
    ...rows('source', ERRAND_SOURCES, taken.sources)
      .toSorted((a, b) => b.value - a.value)
      .map((p) => part(p, false)),
  ]
}

/**
 * Fix-follow of the Issues whose 72 hours after landing ended in the window: the share another Issue's fix followed in
 * them, and with `detail` the same per repo that had a follow.
 */
async function fixFollowOf(sql: SQL, w: Window, now: Date, detail: boolean) {
  const to = new Date(Math.min(w.to.getTime(), now.getTime()) - FOLLOW_MS)
  const ships = await readFollowShips(sql, { from: new Date(w.from.getTime() - FOLLOW_MS), to })
  const all = followFigures(ships, now)
  const parts: KpiPart[] = (detail ? followGroups(ships, now, (ship) => ship.repo) : []).flatMap((repo) =>
    repo.followed72h === 0 || repo.share72h === null
      ? []
      : [
          {
            key: `repo:${repo.key}`,
            label: repo.key,
            value: repo.share72h,
            unit: 'share' as const,
            count: repo.followed72h,
            n: repo.due72h,
          },
        ],
  )
  return { value: all.share72h, n: all.due72h, count: all.followed72h, parts }
}

/** The parts and the beside-figures of the current window. */
async function detailOf(
  sql: SQL,
  w: Window,
  options: KpiOptions & { usage: boolean },
  head: {
    issues: number
    acts: Awaited<ReturnType<typeof ownerActs>>
    taken: Awaited<ReturnType<typeof errandsTaken>>
    cycles: readonly number[]
  },
) {
  const { issues, taken } = head
  const asked = await one(sql`
    SELECT count(*) AS n FROM factory.decisions
    WHERE asked_at >= ${w.from} AND asked_at < ${w.to}
      AND (settled_by IN ('owner', 'orchestrator') OR (answered_at IS NULL AND withdrawn_at IS NULL))`)
  const byOwner = await one(sql`SELECT count(*) AS n FROM factory.decisions d WHERE ${ownerDecision(sql, w)}`)
  const recommended = await one(
    sql`SELECT count(*) AS n FROM factory.decisions d WHERE ${ownerDecision(sql, w)} AND ${decisionChangedNothing(sql)}`,
  )
  const verdicts = await one(sql`SELECT count(*) AS n FROM factory.verdicts v WHERE ${ownerVerdict(sql, w)}`)
  const verdictsChanged = await one(
    sql`SELECT count(*) AS n FROM factory.verdicts v WHERE ${ownerVerdict(sql, w)} AND (v.verdict IN ('with_notes', 'changes') OR (v.verdict = 'looks_good' AND v.note IS NOT NULL))`,
  )
  const specs = await one(sql`
    SELECT count(*) AS n FROM factory.artifacts WHERE kind = 'spec' AND created_at >= ${w.from} AND created_at < ${w.to}`)
  const raises = await errandRaises(sql, w)
  const usage = options.usage
    ? await usageOf(sql, w, {
        now: options.now,
        timeoutMs: options.usageTimeoutMs ?? USAGE_TIMEOUT_MS,
        cache: options.pointsCache ?? sharedPoints,
      })
    : { cost: null, points: null }
  const flow = await flowFigures(sql, w)

  return {
    flow,
    cycleMore: await cycleBesideFigures(sql, w, {
      now: options.now,
      cycles: head.cycles,
      usage: options.usage,
      ...(options.usageTimeoutMs === undefined ? {} : { usageTimeoutMs: options.usageTimeoutMs }),
    }),
    queueParts: await queueWaitParts(sql, w),
    actParts: actPartsOf(head.acts),
    // the keys of the figures beside a KPI are the keys they had as KPIs of their own: a retro finding naming one still reads it
    actBeside: [
      ...partOf(
        'loop_filed',
        'Issues the factory’s own loops filed',
        issues - (await issuesFiledOutsideLoops(sql, w)),
        'count',
      ),
      ...partOf('asks', 'Decisions the factory did not settle, per Issue filed', per(asked, issues), 'per_issue'),
      ...partOf(
        'owner_decisions_per_100',
        'Decisions the owner answered, per 100 Issues filed',
        issues === 0 ? null : (byOwner / issues) * 100,
        'per_100_issues',
      ),
      ...partOf(
        'recommendation_taken',
        'Owner answers that took the recommendation',
        shareOf(recommended, byOwner),
        'share',
      ),
      ...partOf(
        'specs_per_100',
        'Specs per 100 Issues filed',
        issues === 0 ? null : (specs / issues) * 100,
        'per_100_issues',
      ),
      ...partOf(
        'verdict_changes_share',
        'Owner verdicts with notes or changes',
        shareOf(verdictsChanged, verdicts),
        'share',
      ),
    ],
    errandParts: errandPartsOf(taken),
    errandBeside: [
      ...partOf(
        'errands_no_secret_no_hands',
        'Took him needing neither a secret nor hands',
        shareOf(taken.noSecretNoHands, taken.n),
        'share',
      ),
      ...partOf(
        'errands_refused_by_rule_share',
        'Refused by a rule when raised, of those asked for',
        shareOf(raises.refused, raises.refused + raises.raised),
        'share',
      ),
      ...flow.errandsBeside,
    ],
    quotaBeside: [
      ...quotaAtReset(options.quotaAtReset, w),
      ...partOf(
        'window_points',
        'Five-hour window points per Issue filed',
        usage.points === null ? null : per(usage.points, issues),
        'points',
      ),
      ...partOf('cost', 'Dollars per Issue filed', usage.cost === null ? null : per(usage.cost, issues), 'usd'),
    ],
  }
}

/**
 * Windows read at once. A window holds one pool connection at a time (a usage read takes its own transaction, after the
 * plain reads), and the shared pool has 8, so 3 leaves the rest for other requests.
 */
const WINDOW_CONCURRENCY = 3

/** `fn` over `items` with at most `limit` running at once; results in item order. */
async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i] as T, i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/**
 * The windows behind a KPI read: `HISTORY_WINDOWS` of `days` days, oldest first, the last ending now. None ends before the
 * counting epoch, and the one it falls into starts at it: a figure from before the factory counted is not history.
 */
export function kpiWindows(now: Date, days: number, epoch: Date | null): Window[] {
  const step = days * 24 * 3_600_000
  const all = Array.from({ length: HISTORY_WINDOWS }, (_, i) =>
    windowOf(new Date(now.getTime() - (HISTORY_WINDOWS - 1 - i) * step), days),
  )
  if (epoch === null) return all
  const kept = all
    .filter((w) => w.to.getTime() > epoch.getTime())
    .map((w) => (w.from.getTime() < epoch.getTime() ? { from: epoch, to: w.to } : w))
  // an epoch in the future (a clock that is off) cuts nothing it cannot: the current window stays
  return kept.length > 0 ? kept : all.slice(-1)
}

/**
 * The KPIs over the last `days` days from the event log and the checkpoint tables, with each one's history over the windows
 * of `days` days before it since the counting epoch (`kpiWindows`). Only the current window reads the parts and the figures
 * beside a KPI.
 */
export async function readKpis(
  sql: SQL,
  options: {
    now: Date
    days: number
    /** the counting epoch: no window reaches back before it; absent or null, six windows */
    epoch?: Date | null
    usageTimeoutMs?: number
    pointsCache?: PointsCache
    /** the accounts' reset ledger (`packages/accounts`); absent or null, the figure `quota_at_reset` beside `queue_wait_p90` is left out */
    quotaAtReset?: QuotaAtResetReader
  },
): Promise<KpiModel> {
  const epoch = options.epoch ?? null
  const windows = kpiWindows(options.now, options.days, epoch)
  const lists = await mapBounded(windows, WINDOW_CONCURRENCY, (w, i) =>
    kpisOf(sql, w, options, { detail: i === windows.length - 1, usage: i === windows.length - 1 }),
  )
  const current = lists.at(-1) ?? []
  const kpis: Kpi[] = current.map((k) => ({
    ...k,
    history: lists.map((list) => {
      const point = list.find((x) => x.key === k.key)
      return { value: point?.value ?? null, n: point?.n ?? 0 }
    }),
  }))
  const last = windows.at(-1) ?? windowOf(options.now, options.days)
  const first = windows[0] ?? last
  return {
    at: options.now.toISOString(),
    days: options.days,
    window: { from: last.from.toISOString(), to: last.to.toISOString() },
    windows: windows.map((w) => ({ from: w.from.toISOString(), to: w.to.toISOString() })),
    since: epoch !== null && first.from.getTime() === epoch.getTime() ? epoch.toISOString() : null,
    kpis,
  }
}

/**
 * The KPIs of one window with their parts and no history, the usage schema not read: what the friction pass judges
 * against the targets.
 */
export const kpisOfWindow = (sql: SQL, w: Window, options: KpiOptions): Promise<Array<Omit<Kpi, 'history'>>> =>
  kpisOf(sql, w, options, { detail: true, usage: false })
