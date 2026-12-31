import type { SQL } from 'bun'
import * as z from 'zod'
import { StretchRow } from '../adapters/postgres/limit-now-rows.ts'
import type { JudgedHour, PresentLimit } from '../domains/improve/next-cure.ts'
import type { IssueId } from '../kernel/ids.ts'
import { boundedRead } from './bounded.ts'

const TIMEOUT_MS = 5_000

const Id = z.string().transform((id) => id as IssueId)

/** What a person said an Issue cures, and the throughput loop's findings, whose cure their figure says. */
export interface CureRows {
  said: { issue: IssueId; kind: string; project: string | null }[]
  found: { issue: IssueId; kpi: string; subject: string }[]
}

export interface CureFacts extends CureRows {
  present: PresentLimit | null
  /** the newest judged hours, newest first */
  hours: JudgedHour[]
  /** the Issues whose automatic place was taken back: the record of changes keeps it */
  undone: Set<IssueId>
}

/** The open stretch, the newest `hours` judged hours, every cure, and what was taken back. */
export async function readCureFacts(sql: SQL, hours: number): Promise<CureFacts> {
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const judged = z.array(z.object({ hour: z.date(), kind: z.string(), project: z.string().nullable() })).parse(
      await tx`SELECT hour, coalesce(corrected_kind, kind) AS kind,
            CASE WHEN coalesce(corrected_kind, kind) = 'merge' THEN parts -> 'merge' ->> 'project' END AS project
          FROM factory.limit_hours WHERE rule_version IS NOT NULL ORDER BY hour DESC LIMIT ${hours}`,
    )
    const [raw] = (await tx`SELECT * FROM factory.limit_now WHERE ended_at IS NULL`) as unknown[]
    const open = raw ? StretchRow.parse(raw) : null
    const said = z
      .array(z.object({ issue_id: Id, limit_kind: z.string(), project: z.string() }))
      .parse(await tx`SELECT issue_id, limit_kind, project FROM factory.limit_cures`)
    // The review's questions to the owner are filed under the figure they ask about and repair nothing. The ledger keeps
    // the plain subject; only the key intake opened their Issue under says what they are (`itemSubject`).
    const found = z.array(z.object({ issue_id: Id, class: z.string(), key: z.string() })).parse(
      await tx`SELECT f.issue_id, f.class, f.key FROM factory.loop_findings f
        WHERE f.loop = 'throughput' AND NOT EXISTS (
          SELECT 1 FROM factory.intake_subjects s WHERE s.issue_id = f.issue_id
            AND s.subject ~ '^finding:throughput:[^:]*:[^:]*:(revert-ask|mute-finder)%3A')`,
    )
    const undone = z.array(z.object({ issue_id: Id })).parse(
      await tx`SELECT DISTINCT issue_id FROM factory.machine_changes
        WHERE kind = 'order' AND by = 'factory' AND verdict = 'taken back' AND issue_id IS NOT NULL`,
    )
    return {
      present: open && { kind: open.kind, project: open.project, since: open.since, seenAt: open.seen_at },
      hours: judged,
      said: said.map((row) => ({ issue: row.issue_id, kind: row.limit_kind, project: row.project || null })),
      found: found.map((row) => ({
        issue: row.issue_id,
        kpi: row.class,
        subject: row.key.slice(row.class.length + 1),
      })),
      undone: new Set(undone.map((row) => row.issue_id)),
    }
  })
}

const IssueRow = z.object({
  id: Id,
  repo: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  state: z.string(),
  closed_at: z.date().nullable(),
  /** its newest ship; a watching Issue has no `closed_at` */
  shipped_at: z.date().nullable(),
  /** its newest lead's start */
  started_at: z.date().nullable(),
  next_at: z.date().nullable(),
  next_auto: z.boolean().nullable(),
  /** its kind: an incident passes its project's drain (`admission.ts`) */
  kind: z.string().nullable(),
  /** every finding of it names an advisory: a paused project starts it alone */
  security: z.boolean(),
})
export type CureIssueRow = z.infer<typeof IssueRow>

/** Those of `ids` that are open, or shipped after `shippedSince`, each with its open `queue next` entry. */
export async function readCureIssues(sql: SQL, ids: readonly IssueId[], shippedSince: Date): Promise<CureIssueRow[]> {
  if (ids.length === 0) return []
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const rows: unknown[] = await tx`
      SELECT i.id, i.repo, i.title, i.name, i.state, i.closed_at, i.kind, q.at AS next_at, q.auto AS next_auto,
        s.at AS shipped_at, l.at AS started_at,
        coalesce((SELECT bool_and(f.security) FROM factory.loop_findings f WHERE f.issue_id = i.id), false) AS security
      FROM factory.issues i
      LEFT JOIN factory.queue_next q ON q.issue_id = i.id AND q.ended_at IS NULL
      CROSS JOIN LATERAL (SELECT max(e.at) AS at FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.kind = 'shipped' AND e.result = 'applied') s
      CROSS JOIN LATERAL (SELECT max(e.at) AS at FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.kind = 'lead_started' AND e.result = 'applied') l
      WHERE i.id IN ${tx(ids)}
        AND (i.state <> 'closed' OR (i.outcome IN ('done', 'healed') AND coalesce(s.at, i.closed_at) > ${shippedSince}))`
    return z.array(IssueRow).parse(rows)
  })
}

export interface ProjectName {
  name: string
  repo: string
}

/** Each project's name and repo: an Issue's project is the one `projectOf` names for its repo text, not always that text. */
export async function readProjectNames(sql: SQL): Promise<ProjectName[]> {
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const rows: unknown[] = await tx`SELECT name, repo FROM factory.planning_projects`
    return z.array(z.object({ name: z.string(), repo: z.string() })).parse(rows)
  })
}

export interface QueueDrain {
  /** a project's name, or `''` for the whole queue */
  project: string
  until: Date | null
  paused: boolean
  setBy: string | null
  reason: string | null
}

const DrainRow = z.object({
  project: z.string(),
  paused: z.boolean(),
  until: z.date().nullable(),
  setBy: z.string().nullable(),
  reason: z.string().nullable(),
})

/** The drains that hold at `now`: a lapsed one holds nothing (`drainLapsed`), a pause is a drain with no end. */
export async function readQueueDrains(sql: SQL, now: Date): Promise<QueueDrain[]> {
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const rows: unknown[] = await tx`
      SELECT project, paused, until, set_by AS "setBy", reason FROM factory.capacity_queue_states
      WHERE state = 'drain' AND (until IS NULL OR until > ${now})`
    return z.array(DrainRow).parse(rows)
  })
}
