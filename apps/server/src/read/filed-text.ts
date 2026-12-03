import type { SQL } from 'bun'
import * as z from 'zod'
import type { IssueId } from '../kernel/ids.ts'
import type { FiledText } from '../kernel/row-facts.ts'

const FiledTextRow = z.object({
  issue_id: z.string(),
  kind: z.string(),
  actor: z.string(),
  title: z.string().nullable(),
  text: z.string().nullable(),
})

/** Of these Issues, what each was filed with: its title at filing and the factory's notes, oldest first. */
export async function readFiledTexts(sql: SQL, ids: readonly IssueId[]): Promise<Map<IssueId, FiledText>> {
  const out = new Map<IssueId, { title: string; notes: string[] }>()
  if (ids.length === 0) return out
  const rows: unknown[] = await sql`
    SELECT e.issue_id, e.kind, e.actor, e.payload->>'title' AS title, e.payload->>'text' AS text
    FROM factory.issue_events e
    WHERE e.result = 'applied' AND e.kind IN ('filed', 'noted') AND e.issue_id IN ${sql([...ids])}
    ORDER BY e.issue_id, e.version`
  for (const raw of rows) {
    const row = FiledTextRow.parse(raw)
    const id = row.issue_id as IssueId
    if (row.kind === 'filed') out.set(id, { title: row.title ?? '', notes: [] })
    else if (row.actor === 'factory' && row.text !== null) out.get(id)?.notes.push(row.text)
  }
  return out
}
