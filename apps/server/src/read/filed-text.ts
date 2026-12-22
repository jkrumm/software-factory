import type { SQL } from 'bun'
import * as z from 'zod'
import { isPlanActor } from '../kernel/events.ts'
import type { IssueId } from '../kernel/ids.ts'
import type { FiledText } from '../kernel/row-facts.ts'

const FiledTextRow = z.object({
  issue_id: z.string(),
  kind: z.string(),
  actor: z.string(),
  title: z.string().nullable(),
  text: z.string().nullable(),
})

/** Of these Issues, what each was filed with: its title and the factory's facts notes, oldest first, a plan commit's amends included. */
export async function readFiledTexts(
  sql: SQL,
  all: readonly IssueId[],
  /** the title each Issue's row has now: an Issue filed under that very title is no reused key (`reusesKey`), so its notes are not read */
  titles?: ReadonlyMap<IssueId, string>,
): Promise<Map<IssueId, FiledText>> {
  const out = new Map<IssueId, { title: string; notes: string[] }>()
  let ids = all
  if (titles && ids.length > 0) {
    const named: { id: string; title: string | null }[] =
      await sql`SELECT id, title FROM factory.issues WHERE id IN ${sql([...ids])}`
    for (const { id, title } of named)
      if (title !== null && titles.get(id as IssueId) === title) out.set(id as IssueId, { title, notes: [] })
    ids = ids.filter((id) => !out.has(id))
  }
  if (ids.length === 0) return out
  const rows: unknown[] = await sql`
    SELECT e.issue_id, e.kind, e.actor, e.payload->>'title' AS title, 
      CASE WHEN e.kind = 'amended' THEN e.payload->>'planNote' ELSE e.payload->>'text' END AS text
    FROM factory.issue_events e
    WHERE e.result = 'applied' AND e.kind IN ('filed', 'noted', 'amended') AND e.issue_id IN ${sql([...ids])}
    ORDER BY e.issue_id, e.version`
  for (const raw of rows) {
    const row = FiledTextRow.parse(raw)
    const id = row.issue_id as IssueId
    if (row.kind === 'filed') out.set(id, { title: row.title ?? '', notes: [] })
    else if (row.kind === 'noted') {
      if (row.actor === 'factory' && row.text !== null) out.get(id)?.notes.push(row.text)
    } else if (isPlanActor(row.actor)) {
      // a plan commit's amend: the title and the facts the row has since given the Issue
      const filed = out.get(id)
      if (!filed) continue
      if (row.title !== null) filed.title = row.title
      if (row.text !== null) filed.notes.push(row.text)
    }
  }
  return out
}
