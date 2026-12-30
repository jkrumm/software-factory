import type { SQL } from 'bun'
import * as z from 'zod'
import { EVERY_OWN_PROJECT } from '../kernel/step-hosts.ts'

/** What a work-repo item says under the read token: the ids, kinds and times stay, the words go. */
export const REDACTED_TITLE = 'Work in a private repository'
export const REDACTED_SUMMARY = 'The text of work in a private repository is not shown here.'
export const REDACTED_REPO = 'private'

/** A project the factory reads from its own `project.yaml`: its repo text is the owner's, not the work account's. */
export interface OpenProject {
  name: string
  repo: string
}

const Project = z.object({ name: z.string(), repo: z.string() })

/** The projects with a committed `project.yaml` of their own that do not say `work: true` (a host-local project is always a work project). */
export async function loadOpenProjects(sql: SQL): Promise<OpenProject[]> {
  const rows: unknown[] = await sql`SELECT name, repo FROM factory.planning_projects
    WHERE source = 'file' AND COALESCE(project->>'work', 'false') <> 'true'`
  return rows.map((raw) => Project.parse(raw))
}

/** `loadOpenProjects` on projects already read: the same rule, a `project.yaml` of its own that does not say `work: true`. */
export function openProjectsOf(
  stored: readonly { name: string; repo: string; source: string; project: { work?: boolean | undefined } }[],
): OpenProject[] {
  return stored
    .filter((p) => p.source === 'file' && p.project.work !== true)
    .map((p) => ({ name: p.name, repo: p.repo }))
}

/** The names a step-host list stands for: itself, and with `*` every open project (`admits`, for the reads that take names). */
export async function admittedNames(sql: SQL, listed: readonly string[]): Promise<readonly string[]> {
  if (!listed.includes(EVERY_OWN_PROJECT)) return listed
  const open = (await loadOpenProjects(sql)).map((p) => p.name)
  return [...new Set([...listed.filter((name) => name !== EVERY_OWN_PROJECT), ...open])]
}

/**
 * Whether a repo is a work repo: it belongs to no project with a `project.yaml` of its own (a project with defaults or a host-local file, a
 * project that says `work: true`, or a repo the factory does not know). Fails closed: text of a repo nobody listed is not shown to the read token. This is
 * the one rule; the SQL in `issues.ts`, `sessions.ts` and the Errand store's cross-repo join says the same thing in a WHERE clause (a literal prefix, no LIKE wildcards) and `work-rule.test.ts` holds them equal.
 */
export function isWorkRepo(repo: string | null, open: readonly OpenProject[]): boolean {
  if (repo === null) return false
  return !open.some((p) => p.name === repo || p.repo === repo || repo.startsWith(`${p.repo}/`))
}
