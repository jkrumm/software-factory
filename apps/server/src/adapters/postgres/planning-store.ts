import type { SQL } from 'bun'
import { isDeepStrictEqual } from 'node:util'
import * as z from 'zod'
import { type Edge, type EdgeEvent, type EdgeSource, foldEdges } from '../../domains/planning/chain.ts'
import { PlanFile } from '../../domains/planning/plan.ts'
import type { PlanningStore } from '../../domains/planning/ports.ts'
import { StoredProjectFile } from '@software-factory/contract/project'
import type { FileError, StoredProject } from '../../domains/planning/sync.ts'
import { type IssueId, issueId } from '../../kernel/ids.ts'

const FileErrorColumn = z.object({ message: z.string(), sha: z.string().nullable() })

const ProjectRow = z.object({
  name: z.string(),
  repo: z.string(),
  source: z.enum(['file', 'local', 'defaults']),
  project: z.unknown(),
  project_sha: z.string().nullable(),
  project_error: z.unknown(),
  project_warnings: z.array(z.string()),
  plan: z.unknown(),
  plan_sha: z.string().nullable(),
  plan_error: z.unknown(),
  plan_warnings: z.array(z.string()),
  branch: z.string().nullable(),
  synced_at: z.date().nullable(),
})

const errorOf = (raw: unknown): FileError | null => (raw == null ? null : FileErrorColumn.parse(raw))

function projectOf(raw: unknown): StoredProject {
  const row = ProjectRow.parse(raw)
  return {
    name: row.name,
    repo: row.repo,
    source: row.source,
    project: StoredProjectFile.parse(row.project),
    projectSha: row.project_sha,
    projectError: errorOf(row.project_error),
    projectWarnings: row.project_warnings,
    plan: row.plan == null ? null : PlanFile.parse(row.plan),
    planSha: row.plan_sha,
    planError: errorOf(row.plan_error),
    planWarnings: row.plan_warnings,
    branch: row.branch,
    syncedAt: row.synced_at,
  }
}

const EdgeRow = z.object({
  issue_id: z.string(),
  after_issue: z.string(),
  satisfied: z.boolean(),
  inferred_by: z.string().nullable(),
})
const FoldedEdgeRow = z.object({
  issue: z.string().transform((id) => idOf(id)),
  target: z.string(),
  kind: z.enum(['after', 'needs', 'follows', 'supersedes']),
  days: z.number().int().nullable(),
  at: z.date(),
  inferredBy: z.string().nullable(),
  heldAt: z.date().nullable(),
  satisfiedAt: z.date().nullable(),
})
const EdgeEventRow = FoldedEdgeRow.extend({
  id: z.string().transform(BigInt),
  op: z.enum(['added', 'removed', 'relaxed', 'broken', 'healed']),
  source: z.union([
    z.templateLiteral(['file:', z.string()]),
    z.enum(['defer', 'verb', 'owner', 'triage', 'queue', 'sweep']),
  ]),
  actor: z.string(),
  reason: z.string().nullable(),
}) satisfies z.ZodType<EdgeEvent>

const edgeKey = (edge: { issue: string; target: string; kind: string }) =>
  JSON.stringify([edge.issue, edge.target, edge.kind])

const legacyEdgeSource = (inferredBy?: string): EdgeSource =>
  inferredBy?.startsWith('triage:') ? 'triage' : inferredBy?.startsWith('queue:') ? 'queue' : 'owner'
const PrioRow = z.object({ issue_id: z.string(), value: z.number().int() })
const ReplanRow = z.object({ issue_id: z.string() })
const ReplanProjectRow = z.object({ project: z.string() })
const VerdictRow = z.object({ verdict: z.string().nullable() })
const FiledRow = z.object({ project: z.string(), row_key: z.string(), issue_id: z.string() })

const idOf = (text: string): IssueId => {
  const n = Number(text.slice('issue_'.length))
  return issueId(n)
}

/** Planning's tables on one transaction's connection. */
export function postgresPlanningStore(tx: SQL): PlanningStore {
  return {
    async projects() {
      const rows: unknown[] = await tx`SELECT * FROM factory.planning_projects ORDER BY name`
      return rows.map(projectOf)
    },

    async saveProject(project) {
      // The stored copy of the parsed files is re-parsed on every read, so what is written is what the schema outputs.
      await tx`
        INSERT INTO factory.planning_projects
          (name, repo, source, project, project_sha, project_error, project_warnings, plan, plan_sha, plan_error, plan_warnings, branch, synced_at)
        VALUES (
          ${project.name}, ${project.repo}, ${project.source}, ${project.project}, ${project.projectSha},
          ${project.projectError}, ${JSON.stringify(project.projectWarnings)}::text::jsonb, ${project.plan}, ${project.planSha}, ${project.planError},
          ${JSON.stringify(project.planWarnings)}::text::jsonb, ${project.branch}, ${project.syncedAt}
        )
        ON CONFLICT (name) DO UPDATE SET
          repo = EXCLUDED.repo, source = EXCLUDED.source, project = EXCLUDED.project,
          project_sha = EXCLUDED.project_sha, project_error = EXCLUDED.project_error, project_warnings = EXCLUDED.project_warnings,
          plan = EXCLUDED.plan,
          plan_sha = EXCLUDED.plan_sha, plan_error = EXCLUDED.plan_error, plan_warnings = EXCLUDED.plan_warnings,
          branch = EXCLUDED.branch, synced_at = EXCLUDED.synced_at`
    },

    async removeProject(name) {
      await tx`DELETE FROM factory.planning_projects WHERE name = ${name}`
    },

    async edges() {
      const rows: unknown[] = await tx`
        SELECT issue_id, after_issue, satisfied_at IS NOT NULL AS satisfied, inferred_by FROM factory.planning_edges`
      return rows.map((raw): Edge => {
        const row = EdgeRow.parse(raw)
        return {
          issue: idOf(row.issue_id),
          after: idOf(row.after_issue),
          satisfied: row.satisfied,
          ...(row.inferred_by ? { inferredBy: row.inferred_by } : {}),
        }
      })
    },

    async edgeEvents(issue) {
      // One snapshot: an older release can boot on this schema and still change planning_edges without a ledger write.
      const where = issue === undefined ? tx`` : tx`WHERE issue_id = ${issue}`
      const rows: { id: string | null }[] = await tx`
        SELECT id::text, issue_id AS issue, target, kind, days, op, source, actor, reason, at,
          inferred_by AS "inferredBy", held_at AS "heldAt", satisfied_at AS "satisfiedAt"
        FROM (
          SELECT id, issue_id, target, kind, days, op, source, actor, reason, at, inferred_by, held_at, satisfied_at
          FROM factory.edge_events ${where}
          UNION ALL
          SELECT NULL, issue_id, after_issue, kind, days, NULL, NULL, NULL, NULL, created_at, inferred_by, held_at, satisfied_at
          FROM factory.planning_edges ${where}
        ) AS history ORDER BY history.id NULLS LAST`
      const events: EdgeEvent[] = []
      const projected = new Map<string, ReturnType<typeof foldEdges>[number]>()
      for (const row of rows) {
        if (row.id !== null) {
          events.push(EdgeEventRow.parse(row))
          continue
        }
        const { at: createdAt, ...edge } = FoldedEdgeRow.parse(row)
        projected.set(edgeKey(edge), { ...edge, createdAt })
      }
      const replayed = new Map(
        foldEdges(events)
          .filter((edge) => !edge.target.includes(':'))
          .map((edge) => [edgeKey(edge), edge]),
      )
      if (!isDeepStrictEqual(projected, replayed)) {
        throw new Error(
          `edge history does not match planning_edges for ${issue ?? 'all Issues'}; reconcile before reading the fold`,
        )
      }
      return events
    },

    async addEdge({ issue, after, at, inferredBy, kind = 'after', days = null, source, actor, reason }) {
      const from = source ?? legacyEdgeSource(inferredBy)
      const rows: unknown[] = await tx`
        WITH added AS (
          INSERT INTO factory.planning_edges (issue_id, after_issue, kind, days, created_at, inferred_by)
          VALUES (${issue}, ${after}, ${kind}, ${days}, ${at}, ${inferredBy ?? null})
          ON CONFLICT DO NOTHING RETURNING *
        )
        INSERT INTO factory.edge_events (issue_id, target, kind, days, op, source, actor, reason, at, inferred_by)
        SELECT issue_id, after_issue, kind, days, 'added', ${from},
          ${actor ?? (from === 'owner' ? 'owner' : 'factory')}, ${reason ?? null}, created_at, inferred_by
        FROM added RETURNING id`
      return rows.length === 1
    },

    async removeEdge({ issue, after, kind = 'after', at, actor, reason }) {
      const rows: unknown[] = await tx`
        WITH removed AS (
          DELETE FROM factory.planning_edges
          WHERE issue_id = ${issue} AND after_issue = ${after} AND kind = ${kind} AND satisfied_at IS NULL RETURNING *
        )
        INSERT INTO factory.edge_events (issue_id, target, kind, days, op, source, actor, reason, at, inferred_by)
        SELECT issue_id, after_issue, kind, days, 'removed', 'verb', ${actor}, ${reason ?? null}, ${at}, inferred_by
        FROM removed RETURNING id`
      return rows.length === 1
    },

    async logEdgeRemoval({ issue, after, kind, reason, at }) {
      const rows: unknown[] = await tx`
        WITH removed AS (
          DELETE FROM factory.planning_edges
          WHERE issue_id = ${issue} AND after_issue = ${after} AND kind = 'after'
            AND satisfied_at IS NULL AND inferred_by IS NOT NULL RETURNING *
        ), archived AS (
          INSERT INTO factory.queue_edge_removals (issue_id, after_issue, inferred_by, added_at, removed_at, kind, reason)
          SELECT issue_id, after_issue, inferred_by, created_at, ${at}, ${kind}, ${reason} FROM removed
          RETURNING issue_id, after_issue, inferred_by, removed_at, reason
        )
        INSERT INTO factory.edge_events (issue_id, target, kind, op, source, actor, reason, at, inferred_by)
        SELECT issue_id, after_issue, 'after', 'removed', 'sweep', 'factory', reason, removed_at, inferred_by
        FROM archived RETURNING id`
      return rows.length === 1
    },

    async markSatisfied(edges, at) {
      for (const edge of edges) {
        await tx`
          WITH satisfied AS (
            UPDATE factory.planning_edges SET satisfied_at = ${at}
            WHERE issue_id = ${edge.issue} AND after_issue = ${edge.after} AND kind = 'after' AND satisfied_at IS NULL
            RETURNING *
          )
          INSERT INTO factory.edge_events
            (issue_id, target, kind, days, op, source, actor, at, inferred_by, held_at, satisfied_at)
          SELECT issue_id, after_issue, kind, days, 'healed', 'queue', 'factory',
            satisfied_at, inferred_by, held_at, satisfied_at FROM satisfied`
      }
    },

    async noteReadiness(at, { ready, held }) {
      if (ready.length > 0) {
        await tx`
          UPDATE factory.planning_edges SET ready_since = ${at}
          WHERE issue_id IN ${tx([...ready])} AND satisfied_at IS NULL AND ready_since IS NULL`
      }
      if (held.length > 0) {
        await tx`
          UPDATE factory.planning_edges SET ready_since = NULL
          WHERE issue_id IN ${tx([...held])} AND satisfied_at IS NULL AND ready_since IS NOT NULL`
      }
    },

    async prios() {
      const rows: unknown[] = await tx`
        SELECT DISTINCT ON (issue_id) issue_id, value FROM factory.planning_prios ORDER BY issue_id, at DESC, id DESC`
      return new Map(
        rows.map((raw) => {
          const row = PrioRow.parse(raw)
          return [idOf(row.issue_id), row.value] as const
        }),
      )
    },

    async recordPrio({ key, issue, value, actor, at }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.planning_prios (key, issue_id, value, actor, at) VALUES (${key}, ${issue}, ${value}, ${actor}, ${at})
        ON CONFLICT (key) DO NOTHING RETURNING id`
      return rows.length === 1
    },

    async filedRows() {
      const rows: unknown[] = await tx`SELECT project, row_key, issue_id FROM factory.planning_filed_rows`
      return new Map(
        rows.map((raw) => {
          const row = FiledRow.parse(raw)
          return [`${row.project}:${row.row_key}`, idOf(row.issue_id)] as const
        }),
      )
    },

    async recordFiledRow({ project, key, issue, at }) {
      await tx`
        INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES (${project}, ${key}, ${issue}, ${at})
        ON CONFLICT (project, row_key) DO NOTHING`
    },

    async openReplan(project) {
      const rows: unknown[] = await tx`
        SELECT r.issue_id FROM factory.replans r JOIN factory.issues i ON i.id = r.issue_id
        WHERE r.project = ${project} AND i.state <> 'closed' ORDER BY r.created_at DESC LIMIT 1`
      const row = rows[0]
      return row === undefined ? null : idOf(ReplanRow.parse(row).issue_id)
    },

    async recordReplan({ issue, project, trigger, ask, at, head }) {
      const held = head ? JSON.stringify({ issues: head.issues, rows: head.rows }) : null
      await tx`
        INSERT INTO factory.replans (issue_id, project, trigger, ask, created_at, head_issue, held)
        VALUES (${issue}, ${project}, ${trigger}, ${ask}, ${at}, ${head?.issue ?? null}, ${held}::text::jsonb)
        ON CONFLICT (issue_id) DO NOTHING`
    },

    async replanOf(issue) {
      const rows: unknown[] = await tx`SELECT project FROM factory.replans WHERE issue_id = ${issue}`
      const row = rows[0]
      return row === undefined ? null : { project: ReplanProjectRow.parse(row).project }
    },

    async specApproved(issue) {
      const rows: unknown[] = await tx`
        SELECT v.verdict
        FROM factory.artifacts a
        JOIN factory.artifact_revisions r
          ON r.artifact_id = a.id AND r.n = (SELECT max(n) FROM factory.artifact_revisions WHERE artifact_id = a.id)
        LEFT JOIN factory.verdicts v ON v.artifact_id = a.id AND v.revision = r.n
        WHERE a.issue_id = ${issue} AND a.kind = 'spec'
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1`
      const row = rows[0]
      if (row === undefined) return false
      const verdict = VerdictRow.parse(row).verdict
      return verdict === 'looks_good' || verdict === 'with_notes'
    },
  }
}
