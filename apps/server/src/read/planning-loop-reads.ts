import type { SQL } from 'bun'
import * as z from 'zod'
import { ISSUE_KINDS, ISSUE_SIZES, LEAD_ACTIVE_ISSUE_STATES, OPEN_ISSUE_STATES } from '@software-factory/contract'
import { readEdgeNeed, readHeldEdges, readRemovedEdges } from './edge-need.ts'
import { readStoppedHeads } from './stopped-heads.ts'
import type { IssueId } from '../kernel/ids.ts'
import type { PlanningLoopReads } from '../domains/planning/ports.ts'

/** `waiting` for these reasons is a stall (`WAITS` in the work domain: `stall: true`). */
const STALL_REASONS = ['wall', 'unreported', 'blocked', 'lead_gone', 'regressed']

const Settling = z.object({
  id: z.string(),
  repo: z.string(),
  title: z.string(),
  kind: z.enum(ISSUE_KINDS),
  origin: z.string(),
  filed_at: z.date(),
  from_alert: z.boolean(),
  stated_edges: z.boolean(),
  text: z.string(),
  prio: z.number().int(),
})

const Candidate = z.object({ id: z.string(), title: z.string(), kind: z.string(), state: z.string() })

const QueueRowSchema = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  title: z.string(),
  kind: z.string(),
  filed_at: z.date(),
  summary: z.string(),
  prio: z.number().int(),
  blockers: z.string(),
  size: z.enum(ISSUE_SIZES).nullable(),
})

const Holder = z.object({ id: z.string(), state: z.enum(LEAD_ACTIVE_ISSUE_STATES), blockers: z.array(z.string()) })

/**
 * The Issue is not waiting for a date still ahead (`issue new --not-before`, on its `filed` event `alias`): no edge the
 * factory infers names a dated one, so nothing waits behind it for days.
 */
const undated = (tx: SQL, alias: 'e' | 'f', now: Date) =>
  tx`COALESCE((${tx(alias)}.payload->>'notBefore')::timestamptz <= ${now}, true)`

const Waiting = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  title: z.string().nullable(),
  since: z.date(),
  version: z.coerce.number().int(),
  stated_seat: z.boolean(),
  blockers: z.array(z.object({ after: z.string(), inferred_by: z.string().nullable() })),
})

const Refusal = z.object({ id: z.string(), repo: z.string(), since: z.date(), refusals: z.number().int() })

/** What the steward, triage and queue loops read across the work and planning tables: which Issues stall, which still settle, what is open beside an Issue. Read-only SQL on the caller's transaction. */
export function planningLoopReads(tx: SQL): PlanningLoopReads {
  return {
    async stalled(limit) {
      const rows: { id: string }[] = await tx`
        SELECT id FROM factory.issues
        WHERE state = 'waiting' AND wait_reason IN ${tx(STALL_REASONS)}
        ORDER BY id LIMIT ${limit}`
      return rows.map((row) => row.id as IssueId)
    },

    async working(limit) {
      const rows: { id: string }[] = await tx`
        SELECT id FROM factory.issues WHERE state = 'working' ORDER BY id LIMIT ${limit}`
      return rows.map((row) => row.id as IssueId)
    },

    // The words an Issue was filed with are the first signal's text, else its first note: `issue new` and a plan row file theirs as one.
    async settling(limit) {
      const rows: unknown[] = await tx`
        SELECT i.id, i.repo,
          f.payload->>'title' AS title, COALESCE((SELECT s.payload->>'kind' FROM factory.issue_events s WHERE s.issue_id = i.id AND s.kind = 'settled' AND s.result = 'applied' ORDER BY s.version DESC LIMIT 1), f.payload->>'kind') AS kind, f.payload->>'origin' AS origin, f.at AS filed_at,
          EXISTS (SELECT 1 FROM factory.intake_signals s WHERE s.issue_id = i.id AND s.alert IS NOT NULL) AS from_alert,
          COALESCE(f.payload->>'edges' = 'stated', false) AS stated_edges,
          COALESCE((SELECT s.text FROM factory.intake_signals s WHERE s.issue_id = i.id ORDER BY s.received_at LIMIT 1), (SELECT n.payload->>'text' FROM factory.issue_events n WHERE n.issue_id = i.id AND n.kind IN ('noted', 'amended') AND n.result = 'applied' ORDER BY n.kind = 'amended' DESC, CASE WHEN n.kind = 'amended' THEN -n.version ELSE n.version END LIMIT 1), '') AS text,
          COALESCE((SELECT p.value FROM factory.planning_prios p WHERE p.issue_id = i.id ORDER BY p.at DESC, p.id DESC LIMIT 1), 0) AS prio
        FROM factory.issues i
        JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
        WHERE i.state = 'settling'
        ORDER BY i.id LIMIT ${limit}`
      return rows.map((raw) => {
        const row = Settling.parse(raw)
        return {
          issue: row.id as IssueId,
          repo: row.repo,
          title: row.title,
          kind: row.kind,
          origin: row.origin,
          filedAt: row.filed_at,
          fromAlert: row.from_alert,
          statedEdges: row.stated_edges,
          text: row.text,
          prio: row.prio,
        }
      })
    },

    async openIssues(repo, excluding, limit, now) {
      const rows: unknown[] = await tx`
        SELECT i.id, i.state, e.payload->>'title' AS title, COALESCE((SELECT s.payload->>'kind' FROM factory.issue_events s WHERE s.issue_id = i.id AND s.kind = 'settled' AND s.result = 'applied' ORDER BY s.version DESC LIMIT 1), e.payload->>'kind') AS kind
        FROM factory.issues i
        JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.version = 1
        WHERE i.repo = ${repo} AND i.state <> 'closed' AND i.id <> ${excluding} AND ${undated(tx, 'e', now)}
        ORDER BY i.id DESC LIMIT ${limit}`
      return rows.map((raw) => Candidate.parse(raw)).map((row) => ({ ...row, id: row.id as IssueId }))
    },

    // The summary is the words it was filed with, as `settling` reads them: the first signal's text, else its first note.
    async queueIssues(now) {
      const rows: unknown[] = await tx`
        SELECT i.id, i.repo, i.state, f.payload->>'title' AS title, COALESCE((SELECT s.payload->>'kind' FROM factory.issue_events s WHERE s.issue_id = i.id AND s.kind = 'settled' AND s.result = 'applied' ORDER BY s.version DESC LIMIT 1), f.payload->>'kind') AS kind, f.at AS filed_at,
          COALESCE((SELECT s.text FROM factory.intake_signals s WHERE s.issue_id = i.id ORDER BY s.received_at LIMIT 1), (SELECT n.payload->>'text' FROM factory.issue_events n WHERE n.issue_id = i.id AND n.kind IN ('noted', 'amended') AND n.result = 'applied' ORDER BY n.kind = 'amended' DESC, CASE WHEN n.kind = 'amended' THEN -n.version ELSE n.version END LIMIT 1), '') AS summary,
          COALESCE((SELECT p.value FROM factory.planning_prios p WHERE p.issue_id = i.id ORDER BY p.at DESC, p.id DESC LIMIT 1), 0) AS prio,
          (SELECT z.payload->>'size' FROM factory.issue_events z WHERE z.issue_id = i.id AND z.kind = 'settled' AND z.result = 'applied' AND z.payload->>'size' IS NOT NULL ORDER BY z.version DESC LIMIT 1) AS size,
          COALESCE((SELECT string_agg(e.after_issue, ',' ORDER BY e.after_issue) FROM factory.planning_edges e JOIN factory.issues b ON b.id = e.after_issue WHERE e.issue_id = i.id AND e.satisfied_at IS NULL AND b.state <> 'closed'), '') AS blockers
        FROM factory.issues i
        JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
        WHERE i.state = ANY(${tx.array(
          OPEN_ISSUE_STATES.filter((state) => state !== 'settling'),
          'TEXT',
        )}) AND ${undated(tx, 'f', now)}
        ORDER BY i.repo, i.id`
      return rows.map((raw) => {
        const row = QueueRowSchema.parse(raw)
        return {
          id: row.id as IssueId,
          repo: row.repo,
          title: row.title,
          kind: row.kind,
          state: row.state,
          prio: row.prio,
          size: row.size,
          filedAt: row.filed_at,
          summary: row.summary,
          blockers: row.blockers === '' ? [] : (row.blockers.split(',') as IssueId[]),
        }
      })
    },

    // The plan steward's `issue_waiting`: an Issue no lead has started that was filed at least `waitedMs` ago, not an incident, not
    // dated work, not the steward's own plan edit. Its version is the newest fact, note or amend of someone else, so what the
    // steward itself writes (its key, a seat, a note) is no new version of the same Issue.
    async waitingIssues(now, waitedMs, limit, after, maxRounds) {
      const before = new Date(now.getTime() - waitedMs)
      const rows: unknown[] = await tx`
        SELECT * FROM (SELECT i.id, i.repo, i.state, f.payload->>'title' AS title, f.at AS since,
          COALESCE((SELECT max(v.version) FROM factory.issue_events v
            WHERE v.issue_id = i.id AND v.result = 'applied' AND v.actor <> 'plan-steward' AND v.kind IN ('filed', 'noted', 'amended', 'seated')), 1) AS version,
          (f.payload->'seat' IS NOT NULL OR EXISTS (SELECT 1 FROM factory.issue_events s
            WHERE s.issue_id = i.id AND s.kind = 'seated' AND s.result = 'applied' AND s.actor IN ('owner', 'orchestrator'))) AS stated_seat,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('after', e.after_issue, 'inferred_by', e.inferred_by) ORDER BY e.after_issue)
            FROM factory.planning_edges e JOIN factory.issues b ON b.id = e.after_issue AND b.state <> 'closed'
            WHERE e.issue_id = i.id AND e.satisfied_at IS NULL), '[]'::jsonb) AS blockers
        FROM factory.issues i
        JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
        WHERE i.state IN ('settling', 'queued') AND f.at <= ${before}
          AND COALESCE((SELECT s.payload->>'kind' FROM factory.issue_events s WHERE s.issue_id = i.id AND s.kind = 'settled' AND s.result = 'applied' ORDER BY s.version DESC LIMIT 1), f.payload->>'kind') <> 'incident'
          AND f.payload->>'loop' IS DISTINCT FROM 'plan-steward' AND ${undated(tx, 'f', now)}
          AND substring(i.id from 7)::int > ${after}) w
        WHERE NOT EXISTS (SELECT 1 FROM factory.loop_calls c
          WHERE c.loop = 'plan-steward' AND c.applied IS NOT NULL AND c.subject = 'issue_waiting:' || w.id || ':v' || w.version)
          AND (SELECT count(*) FROM factory.loop_calls c
            WHERE c.loop = 'plan-steward' AND c.outcome IN ('failed', 'rejected') AND c.subject = 'issue_waiting:' || w.id || ':v' || w.version) < ${maxRounds}
        ORDER BY substring(w.id from 7)::int LIMIT ${limit}`
      return rows.map((raw) => {
        const row = Waiting.parse(raw)
        return {
          issue: row.id,
          repo: row.repo,
          title: row.title ?? row.id,
          state: row.state,
          since: row.since,
          version: row.version,
          statedSeat: row.stated_seat,
          blockers: row.blockers.map((b) => ({ issue: b.after, inferredBy: b.inferred_by })),
        }
      })
    },

    heldEdges: () => readHeldEdges(tx),
    removedEdges: () => readRemovedEdges(tx),
    edgeNeed: (window) => readEdgeNeed(tx, window),
    stoppedHeads: (now) => readStoppedHeads(tx, now),

    async claimRefusals(limit) {
      // An open note's unbroken run of claim refusals up to its newest run: a run of another kind (the lead was mid-turn)
      // ends the run, and a success would have closed the effect.
      const rows: unknown[] = await tx`
        SELECT i.id, i.repo, min(r.at) AS since, count(*)::int AS refusals
        FROM factory.issue_effects e
        JOIN factory.issues i ON i.id = e.issue_id AND i.state <> 'closed'
        JOIN factory.issue_effect_runs r ON r.effect_key = e.key AND NOT r.ok AND r.detail LIKE '%waits for a claim in %'
          AND r.id > COALESCE((
            SELECT max(o.id) FROM factory.issue_effect_runs o
            WHERE o.effect_key = e.key AND (o.ok OR o.detail IS NULL OR o.detail NOT LIKE '%waits for a claim in %')), 0)
        WHERE e.kind = 'note_lead' AND e.done_at IS NULL AND e.cancelled_at IS NULL
        GROUP BY i.id, i.repo
        ORDER BY min(r.at), i.id LIMIT ${limit}`
      return rows.map((raw) => {
        const row = Refusal.parse(raw)
        return { issue: row.id as IssueId, repo: row.repo, since: row.since, refusals: row.refusals }
      })
    },

    async claimHolders(queued, limit) {
      if (queued.length === 0) return []
      // Only the open planning edges: a holder that waits on a queued Issue of its own repo, by structure and never by text.
      const rows: unknown[] = await tx`
        SELECT h.id, h.state, array_agg(b.id ORDER BY b.id) AS blockers
        FROM factory.planning_edges e
        JOIN factory.issues h ON h.id = e.issue_id AND h.state = ANY(${tx.array([...LEAD_ACTIVE_ISSUE_STATES], 'TEXT')})
        JOIN factory.issues b ON b.id = e.after_issue AND b.state = 'queued' AND b.repo = h.repo
        WHERE e.satisfied_at IS NULL AND b.id IN ${tx([...queued])}
        GROUP BY h.id, h.state
        ORDER BY h.id LIMIT ${limit}`
      return rows.map((raw) => {
        const row = Holder.parse(raw)
        return { issue: row.id as IssueId, state: row.state, blockers: row.blockers as IssueId[] }
      })
    },
  }
}
