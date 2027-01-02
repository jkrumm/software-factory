import type { SQL } from 'bun'
import * as z from 'zod'
import { ISSUE_SIZES, OPEN_ISSUE_STATES } from '@software-factory/contract'
import type { GateKind } from '../domains/planning/gates.ts'
import type { DependencyWait, IssueReads, OpenIssueRow, TimerWait } from '../domains/planning/ports.ts'
import { type IssueId, issueId } from '../kernel/ids.ts'
import { readFiledTexts } from './filed-text.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'

/**
 * Whether Issue `i` has recovered: its first subject is the alert that filed it (a request's or the owner's own never is),
 * every alerted subject is up again, and the last recovery is newer than the last reopening. The first two halves restate
 * filedByAlert (app/intake-kit.ts) and the stillDown rule of upIn (app/intake-alerts.ts): change them together. The line
 * (domains/planning/queue.ts) and the flow read take it from here.
 */
export const RECOVERED_SQL = `(EXISTS (
    SELECT 1 FROM (
      SELECT f.source, f.subject FROM factory.intake_subjects f WHERE f.issue_id = i.id ORDER BY f.id LIMIT 1) first
    JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.payload->'filer'->>'source' = first.source
    JOIN factory.intake_signals d ON d.issue_id = i.id AND d.alert->>'status' = 'down' AND d.alert->>'subject' = first.subject
  ) AND COALESCE((
    SELECT bool_and(s.up_at IS NOT NULL) AND max(s.up_at) > COALESCE((
      SELECT max(r.at) FROM factory.issue_events r WHERE r.issue_id = i.id AND r.kind = 'reopened' AND r.result = 'applied'), '-infinity')
    FROM factory.intake_subjects s
    WHERE s.issue_id = i.id AND EXISTS (
      SELECT 1 FROM factory.intake_signals a
      WHERE a.issue_id = i.id AND a.alert->>'status' = 'down' AND a.alert->>'subject' = s.subject)
  ), false))`

const idOf = (text: string): IssueId => issueId(Number(text.slice('issue_'.length)))

const OpenRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.enum(OPEN_ISSUE_STATES),
  wait_reason: z.string().nullable(),
  kind: z.string(),
  finalizing: z.boolean(),
  landing: z.boolean(),
  light_landing: z.boolean(),
  recovered: z.boolean(),
  not_before: z.string().nullable(),
  lane: z.string().nullable(),
  loop: z.string().nullable(),
  ordered: z.boolean(),
  since: z.coerce.date().nullable(),
  size: z.enum(ISSUE_SIZES).nullable(),
})

const WaitRow = z.object({
  id: z.string(),
  wait: z.object({ since: z.number().int(), after: z.array(z.string()), gates: z.array(z.string()).optional() }),
})

const TimerRow = z.object({
  id: z.string(),
  wait: z.object({ since: z.number().int(), until: z.string() }),
})

const StateRow = z.object({ id: z.string(), state: z.string() })
const LandedRow = z.object({ id: z.string(), at: z.date(), tests: z.boolean(), watched: z.boolean() })
const WindowRow = z.object({ issue_id: z.string(), acquired_at: z.date(), released_at: z.date() })
const LandedCommitRow = z.object({ sha: z.string(), issue_id: z.string() })

/** how far the forge's clock and this machine's may differ on when a branch moved */
const MERGE_SKEW_MS = 5_000

const PlanIssueRow = z.object({
  id: z.string(),
  state: z.string(),
  outcome: z.string().nullable(),
  closed_at: z.date().nullable(),
})

const IdRow = z.object({ id: z.string() })
const OutcomeAtRow = z.object({
  id: z.string(),
  outcome: z.string(),
  at: z.date(),
  reason: z.string().nullable(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  repo: z.string(),
})
const IssueStateRow = z.object({ id: z.string(), repo: z.string(), state: z.string() })

/**
 * What planning reads of the Issues, which the work domain owns. Read-only SQL on the work tables, on the caller's
 * transaction: the Issue row, its `filed` event (the kind), its open `finalize` effect and the wait its last applied
 * event made. `recovered` is `RECOVERED_SQL`.
 */
export function readIssues(tx: SQL): IssueReads {
  return {
    async doctorFixIssues() {
      const rows: unknown[] = await tx`
        SELECT issue_id AS id FROM factory.loop_findings WHERE loop = 'selfwatch' AND class = 'doctor_red'`
      return rows.map((raw) => idOf(IdRow.parse(raw).id))
    },
    async securityFixIssues() {
      const rows: unknown[] = await tx`
        SELECT issue_id AS id FROM factory.loop_findings GROUP BY issue_id HAVING bool_and(security)`
      return rows.map((raw) => idOf(IdRow.parse(raw).id))
    },
    async keptOnMini() {
      const rows: unknown[] = await tx`
        SELECT id FROM factory.issues WHERE pinned = 'mini' AND state <> 'closed'
        UNION
        SELECT last.issue_id AS id FROM (
          SELECT DISTINCT ON (f.issue_id) f.issue_id, f.worktree_kept
          FROM factory.lead_finalizations f
          JOIN factory.issues i ON i.id = f.issue_id AND i.state <> 'closed'
          ORDER BY f.issue_id, f.attempt DESC) last
        WHERE last.worktree_kept IS NOT NULL`
      return rows.map((raw) => idOf(IdRow.parse(raw).id))
    },
    async open() {
      const rows: unknown[] = await tx`
        SELECT i.id, i.repo, i.state, i.wait_reason,
          CASE WHEN i.filed_at IS NOT NULL THEN i.kind ELSE COALESCE((SELECT s.payload->>'kind' FROM factory.issue_events s WHERE s.issue_id = i.id AND s.kind = 'settled' AND s.result = 'applied' ORDER BY s.version DESC LIMIT 1), filed.payload->>'kind') END AS kind,
          EXISTS (
            SELECT 1 FROM factory.issue_effects f
            WHERE f.issue_id = i.id AND f.kind = 'finalize' AND f.done_at IS NULL AND f.cancelled_at IS NULL) AS finalizing,
          -- a handed-over landing since the newest reopening or re-seat (as issue.landing): finished work, admitted ahead
          EXISTS (
            SELECT 1 FROM factory.issue_events h
            WHERE h.issue_id = i.id AND h.kind = 'handed_over' AND h.result = 'applied' AND h.version > COALESCE(
              (SELECT max(r.version) FROM factory.issue_events r WHERE r.issue_id = i.id AND r.kind IN ('reopened', 'seated') AND r.result = 'applied'), 0)) AS landing,
          -- the landing is with a light session now: the newest of these is a handover that was not handed back
          COALESCE((
            SELECT h.kind = 'handed_over' AND h.payload->>'back' IS NULL FROM factory.issue_events h
            WHERE h.issue_id = i.id AND h.result = 'applied' AND (
              h.kind IN ('handed_over', 'reopened', 'seated') OR (h.kind = 'moved_up' AND h.to_state = 'queued'))
            ORDER BY h.version DESC LIMIT 1), false) AS light_landing,
          -- every alert of an Issue an alert filed is up again (RECOVERED_SQL)
          ${tx.unsafe(RECOVERED_SQL)} AS recovered,
          filed.payload->>'notBefore' AS not_before,
          filed.payload->>'lane' AS lane,
          filed.payload->>'loop' AS loop,
          -- his order: filed through Hermes, or by a chat's agent that names a message he wrote in that chat
          COALESCE(filed.actor = 'owner:hermes' OR filed.payload->'filer'->>'source' = 'owner:hermes' OR (
            filed.actor LIKE 'thread:%' AND EXISTS (
              SELECT 1 FROM factory.thread_messages m
              WHERE m.n = (filed.payload->'filer'->>'message')::bigint AND m.author = 'owner' AND 'thread:' || m.thread = filed.actor)), false) AS ordered,
          (SELECT x.at FROM factory.issue_events x WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state IS DISTINCT FROM x.from_state ORDER BY x.version DESC LIMIT 1) AS since,
          CASE WHEN i.filed_at IS NOT NULL THEN i.size ELSE (SELECT z.payload->>'size' FROM factory.issue_events z WHERE z.issue_id = i.id AND z.kind = 'settled' AND z.result = 'applied' AND z.payload->>'size' IS NOT NULL ORDER BY z.version DESC LIMIT 1) END AS size
        FROM factory.issues i
        LEFT JOIN factory.issue_events filed ON filed.issue_id = i.id AND filed.kind = 'filed' AND filed.version = 1
        WHERE i.state <> 'closed' ORDER BY i.id`
      return rows.map((raw): OpenIssueRow => {
        const row = OpenRow.parse(raw)
        return {
          id: idOf(row.id),
          repo: row.repo,
          state: row.state,
          waitReason: row.wait_reason,
          kind: row.kind,
          finalizing: row.finalizing,
          landing: row.landing,
          lightLanding: row.light_landing,
          recovered: row.recovered,
          notBefore: row.not_before === null ? null : new Date(row.not_before),
          lane: row.lane,
          loop: row.loop,
          ordered: row.ordered,
          since: row.since,
          size: row.size,
        }
      })
    },

    async statesOf(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`SELECT id, state FROM factory.issues WHERE id IN ${tx([...ids])}`
      return new Map(
        rows.map((raw) => {
          const row = StateRow.parse(raw)
          return [idOf(row.id), row.state === 'closed' ? ('closed' as const) : ('open' as const)] as const
        }),
      )
    },

    async issueStatesOf(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`SELECT id, state FROM factory.issues WHERE id IN ${tx([...ids])}`
      return new Map(
        rows.map((raw) => {
          const row = StateRow.parse(raw)
          return [idOf(row.id), row.state] as const
        }),
      )
    },

    async landedOf(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`
        SELECT i.id, max(e.at) AS at, i.state = 'watching' AS watched, coalesce(bool_or(i.state = 'waiting' AND i.wait->>'tests' = 'true'), false) AS tests
        FROM factory.issues i
        JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'shipped' AND e.result = 'applied'
        WHERE i.id IN ${tx([...ids])} AND (
          i.state = 'watching' OR (i.state = 'waiting' AND (
            i.wait_reason = 'release' OR (i.wait_reason = 'dependency' AND i.wait->>'watching' = 'true'))))
        GROUP BY i.id`
      return new Map(rows.map((raw) => LandedRow.parse(raw)).map(({ id, ...change }) => [idOf(id), change] as const))
    },

    async landersOf(project, changes) {
      if (changes.length === 0) return new Map()
      const from = new Date(Math.min(...changes.map((change) => change.at.getTime())) - MERGE_SKEW_MS)
      // the merge window is one lead's at a time, so the window open when the branch moved names the lead that moved it
      const held: unknown[] = await tx`
        SELECT a.issue_id, w.acquired_at, w.released_at
        FROM factory.merge_windows w JOIN factory.lead_attempts a ON a.worktree_path = w.cwd
        WHERE w.project = ${project} AND w.exit_code = 0 AND w.acquired_at IS NOT NULL AND w.released_at >= ${from}
        ORDER BY w.acquired_at DESC`
      const windows = held.map((raw) => WindowRow.parse(raw))
      const shipped: unknown[] = await tx`
        SELECT c.sha, q.issue_id FROM factory.landed_commits c JOIN factory.quality_evidence q ON q.id = c.evidence_id
        WHERE c.sha IN ${tx(changes.map((change) => change.sha))}`
      const byShip = new Map(
        shipped.map((raw) => LandedCommitRow.parse(raw)).map((row) => [row.sha, idOf(row.issue_id)] as const),
      )
      return new Map(
        changes.flatMap(({ sha, at }) => {
          // the ship names the commit itself; until it does, the window it landed in names the lead
          const ship = byShip.get(sha)
          if (ship) return [[sha, ship] as const]
          const window = windows.find(
            (w) =>
              w.acquired_at.getTime() - MERGE_SKEW_MS <= at.getTime() &&
              at.getTime() <= w.released_at.getTime() + MERGE_SKEW_MS,
          )
          return window ? [[sha, idOf(window.issue_id)] as const] : []
        }),
      )
    },

    filedTextsOf: (ids, titles) => readFiledTexts(tx, ids, titles),

    async planIssues(adopted) {
      // joined, not a list of every filed Issue's id: the list costs twice as much
      const rows: unknown[] = await tx`
        SELECT i.id, i.state,
          CASE WHEN i.state = 'closed' THEN ${tx.unsafe(PLAN_OUTCOME_SQL)} END AS outcome,
          CASE WHEN i.state = 'closed' THEN i.closed_at END AS closed_at
        FROM (
          SELECT issue_id AS id FROM factory.planning_filed_rows
          UNION SELECT unnest(${tx.array([...adopted], 'TEXT')})
        ) named
        JOIN factory.issues i ON i.id = named.id`
      return new Map(
        rows.map((raw) => {
          const row = PlanIssueRow.parse(raw)
          return [
            idOf(row.id),
            { state: row.state === 'closed' ? 'closed' : 'open', outcome: row.outcome, closedAt: row.closed_at },
          ] as const
        }),
      )
    },

    async closuresOf(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`
        SELECT i.id, ${tx.unsafe(PLAN_OUTCOME_SQL)} AS outcome, c.at, c.reason, i.repo, i.name,
          (SELECT f.payload->>'title' FROM factory.issue_events f WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.result = 'applied' LIMIT 1) AS title
        FROM factory.issues i
        JOIN LATERAL (
          SELECT x.at, x.payload->>'reason' AS reason FROM factory.issue_events x
          WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed' AND x.from_state IS DISTINCT FROM 'closed'
          ORDER BY x.version DESC LIMIT 1
        ) c ON true
        WHERE i.state = 'closed' AND i.outcome IS NOT NULL AND i.id IN ${tx([...ids])}`
      return new Map(
        rows.map((raw) => {
          const row = OutcomeAtRow.parse(raw)
          const { outcome, reason, at, title, name, repo } = row
          return [idOf(row.id), { outcome, reason, at, title, name, repo }] as const
        }),
      )
    },

    async repoStatesOf(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`SELECT id, repo, state FROM factory.issues WHERE id IN ${tx([...ids])}`
      return new Map(
        rows.map((raw) => {
          const row = IssueStateRow.parse(raw)
          return [
            idOf(row.id),
            { repo: row.repo, state: row.state === 'closed' ? ('closed' as const) : ('open' as const) },
          ] as const
        }),
      )
    },

    async dependencyWaits() {
      const rows: unknown[] = await tx`
        SELECT i.id, e.wait
        FROM factory.issues i
        JOIN LATERAL (
          SELECT wait FROM factory.issue_events x
          WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
        ) e ON true
        WHERE i.state = 'waiting' AND i.wait_reason = 'dependency'`
      return rows.map((raw): DependencyWait => {
        const row = WaitRow.parse(raw)
        return {
          issue: idOf(row.id),
          since: row.wait.since,
          after: row.wait.after.map(idOf),
          gates: row.wait.gates ?? [],
        }
      })
    },

    async abandonedDeferWaits() {
      // what the Issue's current dependency wait names, null in any other state
      const current = tx`
        LEFT JOIN LATERAL (
          SELECT x.wait FROM factory.issue_events x
          WHERE i.wait_reason = 'dependency' AND x.issue_id = i.id AND x.result = 'applied'
          ORDER BY x.version DESC LIMIT 1
        ) w ON true`
      const edges: { issue_id: string; after_issue: string }[] = await tx`
        SELECT e.issue_id, e.after_issue
        FROM factory.planning_edges e
        JOIN factory.issues i ON i.id = e.issue_id AND i.state <> 'closed'
        ${current}
        WHERE e.kind = 'after' AND e.satisfied_at IS NULL
          AND NOT COALESCE(w.wait->'after' @> to_jsonb(e.after_issue), false)
          -- what made the row: an add, or a later relax of a needs edge, which is the person's
          AND 'added defer' = (
            SELECT a.op || ' ' || a.source FROM factory.edge_events a
            WHERE a.issue_id = e.issue_id AND a.target = e.after_issue
              AND ((a.op = 'added' AND a.kind = e.kind) OR (a.op = 'relaxed' AND a.kind = 'needs'))
            ORDER BY a.id DESC LIMIT 1)`
      const gates: { issue_id: string; kind: GateKind; ref: string }[] = await tx`
        SELECT g.issue_id, g.kind, g.ref
        FROM factory.planning_gates g
        JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
        ${current}
        WHERE g.source = 'defer' AND g.passed_at IS NULL
          AND NOT COALESCE(w.wait->'gates' @> to_jsonb(g.kind || ':' || g.ref), false)`
      return {
        edges: edges.map((e) => ({ issue: idOf(e.issue_id), after: idOf(e.after_issue) })),
        gates: gates.map((g) => ({ issue: idOf(g.issue_id), kind: g.kind, ref: g.ref })),
      }
    },

    async timerWaits() {
      const rows: unknown[] = await tx`
        SELECT i.id, e.wait
        FROM factory.issues i
        JOIN LATERAL (
          SELECT wait FROM factory.issue_events x
          WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
        ) e ON true
        WHERE i.state = 'waiting' AND i.wait_reason IN ('timer', 'paused') AND e.wait->>'until' IS NOT NULL`
      return rows.map((raw): TimerWait => {
        const row = TimerRow.parse(raw)
        return { issue: idOf(row.id), since: row.wait.since, until: row.wait.until }
      })
    },
  }
}
