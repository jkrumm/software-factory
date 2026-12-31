import type { SQL } from 'bun'
import * as z from 'zod'
import { DECISION_CLASSES } from '@software-factory/contract'
import type { Permission, PermissionId, PermissionStore } from '../../domains/checkpoints/permission.ts'
import { projectOf } from '../../kernel/project-of.ts'
import { repoNameOf } from '../../kernel/repo-name.ts'
import { isWorkRepo, loadOpenProjects } from '../../read/work.ts'

const Row = z.object({
  id: z.string(),
  kind: z.enum(['answer', 'hands']),
  project: z.string(),
  class: z.enum(DECISION_CLASSES).nullable(),
  need: z.string().nullable(),
  matter: z.string().nullable(),
  question: z.string(),
  words: z.string(),
  source_id: z.string(),
  given_at: z.coerce.date(),
  filer: z.string(),
  withdrawn_at: z.coerce.date().nullable(),
  withdrawn_filer: z.string().nullable(),
})

function permissionOf(raw: unknown): Permission {
  const row = Row.parse(raw)
  return {
    id: row.id as PermissionId,
    kind: row.kind,
    project: row.project,
    class: row.class,
    need: row.need,
    matter: row.matter,
    question: row.question,
    words: row.words,
    sourceId: row.source_id,
    givenAt: row.given_at,
    filer: row.filer,
    withdrawnAt: row.withdrawn_at,
    withdrawnFiler: row.withdrawn_filer,
  }
}

export function postgresPermissionStore(tx: SQL): PermissionStore {
  return {
    async insert(p) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.permissions (id, kind, project, class, need, matter, question, words, source_id, given_at, filer)
        VALUES (${p.id}, ${p.kind}, ${p.project}, ${p.class}, ${p.need}, ${p.matter}, ${p.question}, ${p.words}, ${p.sourceId},
          ${p.givenAt}, ${p.filer})
        ON CONFLICT (source_id) DO NOTHING
        RETURNING id`
      return rows.length === 1
    },

    async get(id) {
      const [row] = await tx`SELECT * FROM factory.permissions WHERE id = ${id}`
      return row ? permissionOf(row) : null
    },

    async fold(id, sourceId) {
      await tx`
        UPDATE factory.permissions SET folded_sources = array_append(folded_sources, ${sourceId})
        WHERE id = ${id} AND NOT (${sourceId} = ANY(folded_sources))`
    },

    async endedWord(sourceId) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.permissions
        WHERE (source_id = ${sourceId} OR ${sourceId} = ANY(folded_sources)) AND withdrawn_at IS NOT NULL`
      return rows.length > 0
    },

    async list({ project }) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.permissions
        WHERE ${project ?? null}::text IS NULL OR project = ${project ?? null}::text
        ORDER BY given_at DESC, id DESC LIMIT 500`
      return rows.map(permissionOf)
    },

    async openAnswers(project, decisionClass) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.permissions
        WHERE kind = 'answer' AND project = ${project} AND class = ${decisionClass} AND withdrawn_at IS NULL
        ORDER BY given_at DESC, id DESC`
      return rows.map(permissionOf)
    },

    async openHands(need, matters, joinerRepo) {
      if (matters.length === 0) return []
      // seen by who may see the Errand it was given on: the store's rule for another repo's Errand
      const rows: unknown[] = await tx`
        WITH shown AS (
          SELECT name, repo FROM factory.planning_projects
          WHERE source = 'file' AND COALESCE(project->>'work', 'false') <> 'true')
        SELECT * FROM factory.permissions p
        WHERE p.kind = 'hands' AND p.need = ${need} AND p.withdrawn_at IS NULL
          AND p.matter = ANY(${tx.array([...matters], 'TEXT')})
          AND (EXISTS (SELECT 1 FROM shown s WHERE s.name = p.project)
            OR NOT EXISTS (SELECT 1 FROM shown s WHERE s.name = ${joinerRepo}::text OR s.repo = ${joinerRepo}::text
              OR left(${joinerRepo}::text, length(s.repo) + 1) = s.repo || '/'))
        ORDER BY p.given_at DESC, p.id DESC`
      return rows.map(permissionOf)
    },

    async withdraw(id, at, filer) {
      const rows: unknown[] = await tx`
        UPDATE factory.permissions SET withdrawn_at = ${at}, withdrawn_filer = ${filer}
        WHERE id = ${id} AND withdrawn_at IS NULL RETURNING id`
      return rows.length === 1
    },

    async restore(id, since) {
      const rows: unknown[] = await tx`
        UPDATE factory.permissions SET withdrawn_at = NULL, withdrawn_filer = NULL
        WHERE id = ${id} AND withdrawn_at > ${since} RETURNING id`
      return rows.length === 1
    },

    async projectOf(repo) {
      const projects = z
        .array(z.object({ name: z.string(), repo: z.string() }))
        .parse(await tx`SELECT name, repo FROM factory.planning_projects`)
      const name = projectOf(projects, repo)?.name ?? repoNameOf(repo)
      return { name, work: isWorkRepo(repo, await loadOpenProjects(tx)) }
    },

    async errandRepo(errandId) {
      const [row] = await tx`
        SELECT COALESCE(i.repo, e.ask_repo, substring(e.source FROM '^agent:(.+)$')) AS repo
        FROM factory.errands e LEFT JOIN factory.issues i ON i.id = e.issue_id WHERE e.id = ${errandId}`
      return z.object({ repo: z.string().nullable() }).parse(row ?? { repo: null }).repo
    },

    async errandPlan(errandId) {
      const [row] = await tx`SELECT ask_plan AS plan FROM factory.errands WHERE id = ${errandId}`
      return z.object({ plan: z.string().nullable() }).parse(row ?? { plan: null }).plan
    },
  }
}
