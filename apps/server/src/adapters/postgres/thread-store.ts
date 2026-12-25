import { THREAD_AUTHORS, THREAD_KINDS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { ThreadMessage, ThreadStore } from '../../domains/threads/thread.ts'
import { LOCKS } from './locks.ts'

const Row = z.object({
  n: z.coerce.number().int(),
  id: z.string(),
  product: z.string(),
  plan: z.string().nullable(),
  author: z.enum(THREAD_AUTHORS),
  kind: z.enum(THREAD_KINDS),
  to_n: z.coerce.number().int().nullable(),
  text: z.string(),
  source_sha: z.string().nullable(),
  held_why: z.string().nullable(),
  stored_at: z.date(),
  typed_at: z.date().nullable(),
  taken_at: z.date().nullable(),
  answered_at: z.date().nullable(),
})

function messageOf(raw: unknown): ThreadMessage {
  const row = Row.parse(raw)
  return {
    n: row.n,
    id: row.id,
    product: row.product,
    plan: row.plan,
    author: row.author,
    kind: row.kind,
    to: row.to_n,
    text: row.text,
    sourceSha: row.source_sha,
    heldWhy: row.held_why,
    storedAt: row.stored_at,
    typedAt: row.typed_at,
    takenAt: row.taken_at,
    answeredAt: row.answered_at,
  }
}

const first = (rows: unknown[]): ThreadMessage | null => (rows[0] === undefined ? null : messageOf(rows[0]))

/** The conversations' table on one transaction's connection. */
export function postgresThreadStore(tx: SQL): ThreadStore {
  return {
    async lock(product) {
      await tx`SELECT pg_advisory_xact_lock(${LOCKS.thread}, hashtext(${product}))`
    },

    async byId(id) {
      return first(await tx`SELECT * FROM factory.thread_messages WHERE id = ${id}`)
    },

    async get(n) {
      return first(await tx`SELECT * FROM factory.thread_messages WHERE n = ${n}`)
    },

    async add(m) {
      return first(
        await tx`
          INSERT INTO factory.thread_messages (id, product, plan, author, kind, to_n, text, stored_at)
          VALUES (${m.id}, ${m.product}, ${m.plan}, ${m.author}, ${m.kind}, ${m.to}, ${m.text}, ${m.at})
          ON CONFLICT DO NOTHING
          RETURNING *`,
      )
    },

    async answered(n, at) {
      await tx`UPDATE factory.thread_messages SET answered_at = ${at} WHERE n = ${n} AND answered_at IS NULL`
    },

    async page(product, { before, limit }) {
      const below = before === undefined ? tx`` : tx`AND n < ${before}`
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages WHERE product = ${product} ${below} ORDER BY n DESC LIMIT ${limit}`
      return rows.map(messageOf).reverse()
    },
  }
}
