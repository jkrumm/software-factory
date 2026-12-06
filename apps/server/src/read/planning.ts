import type { SQL } from 'bun'
import * as z from 'zod'
import { ISSUE_SIZES, OPEN_ISSUE_STATES } from '@software-factory/contract'
import type { DependencyWait, IssueReads, OpenIssueRow, TimerWait } from '../domains/planning/ports.ts'
import { type IssueId, issueId } from '../kernel/ids.ts'
import { readHeldEdges } from './edge-need.ts'
import { readLongWaits } from './long-waits.ts'
import { readFiledTexts } from './filed-text.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { readOwnerWaits } from './owner-waits.ts'

const idOf = (text: string): IssueId => issueId(Number(text.slice('issue_'.length)))

const OpenRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.enum(OPEN_ISSUE_STATES),
  wait_reason: z.string().nullable(),
  kind: z.string(),
  finalizing: z.boolean(),
  not_before: z.string().nullable(),
  lane: z.string().nullable(),
  loop: z.string().nullable(),
  since: z.coerce.date().nullable(),
  size: z.enum(ISSUE_SIZES).nullable(),
})

const WaitRow = z.object({
  id: z.string(),
  wait: z.object({ since: z.number().int(), after: z.array(z.string()) }),
})

const TimerRow = z.object({
  id: z.string(),
  wait: z.object({ since: z.number().int(), until: z.string() }),
})

/**
 * What planning reads of the Issues, which the work domain owns. Read-only SQL on the work tables, on the caller's
 * transaction: the Issue row, its `filed` event (the kind), its open `finalize` effect and the wait its last applied
 * event made.
 */
export function readIssues(tx: SQL): IssueReads {
  return {
    heldEdges: () => readHeldEdges(tx),
    async doctorFixIssues() {
      const rows: unknown[] = await tx`
        SELECT issue_id AS id FROM factory.loop_findings WHERE loop = 'selfwatch' AND class = 'doctor_red'`
      return rows.map((raw) => idOf(z.object({ id: z.string() }).parse(raw).id))
    },
    async open() {
      const rows: unknown[] = await tx`
        SELECT i.id, i.repo, i.state, i.wait_reason,
          COALESCE((SELECT s.payload->>'kind' FROM factory.issue_events s WHERE s.issue_id = i.id AND s.kind = 'settled' AND s.result = 'applied' ORDER BY s.version DESC LIMIT 1), (SELECT e.payload->>'kind' FROM factory.issue_events e WHERE e.issue_id = i.id AND e.kind = 'filed' LIMIT 1)) AS kind,
          EXISTS (
            SELECT 1 FROM factory.issue_effects f
            WHERE f.issue_id = i.id AND f.kind = 'finalize' AND f.done_at IS NULL AND f.cancelled_at IS NULL) AS finalizing,
          (SELECT e.payload->>'notBefore' FROM factory.issue_events e WHERE e.issue_id = i.id AND e.kind = 'filed' LIMIT 1) AS not_before,
          (SELECT e.payload->>'lane' FROM factory.issue_events e WHERE e.issue_id = i.id AND e.kind = 'filed' LIMIT 1) AS lane,
          (SELECT e.payload->>'loop' FROM factory.issue_events e WHERE e.issue_id = i.id AND e.kind = 'filed' LIMIT 1) AS loop,
          (SELECT x.at FROM factory.issue_events x WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state IS DISTINCT FROM x.from_state ORDER BY x.version DESC LIMIT 1) AS since,
          (SELECT z.payload->>'size' FROM factory.issue_events z WHERE z.issue_id = i.id AND z.kind = 'settled' AND z.result = 'applied' AND z.payload->>'size' IS NOT NULL ORDER BY z.version DESC LIMIT 1) AS size
        FROM factory.issues i WHERE i.state <> 'closed' ORDER BY i.id`
      return rows.map((raw): OpenIssueRow => {
        const row = OpenRow.parse(raw)
        return {
          id: idOf(row.id),
          repo: row.repo,
          state: row.state,
          waitReason: row.wait_reason,
          kind: row.kind,
          finalizing: row.finalizing,
          notBefore: row.not_before === null ? null : new Date(row.not_before),
          lane: row.lane,
          loop: row.loop,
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
          const row = z.object({ id: z.string(), state: z.string() }).parse(raw)
          return [idOf(row.id), row.state === 'closed' ? ('closed' as const) : ('open' as const)] as const
        }),
      )
    },

    filedTextsOf: (ids) => readFiledTexts(tx, ids),

    async outcomesOf(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`
        SELECT i.id, ${tx.unsafe(PLAN_OUTCOME_SQL)} AS outcome FROM factory.issues i
        WHERE i.state = 'closed' AND i.outcome IS NOT NULL AND i.id IN ${tx([...ids])}`
      return new Map(
        rows.map((raw) => {
          const row = z.object({ id: z.string(), outcome: z.string() }).parse(raw)
          return [idOf(row.id), row.outcome] as const
        }),
      )
    },

    async closedAtOf(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`
        SELECT i.id, c.at
        FROM factory.issues i
        JOIN LATERAL (
          SELECT x.at FROM factory.issue_events x
          WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed' AND x.from_state IS DISTINCT FROM 'closed'
          ORDER BY x.version DESC LIMIT 1
        ) c ON true
        WHERE i.state = 'closed' AND i.id IN ${tx([...ids])}`
      return new Map(
        rows.map((raw) => {
          const row = z.object({ id: z.string(), at: z.date() }).parse(raw)
          return [idOf(row.id), row.at] as const
        }),
      )
    },

    async closuresOf(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`
        SELECT i.id, ${tx.unsafe(PLAN_OUTCOME_SQL)} AS outcome, c.at, c.reason
        FROM factory.issues i
        JOIN LATERAL (
          SELECT x.at, x.payload->>'reason' AS reason FROM factory.issue_events x
          WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed' AND x.from_state IS DISTINCT FROM 'closed'
          ORDER BY x.version DESC LIMIT 1
        ) c ON true
        WHERE i.state = 'closed' AND i.outcome IS NOT NULL AND i.id IN ${tx([...ids])}`
      return new Map(
        rows.map((raw) => {
          const row = z
            .object({ id: z.string(), outcome: z.string(), at: z.date(), reason: z.string().nullable() })
            .parse(raw)
          return [idOf(row.id), { outcome: row.outcome, reason: row.reason, at: row.at }] as const
        }),
      )
    },

    async repoStatesOf(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`SELECT id, repo, state FROM factory.issues WHERE id IN ${tx([...ids])}`
      return new Map(
        rows.map((raw) => {
          const row = z.object({ id: z.string(), repo: z.string(), state: z.string() }).parse(raw)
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
        return { issue: idOf(row.id), since: row.wait.since, after: row.wait.after.map(idOf) }
      })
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

    longWaits: (thresholdMs) => readLongWaits(tx, thresholdMs),
    ownerWaits: (thresholdMs, now) => readOwnerWaits(tx, thresholdMs, now),
  }
}
