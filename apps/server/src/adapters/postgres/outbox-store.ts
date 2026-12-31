import { THREAD_AUTHORS, THREAD_KINDS, ThreadOption, ThreadVia } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { OutboxMessage, OutboxStore } from '../../domains/threads/outbox.ts'
import { ASKED_KINDS } from '../../domains/threads/thread.ts'
import { unnamedTitle } from '../../read/unnamed-title.ts'

const N = z.coerce.number().int()

const MessageRow = z.object({
  n: N,
  id: z.string(),
  thread: z.number().int(),
  from_thread: z.number().int().nullable(),
  author: z.enum(THREAD_AUTHORS),
  kind: z.enum(THREAD_KINDS),
  to_n: N.nullable(),
  text: z.string(),
  options: z.array(ThreadOption).nullable(),
  via: ThreadVia.nullable(),
  held_why: z.string().nullable(),
})
const UndecidedRow = MessageRow.extend({
  stuck: z.boolean(),
  title: z.string(),
  read_n: N,
  last_his: N.nullable(),
  risk: z.boolean(),
  spoken: z.array(N).nullable(),
  wrote_at: z.coerce.date().nullable(),
})

const messageOf = (row: z.infer<typeof MessageRow>): OutboxMessage => ({
  n: row.n,
  id: row.id,
  thread: row.thread,
  fromThread: row.from_thread,
  author: row.author,
  kind: row.kind,
  to: row.to_n,
  text: row.text,
  options: row.options,
  via: row.via,
  heldWhy: row.held_why,
})

const Body = z.object({
  key: z.string(),
  from: z.string(),
  title: z.string(),
  body: z.string(),
  notify: z.literal('push'),
  replyTo: z.string(),
  conversation: z.string(),
  chat: z.object({ number: z.number(), message: z.number(), title: z.string(), url: z.string() }),
})
const DueRow = z.object({
  key: z.string(),
  message: N,
  stuck: z.boolean(),
  by_day: z.boolean(),
  body: Body,
  read_n: N,
  answered: z.boolean(),
  held: z.boolean(),
})
const MemoRow = z.object({ id: z.string(), known: z.boolean() })

/** The most messages of his a risk looks through for the newest he spoke: one Iris does not know drops out once asked. */
const SPOKEN_MAX = 20

/** The most messages one pass decides on: the next one takes the rest. */
const PASS_MAX = 200

export function postgresOutboxStore(tx: SQL): OutboxStore {
  return {
    async undecided({ since, until }) {
      const his = tx([...ASKED_KINDS])
      const rows: unknown[] = await tx`
        SELECT m.n, m.id, m.thread, m.from_thread, m.author, m.kind, m.to_n, m.text, m.options, m.via, m.held_why,
          m.kind IN ${his} AS stuck, t.read_n,
          COALESCE(t.title, (
            SELECT ${unnamedTitle(tx, tx`f.text`)}
            FROM factory.thread_messages f WHERE f.thread = m.thread ORDER BY f.n LIMIT 1), '') AS title,
          (SELECT max(h.n) FROM factory.thread_messages h
            WHERE h.thread = m.thread AND h.n < m.n AND h.author = 'owner' AND h.kind IN ${his}) AS last_his,
          m.tell IS NOT NULL AS risk,
          CASE WHEN m.tell IS NOT NULL THEN ARRAY(
            SELECT h.n::text FROM factory.thread_messages h
            WHERE h.thread = m.thread AND h.author = 'owner' AND h.kind = 'message'
              AND NOT EXISTS (
                SELECT 1 FROM factory.thread_memos k WHERE k.id = COALESCE(h.via->>'memo', h.id) AND NOT k.known)
            ORDER BY h.n DESC LIMIT ${SPOKEN_MAX}) END AS spoken,
          CASE WHEN m.tell IS NOT NULL THEN (
            SELECT max(h.stored_at) FROM factory.thread_messages h
            WHERE h.thread = m.thread AND h.author = 'owner' AND h.kind IN ${his}) END AS wrote_at
        FROM factory.thread_messages m JOIN factory.threads t ON t.thread = m.thread
        WHERE m.stored_at >= ${since} AND m.stored_at <= ${until}
          AND (m.kind IN ('answer', 'question') OR m.tell IS NOT NULL
            OR (m.kind IN ${his} AND m.author = 'owner' AND m.held_why IS NOT NULL AND m.answered_at IS NULL))
          AND NOT EXISTS (SELECT 1 FROM factory.thread_outbox o WHERE o.message = m.n)
        ORDER BY m.n LIMIT ${PASS_MAX}`
      return rows.map((raw) => {
        const row = UndecidedRow.parse(raw)
        return {
          message: messageOf(row),
          stuck: row.stuck,
          title: row.title,
          readN: row.read_n,
          lastHis: row.last_his,
          risk: row.risk ? { spoken: row.spoken ?? [], wroteAt: row.wrote_at } : null,
        }
      })
    },

    async messages(ns) {
      if (ns.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT n, id, thread, from_thread, author, kind, to_n, text, options, via, held_why
        FROM factory.thread_messages WHERE n IN ${tx([...ns])}`
      return rows.map((raw) => messageOf(MessageRow.parse(raw)))
    },

    async memos(ids) {
      if (ids.length === 0) return new Map()
      const rows: unknown[] = await tx`SELECT id, known FROM factory.thread_memos WHERE id IN ${tx([...ids])}`
      return new Map(rows.map((raw) => MemoRow.parse(raw)).map((row) => [row.id, row.known]))
    },

    async keepMemo({ id, known, at }) {
      await tx`
        INSERT INTO factory.thread_memos (id, known, asked_at) VALUES (${id}, ${known}, ${at})
        ON CONFLICT (id) DO NOTHING`
    },

    async put(rows, at) {
      for (const row of rows) {
        await tx`
          INSERT INTO factory.thread_outbox (key, message, stuck, by_day, body, stored_at, due_at, outcome, settled_at)
          SELECT ${row.key}, m.n, ${row.stuck}, ${row.byDay}, ${row.body}::jsonb, ${at}, ${row.dueAt}, ${row.outcome},
            ${row.outcome === null ? null : at}
          FROM factory.thread_messages m WHERE m.n = ${row.n}
          ON CONFLICT (key) DO NOTHING`
      }
    },

    async due(at) {
      const rows: unknown[] = await tx`
        SELECT o.key, o.message, o.stuck, o.by_day, o.body, t.read_n, m.answered_at IS NOT NULL AS answered,
          m.held_why IS NOT NULL AS held
        FROM factory.thread_outbox o
        JOIN factory.thread_messages m ON m.n = o.message
        JOIN factory.threads t ON t.thread = m.thread
        WHERE o.outcome IS NULL AND o.due_at <= ${at}
        ORDER BY o.message`
      return rows.map((raw) => {
        const { message, read_n, by_day, ...row } = DueRow.parse(raw)
        return { ...row, n: message, readN: read_n, byDay: by_day }
      })
    },

    async settle(key, { outcome, conversationId, at }) {
      await tx`
        UPDATE factory.thread_outbox SET outcome = ${outcome}, conversation_id = ${conversationId}, settled_at = ${at}
        WHERE key = ${key} AND outcome IS NULL`
    },
  }
}
