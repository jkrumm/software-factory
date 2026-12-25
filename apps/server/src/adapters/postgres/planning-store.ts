import type { SQL } from 'bun'
import { isDeepStrictEqual } from 'node:util'
import * as z from 'zod'
import { GateOption } from '@software-factory/contract'
import { type Edge, type EdgeEvent, type EdgeSource, foldEdges } from '../../domains/planning/chain.ts'
import { PlanFile } from '../../domains/planning/plan.ts'
import {
  GATE_ANSWERERS,
  GATE_KINDS,
  PLAN_EVENT_KINDS,
  type PlanningGate,
  type PlanRowRecord,
} from '../../domains/planning/plan-tables.ts'
import type { PlanningStore } from '../../domains/planning/ports.ts'
import { StoredProjectFile } from '@software-factory/contract/project'
import type { FileError, StoredProject } from '../../domains/planning/sync.ts'
import { type IssueId, issueId } from '../../kernel/ids.ts'
import { whileUnchanged } from './unchanged.ts'
import { SPEC_APPROVED_SQL } from '../../kernel/spec-approval.ts'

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
  kind: z.enum(['after', 'needs', 'follows', 'supersedes']),
  days: z.number().int().nullable(),
  held_at: z.date().nullable(),
  satisfied_at: z.date().nullable(),
  broken_by: z.string().nullable(),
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
    z.enum(['defer', 'verb', 'owner', 'triage', 'queue', 'sweep', 'signal']),
  ]),
  actor: z.string(),
  reason: z.string().nullable(),
}) satisfies z.ZodType<EdgeEvent>

const PendingEdgeRow = EdgeEventRow.pick({
  issue: true,
  target: true,
  kind: true,
  days: true,
  source: true,
  reason: true,
})

const edgeKey = (edge: { issue: string; target: string; kind: string }) =>
  JSON.stringify([edge.issue, edge.target, edge.kind])

const legacyEdgeSource = (inferredBy?: string): EdgeSource =>
  inferredBy?.startsWith('triage:') ? 'triage' : inferredBy?.startsWith('queue:') ? 'queue' : 'owner'
const PrioRow = z.object({ issue_id: z.string(), value: z.number().int() })
const ReplanRow = z.object({ issue_id: z.string() })
const ReplanProjectRow = z.object({ project: z.string() })
const FiledRow = z.object({ project: z.string(), row_key: z.string(), issue_id: z.string() })
const IssuePlanRow = z.object({ issue_id: z.string(), plan: z.string() })

const PlanRow = z.object({
  id: z.string(),
  project: z.string(),
  plan: z.string(),
  product: z.string().nullable(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  about: z.array(z.string()).nullable(),
  outcome: z.string().nullable(),
  appetite: z.unknown(),
  decided: z.unknown(),
  chunks: z.unknown(),
  later: z.unknown(),
  documents: z.array(z.string()).nullable(),
  blob: z.string(),
  commit: z.string(),
  parse_error: z.string().nullable(),
  synced_at: z.date(),
})
const InitiativeRow = z.object({
  id: z.string(),
  project: z.string(),
  slug: z.string(),
  name: z.string().nullable(),
  outcome: z.string().nullable(),
  window: z.unknown(),
  plans: z.array(z.string()).nullable(),
  blob: z.string(),
  commit: z.string(),
  parse_error: z.string().nullable(),
  synced_at: z.date(),
})
const PlanEventRow = z.object({
  id: z.string().transform(BigInt),
  plan_id: z.string(),
  kind: z.enum(PLAN_EVENT_KINDS),
  above: z.string().nullable(),
  actor: z.string(),
  reason: z.string().nullable(),
  at: z.date(),
})
const PlanRowsRow = z.object({
  project: z.string(),
  key: z.string(),
  plan: z.string(),
  path: z.string(),
  open: z.boolean(),
  blob: z.string(),
  commit: z.string(),
  head: z.unknown(),
  facts: z.unknown(),
  paths: z.array(z.string()),
  parse_error: z.string().nullable(),
  synced_at: z.date(),
})
const GateRow = z.object({
  id: z.coerce.number().int(),
  issue_id: z.string(),
  kind: z.enum(GATE_KINDS),
  ref: z.string(),
  default_answer: z.string().nullable(),
  answers: z.array(GateOption).nullable(),
  due: z.date().nullable(),
  source: z.string(),
  created_at: z.date(),
  checked_at: z.date().nullable(),
  passed_at: z.date().nullable(),
  defaulted_at: z.date().nullable(),
  outcome: z.string().nullable(),
  answered_at: z.date().nullable(),
  answered_by: z.enum(GATE_ANSWERERS).nullable(),
  note: z.string().nullable(),
})

const jsonOf = (value: unknown): string | null => (value == null ? null : JSON.stringify(value))

const idOf = (text: string): IssueId => {
  const n = Number(text.slice('issue_'.length))
  return issueId(n)
}

async function planRowsOf(tx: SQL, project?: string, plan?: string): Promise<PlanRowRecord[]> {
  const rows: unknown[] = await tx`
      SELECT * FROM factory.plan_rows
      WHERE ${project === undefined ? tx`true` : tx`project = ${project}`}
        AND ${plan === undefined ? tx`true` : tx`plan = ${plan}`} ORDER BY project, key`
  return rows.map((raw) => {
    const { parse_error, synced_at, ...row } = PlanRowsRow.parse(raw)
    return { ...row, parseError: parse_error, syncedAt: synced_at }
  })
}

const everyPlanRow = whileUnchanged('factory.plan_rows', (tx) => planRowsOf(tx))

const everyProject = whileUnchanged('factory.planning_projects', async (tx) => {
  const rows: unknown[] = await tx`SELECT * FROM factory.planning_projects ORDER BY name`
  return rows.map(projectOf)
})

/** Planning's tables on one transaction's connection. */
export function postgresPlanningStore(tx: SQL): PlanningStore {
  return {
    async projects() {
      return everyProject(tx)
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
          branch = EXCLUDED.branch, synced_at = EXCLUDED.synced_at
        WHERE (planning_projects.repo, planning_projects.source, planning_projects.project, planning_projects.project_sha,
            planning_projects.project_error, planning_projects.project_warnings, planning_projects.plan, planning_projects.plan_sha,
            planning_projects.plan_error, planning_projects.plan_warnings, planning_projects.branch)
          IS DISTINCT FROM (EXCLUDED.repo, EXCLUDED.source, EXCLUDED.project, EXCLUDED.project_sha, EXCLUDED.project_error,
            EXCLUDED.project_warnings, EXCLUDED.plan, EXCLUDED.plan_sha, EXCLUDED.plan_error, EXCLUDED.plan_warnings, EXCLUDED.branch)
          OR planning_projects.synced_at IS NULL OR planning_projects.synced_at <= EXCLUDED.synced_at - interval '1 minute'`
    },

    async addPlanLanding({ plan, key, session, at }) {
      await tx`
        INSERT INTO factory.plan_landings (plan, key, session, at) VALUES (${plan}, ${key}, ${session}, ${at})`
    },

    async removeProject(name) {
      // the folder's plans and rows are a copy of the repo: they go with the project and are read again when it returns
      await tx`DELETE FROM factory.plan_rows WHERE project = ${name}`
      await tx`DELETE FROM factory.plans WHERE project = ${name}`
      await tx`DELETE FROM factory.initiatives WHERE project = ${name}`
      await tx`DELETE FROM factory.planning_projects WHERE name = ${name}`
    },

    async edges() {
      const rows: unknown[] = await tx`
        SELECT e.issue_id, e.after_issue, e.satisfied_at IS NOT NULL AS satisfied, e.inferred_by, e.kind, e.days, e.held_at, e.satisfied_at,
          CASE WHEN e.held_at IS NULL THEN NULL ELSE (
            SELECT b.reason FROM factory.edge_events b
            WHERE b.issue_id = e.issue_id AND b.target = e.after_issue AND b.kind = e.kind AND b.op = 'broken'
            ORDER BY b.id DESC LIMIT 1
          ) END AS broken_by
        FROM factory.planning_edges e`
      return rows.map((raw): Edge => {
        const row = EdgeRow.parse(raw)
        return {
          issue: idOf(row.issue_id),
          after: idOf(row.after_issue),
          satisfied: row.satisfied,
          ...(row.inferred_by ? { inferredBy: row.inferred_by } : {}),
          ...(row.kind === 'after' ? {} : { kind: row.kind }),
          ...(row.days === null ? {} : { days: row.days }),
          ...(row.held_at ? { heldAt: row.held_at, brokenBy: row.broken_by } : {}),
          ...(row.satisfied_at ? { satisfiedAt: row.satisfied_at } : {}),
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

    async addEdge({ issue, after, at, inferredBy, kind = 'after', days = null, source, actor, reason, rearm }) {
      const from = source ?? legacyEdgeSource(inferredBy)
      const rows: unknown[] = await tx`
        WITH added AS (
          INSERT INTO factory.planning_edges (issue_id, after_issue, kind, days, created_at, inferred_by)
          VALUES (${issue}, ${after}, ${kind}, ${days}, ${at}, ${inferredBy ?? null})
          ${
            rearm
              ? tx`ON CONFLICT (issue_id, after_issue, kind) DO UPDATE SET days = EXCLUDED.days, created_at = EXCLUDED.created_at,
                  inferred_by = EXCLUDED.inferred_by, satisfied_at = NULL, held_at = NULL, ready_since = NULL
                  WHERE planning_edges.satisfied_at IS NOT NULL`
              : tx`ON CONFLICT DO NOTHING`
          } RETURNING *
        )
        INSERT INTO factory.edge_events (issue_id, target, kind, days, op, source, actor, reason, at, inferred_by)
        SELECT issue_id, after_issue, kind, days, 'added', ${from},
          ${actor ?? (from === 'owner' ? 'owner' : 'factory')}, ${reason ?? null}, created_at, inferred_by
        FROM added RETURNING id`
      return rows.length === 1
    },

    async pendingEdges() {
      const rows: unknown[] = await tx`
        SELECT issue_id AS issue, target, kind, days, source, reason FROM (
          SELECT DISTINCT ON (issue_id, target, kind) issue_id, target, kind, days, op, source, reason
          FROM factory.edge_events WHERE position(':' in target) > 0
          ORDER BY issue_id, target, kind, id DESC
        ) AS last WHERE op = 'added' ORDER BY issue, target, kind`
      return rows.map((raw) => PendingEdgeRow.parse(raw))
    },

    async recordPendingEdge({ issue, target, kind, days, source, reason, op, actor, at }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.edge_events (issue_id, target, kind, days, op, source, actor, reason, at)
        SELECT ${issue}, ${target}, ${kind}, ${days}, ${op}, ${source}, ${actor}, ${reason}, ${at}
        WHERE coalesce((
          SELECT e.op FROM factory.edge_events e
          WHERE e.issue_id = ${issue} AND e.target = ${target} AND e.kind = ${kind} ORDER BY e.id DESC LIMIT 1
        ), 'removed') <> ${op}
        RETURNING id`
      return rows.length === 1
    },

    async relaxEdge({ issue, after, at, actor, reason }) {
      // The event names the old kind; `foldEdges` rebuilds the `after` edge from it.
      const rows: unknown[] = await tx`
        WITH relaxed AS (
          DELETE FROM factory.planning_edges
          WHERE issue_id = ${issue} AND after_issue = ${after} AND kind = 'needs' AND satisfied_at IS NULL RETURNING *
        ), kept AS (
          INSERT INTO factory.planning_edges (issue_id, after_issue, kind, days, created_at, inferred_by, ready_since)
          SELECT issue_id, after_issue, 'after', days, created_at, inferred_by, ready_since FROM relaxed
          ON CONFLICT DO NOTHING
        )
        INSERT INTO factory.edge_events (issue_id, target, kind, days, op, source, actor, reason, at, inferred_by)
        SELECT issue_id, after_issue, 'needs', days, 'relaxed', 'verb', ${actor}, ${reason ?? null}, ${at}, inferred_by
        FROM relaxed RETURNING id`
      return rows.length === 1
    },

    async removeEdge({ issue, after, kind = 'after', at, actor, reason, source = 'verb' }) {
      const rows: unknown[] = await tx`
        WITH removed AS (
          DELETE FROM factory.planning_edges
          WHERE issue_id = ${issue} AND after_issue = ${after} AND kind = ${kind} AND satisfied_at IS NULL RETURNING *
        )
        INSERT INTO factory.edge_events (issue_id, target, kind, days, op, source, actor, reason, at, inferred_by)
        SELECT issue_id, after_issue, kind, days, 'removed', ${source}, ${actor}, ${reason ?? null}, ${at}, inferred_by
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
            WHERE issue_id = ${edge.issue} AND after_issue = ${edge.after} AND kind = ${edge.kind ?? 'after'} AND satisfied_at IS NULL
            RETURNING *
          )
          INSERT INTO factory.edge_events
            (issue_id, target, kind, days, op, source, actor, at, inferred_by, held_at, satisfied_at)
          SELECT issue_id, after_issue, kind, days, 'healed', 'queue', 'factory',
            satisfied_at, inferred_by, held_at, satisfied_at FROM satisfied`
      }
    },

    async markBroken(edge, reason, at) {
      const rows: unknown[] = await tx`
        WITH broken AS (
          UPDATE factory.planning_edges SET held_at = ${at}
          WHERE issue_id = ${edge.issue} AND after_issue = ${edge.after} AND kind = ${edge.kind ?? 'needs'}
            AND satisfied_at IS NULL AND held_at IS NULL
          RETURNING *
        )
        INSERT INTO factory.edge_events
          (issue_id, target, kind, days, op, source, actor, reason, at, inferred_by, held_at, satisfied_at)
        SELECT issue_id, after_issue, kind, days, 'broken', 'queue', 'factory', ${reason}, held_at, inferred_by, held_at, satisfied_at
        FROM broken RETURNING id`
      return rows.length === 1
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

    async recordFiledRow({ project, key, issue, at, plan }) {
      await tx`
        INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan)
        VALUES (${project}, ${key}, ${issue}, ${at}, ${plan ?? null})
        ON CONFLICT (project, row_key) DO NOTHING`
    },

    async moveFiledRow({ from, to, at }) {
      await tx`UPDATE factory.planning_filed_rows SET issue_id = ${to}, filed_at = ${at} WHERE issue_id = ${from}`
    },

    async plans(project) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.plans WHERE ${project === undefined ? tx`true` : tx`project = ${project}`} ORDER BY id`
      return rows.map((raw) => {
        const { parse_error, synced_at, ...row } = PlanRow.parse(raw)
        return { ...row, parseError: parse_error, syncedAt: synced_at }
      })
    },

    async savePlan(plan) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.plans (id, project, plan, product, title, name, about, outcome, appetite, decided, chunks, later, documents, blob, commit, parse_error, synced_at)
        VALUES (${plan.id}, ${plan.project}, ${plan.plan}, ${plan.product}, ${plan.title}, ${plan.name}, ${jsonOf(plan.about)}::text::jsonb, ${plan.outcome}, ${jsonOf(plan.appetite)}::text::jsonb, ${jsonOf(plan.decided)}::text::jsonb,
          ${jsonOf(plan.chunks)}::text::jsonb, ${jsonOf(plan.later)}::text::jsonb, ${jsonOf(plan.documents)}::text::jsonb, ${plan.blob}, ${plan.commit}, ${plan.parseError}, ${plan.syncedAt})
        ON CONFLICT (id) DO UPDATE SET
          product = EXCLUDED.product, title = EXCLUDED.title, name = EXCLUDED.name, about = EXCLUDED.about, outcome = EXCLUDED.outcome, appetite = EXCLUDED.appetite, decided = EXCLUDED.decided, chunks = EXCLUDED.chunks, later = EXCLUDED.later,
          documents = EXCLUDED.documents, blob = EXCLUDED.blob, commit = EXCLUDED.commit, parse_error = EXCLUDED.parse_error, synced_at = EXCLUDED.synced_at
        WHERE (factory.plans.blob, factory.plans.parse_error, factory.plans.title, factory.plans.name, factory.plans.about,
          factory.plans.outcome, factory.plans.later, factory.plans.documents) IS DISTINCT FROM
          (EXCLUDED.blob, EXCLUDED.parse_error, EXCLUDED.title, EXCLUDED.name, EXCLUDED.about, EXCLUDED.outcome, EXCLUDED.later, EXCLUDED.documents)
        RETURNING id`
      return rows.length === 1
    },

    async removePlan(id) {
      await tx`DELETE FROM factory.plans WHERE id = ${id}`
    },

    async initiatives(project) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.initiatives WHERE ${project === undefined ? tx`true` : tx`project = ${project}`} ORDER BY id`
      return rows.map((raw) => {
        const { parse_error, synced_at, ...row } = InitiativeRow.parse(raw)
        return { ...row, parseError: parse_error, syncedAt: synced_at }
      })
    },

    async saveInitiative(one) {
      const plans = one.plans === null ? null : tx.array(one.plans, 'TEXT')
      const rows: unknown[] = await tx`
        INSERT INTO factory.initiatives (id, project, slug, name, outcome, "window", plans, blob, commit, parse_error, synced_at)
        VALUES (${one.id}, ${one.project}, ${one.slug}, ${one.name}, ${one.outcome}, ${jsonOf(one.window)}::text::jsonb, ${plans},
          ${one.blob}, ${one.commit}, ${one.parseError}, ${one.syncedAt})
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name, outcome = EXCLUDED.outcome, "window" = EXCLUDED."window", plans = EXCLUDED.plans,
          blob = EXCLUDED.blob, commit = EXCLUDED.commit, parse_error = EXCLUDED.parse_error, synced_at = EXCLUDED.synced_at
        WHERE (factory.initiatives.name, factory.initiatives.outcome, factory.initiatives."window", factory.initiatives.plans,
          factory.initiatives.blob, factory.initiatives.parse_error) IS DISTINCT FROM
          (EXCLUDED.name, EXCLUDED.outcome, EXCLUDED."window", EXCLUDED.plans, EXCLUDED.blob, EXCLUDED.parse_error)
        RETURNING id`
      return rows.length === 1
    },

    async removeInitiative(id) {
      await tx`DELETE FROM factory.initiatives WHERE id = ${id}`
    },

    async planEvents(plan) {
      const rows: unknown[] = await tx`
        SELECT id::text, plan_id, kind, above, actor, reason, at FROM factory.plan_events
        WHERE ${plan === undefined ? tx`true` : tx`plan_id = ${plan}`} ORDER BY id`
      return rows.map((raw) => {
        const { plan_id, ...row } = PlanEventRow.parse(raw)
        return { ...row, plan: plan_id }
      })
    },

    async issuePlans() {
      const rows: unknown[] = await tx`
        SELECT i.id AS issue_id, coalesce(i.plan, f.plan, r.project || '/' || r.plan) AS plan
        FROM factory.issues i
        LEFT JOIN factory.planning_filed_rows f ON f.issue_id = i.id
        LEFT JOIN factory.plan_rows r ON r.project = f.project AND r.key = f.row_key AND r.plan <> ''
        WHERE i.state <> 'closed' AND coalesce(i.plan, f.plan, r.plan) IS NOT NULL
        ORDER BY i.id`
      return new Map(
        rows.map((raw) => {
          const row = IssuePlanRow.parse(raw)
          return [idOf(row.issue_id), row.plan] as const
        }),
      )
    },

    async appendPlanEvent({ plan, kind, above, actor, reason, at }) {
      await tx`
        INSERT INTO factory.plan_events (plan_id, kind, above, actor, reason, at)
        VALUES (${plan}, ${kind}, ${above}, ${actor}, ${reason}, ${at})`
    },

    async planRows(project, plan) {
      return project === undefined && plan === undefined ? everyPlanRow(tx) : planRowsOf(tx, project, plan)
    },

    async savePlanRow(row) {
      const written: unknown[] = await tx`
        INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, paths, parse_error, synced_at)
        VALUES (${row.project}, ${row.key}, ${row.plan}, ${row.path}, ${row.open}, ${row.blob}, ${row.commit},
          ${jsonOf(row.head)}::text::jsonb, ${jsonOf(row.facts)}::text::jsonb, ${tx.array(row.paths, 'TEXT')}, ${row.parseError}, ${row.syncedAt})
        ON CONFLICT (project, key) DO UPDATE SET
          plan = EXCLUDED.plan, path = EXCLUDED.path, open = EXCLUDED.open, blob = EXCLUDED.blob, commit = EXCLUDED.commit,
          head = EXCLUDED.head, facts = EXCLUDED.facts, paths = EXCLUDED.paths, parse_error = EXCLUDED.parse_error,
          synced_at = EXCLUDED.synced_at
        WHERE (factory.plan_rows.blob, factory.plan_rows.open, factory.plan_rows.plan, factory.plan_rows.path, factory.plan_rows.parse_error)
          IS DISTINCT FROM (EXCLUDED.blob, EXCLUDED.open, EXCLUDED.plan, EXCLUDED.path, EXCLUDED.parse_error)
        RETURNING key`
      return written.length === 1
    },

    async removePlanRow({ project, key }) {
      await tx`DELETE FROM factory.plan_rows WHERE project = ${project} AND key = ${key}`
    },

    async gates(issue) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.planning_gates
        WHERE ${issue === undefined ? tx`true` : tx`issue_id = ${issue}`} ORDER BY issue_id, kind, ref`
      return rows.map((raw): PlanningGate => {
        const row = GateRow.parse(raw)
        return {
          id: row.id,
          issue: row.issue_id,
          kind: row.kind,
          ref: row.ref,
          defaultAnswer: row.default_answer,
          ...(row.answers === null ? {} : { answers: row.answers }),
          due: row.due,
          source: row.source,
          createdAt: row.created_at,
          checkedAt: row.checked_at,
          passedAt: row.passed_at,
          defaultedAt: row.defaulted_at,
          ...(row.outcome === null ? {} : { outcome: row.outcome }),
          ...(row.answered_at === null ? {} : { answeredAt: row.answered_at }),
          ...(row.answered_by === null ? {} : { answeredBy: row.answered_by }),
          ...(row.note === null ? {} : { note: row.note }),
        }
      })
    },

    async saveGate({ issue, kind, ref, defaultAnswer, due, source, createdAt, rearm, answers }) {
      const offered = answers?.length ? JSON.stringify(answers) : null
      const rows: unknown[] = await tx`
        INSERT INTO factory.planning_gates (issue_id, kind, ref, default_answer, due, source, created_at, answers)
        VALUES (${issue}, ${kind}, ${ref}, ${defaultAnswer}, ${due}, ${source}, ${createdAt}, ${offered}::text::jsonb)
        ${
          rearm
            ? tx`ON CONFLICT (issue_id, kind, ref) DO UPDATE SET source = EXCLUDED.source, created_at = EXCLUDED.created_at,
                checked_at = NULL, passed_at = NULL, outcome = NULL, answered_at = NULL, answered_by = NULL, note = NULL`
            : kind === 'owner'
              ? tx`ON CONFLICT (issue_id, kind, ref) DO UPDATE SET default_answer = EXCLUDED.default_answer,
                  due = EXCLUDED.due, answers = EXCLUDED.answers`
              : tx`ON CONFLICT DO NOTHING`
        } RETURNING issue_id`
      return rows.length === 1
    },

    async answerGate({ id, answer, note, by, at }) {
      const rows: unknown[] = await tx`
        UPDATE factory.planning_gates SET
          outcome = ${answer}, note = ${note}, answered_by = ${by}, answered_at = ${at}, passed_at = COALESCE(passed_at, ${at})
        WHERE id = ${id} AND kind = 'owner'
          AND (answered_by IS NULL OR answered_by = 'factory' OR (answered_by = 'orchestrator' AND ${by} = 'owner'))
        RETURNING id`
      return rows.length === 1
    },

    async defaultGate({ id, at }) {
      const rows: unknown[] = await tx`
        UPDATE factory.planning_gates SET
          outcome = default_answer, answered_by = 'factory', answered_at = ${at}, passed_at = ${at}, defaulted_at = ${at}, checked_at = ${at}
        WHERE id = ${id} AND kind = 'owner' AND passed_at IS NULL AND default_answer IS NOT NULL
        RETURNING id`
      return rows.length === 1
    },

    async removeGate({ issue, kind, ref }) {
      const rows: unknown[] = await tx`
        DELETE FROM factory.planning_gates WHERE issue_id = ${issue} AND kind = ${kind} AND ref = ${ref} RETURNING issue_id`
      return rows.length === 1
    },

    async markGate({ issue, kind, ref, checkedAt, passedAt, defaultedAt, outcome }) {
      const rows: unknown[] = await tx`
        UPDATE factory.planning_gates SET
          checked_at = COALESCE(${checkedAt ?? null}, checked_at), passed_at = COALESCE(${passedAt ?? null}, passed_at),
          defaulted_at = COALESCE(${defaultedAt ?? null}, defaulted_at), outcome = COALESCE(${outcome ?? null}, outcome)
        WHERE issue_id = ${issue} AND kind = ${kind} AND ref = ${ref} RETURNING issue_id`
      return rows.length === 1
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
        SELECT 1 FROM factory.issues i WHERE i.id = ${issue} AND ${tx.unsafe(SPEC_APPROVED_SQL)}`
      return rows.length === 1
    },
  }
}
