import { type ThreadAsked, ThreadOption } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { openQuestion } from './chats.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'

const OpenAsk = z.object({
  n: z.coerce.number(),
  text: z.string(),
  options: z.array(ThreadOption).nullable(),
  stored_at: z.date(),
})
const ChatAsk = OpenAsk.extend({
  thread: z.number(),
  title: z.string().nullable(),
  product: z.string().nullable(),
})

/** The question as the Console reads it. */
export const threadAsked = ({ n, text, options, stored_at }: z.infer<typeof OpenAsk>): ThreadAsked => ({
  n,
  text,
  options: options ?? [],
  storedAt: stored_at.toISOString(),
})

/** The open question of one chat, ended or not asking: null. */
export async function readOpenAsk(sql: SQL, thread: number): Promise<ThreadAsked | null> {
  const rows: unknown[] = await sql`
    SELECT q.n, q.text, q.options, q.stored_at FROM factory.threads t
    JOIN LATERAL (${openQuestion(sql)}) q ON true
    WHERE t.thread = ${thread} AND t.ended_at IS NULL`
  return rows[0] === undefined ? null : threadAsked(OpenAsk.parse(rows[0]))
}

/** The open chats that ask him in their own words (`read/chats.ts` `openQuestion`), each a matter of Yours. */
export async function readChatAsks(sql: SQL, productsFile: unknown): Promise<z.infer<typeof ChatAsk>[]> {
  const rows: unknown[] = await sql`
    SELECT t.thread, t.title, t.product, q.n, q.text, q.options, q.stored_at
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
