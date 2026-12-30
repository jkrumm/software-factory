import type { SQL } from 'bun'
import * as z from 'zod'
import { openQuestion } from './chats.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'

const ChatAsk = z.object({
  thread: z.number(),
  title: z.string().nullable(),
  product: z.string().nullable(),
  n: z.coerce.number(),
  text: z.string(),
  stored_at: z.date(),
})

/** The open chats that ask him in their own words (`read/chats.ts` `openQuestion`), each a matter of Yours. */
export async function readChatAsks(sql: SQL, productsFile: unknown): Promise<z.infer<typeof ChatAsk>[]> {
  const rows: unknown[] = await sql`
    SELECT t.thread, t.title, t.product, q.n, q.text, q.stored_at
    FROM factory.threads t
    JOIN LATERAL (${openQuestion(sql)}) q ON true
    WHERE t.ended_at IS NULL`
  if (rows.length === 0) return []
  const products = productsOf(productsFile, { order: [], of: () => 'Other' }, await loadProjects(sql))
  return rows.map((raw) => {
    const row = ChatAsk.parse(raw)
    return { ...row, product: row.product === null ? null : (products.named(row.product) ?? row.product) }
  })
}
