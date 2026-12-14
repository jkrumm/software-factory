// Decided: the lines the leads stated on their ships. `issue ship --decided "<choice>. Revert: <how>"` and `--idea "<idea>.
// Why: <evidence>"` store them on the shipped event as given; this read lists them for a repo, so a planning sitting reads
// the choices as one block. A line is data: it is split at its last "Revert:" and never parsed otherwise.

import type { SQL } from 'bun'
import * as z from 'zod'
import { DECIDED_MAX_ENTRIES, type DecidedModel } from '@software-factory/contract'
import { boundedRead } from './bounded.ts'
import { loadProjects } from './project-page.ts'
import { projectOf } from '../kernel/project-of.ts'

const DAY_MS = 24 * 3_600_000
const TIMEOUT_MS = 5_000
const REVERT = 'Revert:'

const Row = z.object({
  issue_id: z.string(),
  title: z.string().nullable(),
  shipped_at: z.date(),
  plan_row: z.string().nullable(),
  filer_plan: z.string().nullable(),
  decided: z.array(z.string()).nullable(),
  idea: z.array(z.string()).nullable(),
})

type Entry = DecidedModel['entries'][number]

/** A decided line as `<choice>. Revert: <how>`, split at the last "Revert:"; a line without a clause, or with no choice before it, stays whole. */
export function splitDecided(text: string): { choice: string | null; revert: string | null } {
  const at = text.lastIndexOf(REVERT)
  if (at < 0) return { choice: null, revert: null }
  const choice = text.slice(0, at).trim().replace(/\.$/, '').trim()
  const revert = text.slice(at + REVERT.length).trim()
  return choice === '' || revert === '' ? { choice: null, revert: null } : { choice, revert }
}

/**
 * The row key of a `filed` event's `filer.plan` (`<project>:<key>`), for a ship no `planning_filed_rows` row of this repo
 * names; another project's plan keeps its `<project>:` so its key is not read as this repo's. The read token gets no key of
 * a work or unknown project's plan.
 */
function filerRow(
  plan: string | null,
  projects: Awaited<ReturnType<typeof loadProjects>>,
  repo: string,
  redact: boolean,
): string | null {
  const at = plan?.indexOf(':') ?? -1
  if (!plan || at < 0) return null
  if (redact && projectOf(projects, plan.slice(0, at))?.work !== false) return null
  return (plan.slice(0, at) === repo ? plan.slice(at + 1) : plan) || null
}

/** One project's stated lines in the window; null when no project has the name (or, for the read token, it is a work project). */
export async function readDecided(
  sql: SQL,
  input: { now: Date; repo: string; days: number; kind: DecidedModel['kind']; offset?: number; redact?: boolean },
): Promise<DecidedModel | null> {
  const projects = await loadProjects(sql)
  const project = projectOf(projects, input.repo)
  if (!project || (input.redact && project.work)) return null
  const to = input.now
  const from = new Date(to.getTime() - input.days * DAY_MS)
  const rows = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const found: unknown[] = await tx`
      SELECT e.issue_id, f.payload->>'title' AS title, e.at AS shipped_at, p.row_key AS plan_row,
        f.payload->'filer'->>'plan' AS filer_plan, e.payload->'decided' AS decided, e.payload->'idea' AS idea
      FROM factory.issue_events e
      JOIN factory.issues i ON i.id = e.issue_id
      JOIN factory.issue_events f ON f.issue_id = e.issue_id AND f.kind = 'filed' AND f.version = 1
      LEFT JOIN factory.planning_filed_rows p ON p.issue_id = e.issue_id AND p.project = ${project.name}
      WHERE e.kind = 'shipped' AND e.result = 'applied' AND e.at >= ${from} AND e.at < ${to}
        AND (e.payload ? 'decided' OR e.payload ? 'idea')
        AND (i.repo = ${project.name} OR i.repo = ${project.repo} OR left(i.repo, length(${project.repo}::text) + 1) = ${project.repo}::text || '/')
      ORDER BY e.at DESC, e.issue_id DESC, e.version DESC`
    return found.map((row) => Row.parse(row))
  })
  const wanted = (kind: 'decided' | 'idea') => input.kind === 'both' || input.kind === kind
  const all: Entry[] = rows.flatMap((row) => {
    const base = {
      issue: row.issue_id,
      title: row.title ?? '',
      shippedAt: row.shipped_at.toISOString(),
      planRow: row.plan_row ?? filerRow(row.filer_plan, projects, project.name, input.redact ?? false),
    }
    return [
      ...(wanted('decided')
        ? (row.decided ?? []).map((text) => ({ ...base, kind: 'decided' as const, text, ...splitDecided(text) }))
        : []),
      ...(wanted('idea')
        ? (row.idea ?? []).map((text) => ({ ...base, kind: 'idea' as const, text, choice: null, revert: null }))
        : []),
    ]
  })
  const offset = input.offset ?? 0
  return {
    at: to.toISOString(),
    repo: project.name,
    days: input.days,
    kind: input.kind,
    total: all.length,
    hidden: Math.max(0, all.length - offset - DECIDED_MAX_ENTRIES),
    entries: all.slice(offset, offset + DECIDED_MAX_ENTRIES),
  }
}
