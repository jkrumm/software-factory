import { basename } from 'node:path'
import type { SQL } from 'bun'
import { nameFrom } from '../kernel/name.ts'
import { changeTitle, plainText } from './plain.ts'

/** The longest name a row of the roadmap shows on one line. */
const NAME_MAX = 48

/**
 * A plan with no `name:` is shown by its title when that is short, else by the title's first clause, else by its folder (a
 * project's plan.yaml passes its product): a sentence-long title wraps a table row over six lines. The whole title stays the
 * plan's `title`.
 */
export function shortNameOf(title: string, folder: string): string {
  if (title.length <= NAME_MAX) return title
  const head = (title.split(/[:;,(]| - | – /)[0] ?? '').trim()
  if (head.length >= 3 && head.length <= NAME_MAX) return head
  const words = folder.replaceAll(/[-_]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** What a stored plan is called where the roadmap has no entry of it: its `name:`, else a short one. */
export const storedPlanName = (id: string, row?: { name: string | null; title: string | null }): string =>
  row?.name ?? shortNameOf(row?.title ?? id, id.slice(id.indexOf('/') + 1))

/**
 * A change's `short` on a read: the name it was given, else one made from the title now. A caller that hides a title hides
 * this too: pass the words it shows as `title` and no name.
 */
export function shortOf(name: string | null | undefined, title: string, repo?: string | null): string {
  const of = repo ? basename(repo) : undefined
  // a row not yet filed hands its raw `name:`: cleaned here like a stored one, and dropped when no words are left
  const given = name ? nameFrom(name, of) : ''
  if (given) return given
  return nameFrom(plainText(title), of) || nameFrom(title, of)
}

export interface ChangeNames {
  title: string
  short: string
}

/**
 * A change's `title` and `short` from one row: a read that gives both takes them from here, so both have one source.
 * `repo` is required: without it the name keeps a repo prefix that another read of the same change drops.
 */
export const namedChange = (name: string | null | undefined, title: string, repo: string | null): ChangeNames => ({
  title: changeTitle(title),
  short: shortOf(name, title, repo),
})

/** The title and short name of these Issues (`issue_<n>`); an id that is no stored Issue is absent. */
export async function namedChanges(sql: SQL, ids: Iterable<string>): Promise<ReadonlyMap<string, ChangeNames>> {
  const asked = [...new Set([...ids].filter((id) => id.startsWith('issue_')))]
  if (asked.length === 0) return new Map()
  const rows: { id: string; name: string | null; repo: string; title: string }[] = await sql`
    SELECT i.id, i.name, i.repo, COALESCE(i.title, f.payload->>'title', i.id) AS title FROM factory.issues i
    LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    WHERE i.id IN ${sql(asked)}`
  return new Map(rows.map((row) => [row.id, namedChange(row.name, row.title, row.repo)]))
}
