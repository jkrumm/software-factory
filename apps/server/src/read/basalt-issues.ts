import type { SQL } from 'bun'
import * as z from 'zod'
import { bumpOf } from '../kernel/bump-title.ts'
import { type IssueId, issueId, issueNumber } from '../kernel/ids.ts'
import { PLAN_EVENT_KINDS, planStatus } from '../kernel/plan-status.ts'
import { readLater } from './plan-later.ts'
import { askingOf, waitsOnOwner } from './waits-on-owner.ts'

/** An open Issue of a repo and the time of its newest applied event: how long it has stood where it is. */
export interface OpenBasaltIssue {
  id: string
  project: string
  state: string
  title: string
  since: Date
  /** the key of its filing event: whose filing it was */
  filedKey?: string
  /** the signal source that filed it; null for any other filing */
  source?: string | null
  /** waits for the owner: a wait of his, or an open Decision, Errand or owner gate */
  waitingOnOwner?: boolean
}

const Row = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  title: z.string(),
  since: z.date(),
  key: z.string(),
  wait_reason: z.string().nullable(),
  source: z.string().nullable(),
})

/** The open Issues of the named projects (a read across the work domain's tables, so it lives here and writes nothing). */
export function basaltIssuesReader(tx: SQL) {
  return async (projects: readonly string[]): Promise<OpenBasaltIssue[]> => {
    if (projects.length === 0) return []
    const rows: unknown[] = await tx`
      SELECT i.id, i.repo, i.state, i.wait_reason, COALESCE(e.payload->>'title', '') AS title, e.key,
             e.payload->'filer'->>'source' AS source,
             (SELECT max(x.at) FROM factory.issue_events x WHERE x.issue_id = i.id AND x.result = 'applied') AS since
      FROM factory.issues i
      JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.version = 1
      WHERE i.repo = ANY(${tx.array([...projects], 'TEXT')}) AND i.state <> 'closed'
      ORDER BY i.id`
    const parsed = rows.map((raw) => Row.parse(raw))
    const asking = await askingOf(
      tx,
      parsed.map((row) => row.id),
    )
    return parsed.map((row) => {
      const { id, repo: project, state, title, since, key: filedKey, source } = row
      const waitingOnOwner = waitsOnOwner({ state, waitReason: row.wait_reason, asking: asking.has(id) })
      return { id, project, state, title, since, filedKey, source, waitingOnOwner }
    })
  }
}

const UiBump = z.object({ repo: z.string(), at: z.date() })

const ShippedBump = z.object({ repo: z.string(), title: z.string(), at: z.date() })

/**
 * By consumer, when basalt-ui last moved: the newest of the time the bump finder recorded a basalt-ui target and the
 * time a bump of it that its release filed shipped. The ledger row's own time, never the Issue's: an amend can add
 * basalt-ui to a bump filed days before.
 */
export function basaltUiBumpsReader(tx: SQL) {
  return async (): Promise<Record<string, Date>> => {
    const rows: unknown[] = await tx`
      SELECT repo, max(filed_at) AS at FROM factory.loop_findings
      WHERE loop = 'basalt' AND key LIKE 'basalt-bump:basalt-ui@%'
      GROUP BY repo`
    const shipped: unknown[] = await tx`
      SELECT i.repo, e.payload->>'title' AS title, max(s.at) AS at
      FROM factory.issues i
      JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.version = 1
      JOIN factory.issue_events s ON s.issue_id = i.id AND s.kind = 'shipped' AND s.result = 'applied'
      WHERE e.payload->'filer'->>'source' = 'agent:basalt-ui'
      GROUP BY i.id, e.payload`
    const released = shipped
      .map((raw) => ShippedBump.parse(raw))
      .filter((row) => {
        const bump = bumpOf(row.title)
        return bump?.pkg === 'basalt-ui' && bump.version !== null
      })
    const newest: Record<string, Date> = {}
    for (const { repo, at } of [...rows.map((raw) => UiBump.parse(raw)), ...released]) {
      const held = newest[repo]
      if (!held || at > held) newest[repo] = at
    }
    return newest
  }
}

/** Who filed an Issue, from its `filed` event: a signal source, a plan row (`project:key`), or neither. */
export interface IssueFiler {
  number: number
  source: string | null
  plan: string | null
}

const FilerRow = z.object({ id: z.string(), source: z.string().nullable(), plan: z.string().nullable() })

export function basaltFilersReader(tx: SQL) {
  return async (numbers: readonly number[]): Promise<IssueFiler[]> => {
    if (numbers.length === 0) return []
    const ids = numbers.map((n) => issueId(n))
    const rows: unknown[] = await tx`
      SELECT e.issue_id AS id, e.payload->'filer'->>'source' AS source, e.payload->'filer'->>'plan' AS plan
      FROM factory.issue_events e
      WHERE e.issue_id = ANY(${tx.array(ids, 'TEXT')}) AND e.kind = 'filed' AND e.version = 1`
    return rows.map((raw) => {
      const { id, source, plan } = FilerRow.parse(raw)
      return { number: issueNumber(id as IssueId), source, plan }
    })
  }
}

const Trial = z.object({ week: z.int(), blob: z.string().nullable() })

/**
 * The newest closed-done page trials by week, each with the blob of its Report's last revision (found by its title,
 * `Page trial <week>: <id>`); null with none. A trial is an Issue filed under `page-trial:<week>`.
 */
export function basaltTrialsReader(tx: SQL) {
  return async (limit: number): Promise<{ week: number; blob: string | null }[]> => {
    const rows: unknown[] = await tx`
      SELECT t.week, (SELECT r.blob FROM factory.artifacts a
          JOIN factory.artifact_revisions r ON r.artifact_id = a.id
          WHERE a.issue_id IS NULL AND a.repo = i.repo AND a.kind = 'report'
            AND starts_with(a.title, 'Page trial ' || t.week || ':')
          ORDER BY a.created_at DESC, r.n DESC LIMIT 1) AS blob
      FROM factory.issues i
      JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.version = 1
      CROSS JOIN LATERAL (SELECT substring(e.key from '^request:page-trial%3A([0-9]+)$')::int AS week) t
      WHERE i.state = 'closed' AND i.outcome = 'done' AND t.week IS NOT NULL
      ORDER BY t.week DESC LIMIT ${limit}`
    return rows.map((raw) => Trial.parse(raw))
  }
}

const PlanRowText = z.object({ plan_id: z.string(), project: z.string(), filed: z.boolean(), text: z.string() })
const PlanEvent = z.object({ plan_id: z.string(), kind: z.enum(PLAN_EVENT_KINDS) })

/**
 * The words of the open plan rows that will move a pin of the named projects (a row's `repo`, else its plan's project):
 * its title, `what`, `change` and `acceptance`. An unfiled row of a later or closed plan is filed by nobody, so it is
 * left out.
 */
export function basaltRowsReader(tx: SQL) {
  return async (projects: readonly string[]): Promise<{ project: string; text: string }[]> => {
    if (projects.length === 0) return []
    const raw: unknown[] = await tx`
      SELECT r.project || '/' || r.plan AS plan_id, COALESCE(r.head->>'repo', r.project) AS project,
        EXISTS (SELECT 1 FROM factory.planning_filed_rows f WHERE f.project = r.project AND f.row_key = r.key) AS filed,
        concat_ws(E'\\n', r.head->>'title', r.facts->>'what', r.facts->>'change', r.facts->>'acceptance') AS text
      FROM factory.plan_rows r
      WHERE r.open AND COALESCE(r.head->>'repo', r.project) = ANY(${tx.array([...projects], 'TEXT')})
      ORDER BY r.project, r.key`
    const events = ((await tx`SELECT plan_id, kind FROM factory.plan_events ORDER BY id`) as unknown[]).map((one) =>
      PlanEvent.parse(one),
    )
    const later = await readLater(tx)
    return raw
      .map((one) => PlanRowText.parse(one))
      .filter((row) => {
        const status = planStatus(events.filter((event) => event.plan_id === row.plan_id))
        return row.filed || (!later.has(row.plan_id) && status !== 'closed')
      })
      .map(({ project, text }) => ({ project, text }))
  }
}
