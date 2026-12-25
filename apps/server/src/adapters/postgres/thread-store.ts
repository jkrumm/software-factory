import { THREAD_AUTHORS, THREAD_KINDS, THREAD_TITLE_CUT } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { ReadThreadAct, Thread, ThreadMarks, ThreadMessage, ThreadStore } from '../../domains/threads/thread.ts'
import { LOCKS } from './locks.ts'

const ThreadRow = z.object({
  thread: z.number().int(),
  title: z.string(),
  product: z.string().nullable(),
  products: z.array(z.string()),
  made_at: z.date(),
  ended_at: z.date().nullable(),
})

function threadOf(raw: unknown): Thread {
  const row = ThreadRow.parse(raw)
  return {
    thread: row.thread,
    title: row.title,
    product: row.product,
    products: row.products,
    madeAt: row.made_at,
    endedAt: row.ended_at,
  }
}

const Row = z.object({
  n: z.coerce.number().int(),
  id: z.string(),
  thread: z.number().int(),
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
    thread: row.thread,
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

const ActRow = z.object({
  act: z.string(),
  target: z.string(),
  message: z.coerce.number().int().nullable(),
  detail: z.record(z.string(), z.unknown()),
  at: z.date(),
  title: z.string().nullable(),
  state: z.string().nullable(),
})

const actOf = (raw: unknown): ReadThreadAct => ActRow.parse(raw)

const MarkRow = z.object({ thread: z.number().int(), read_n: z.coerce.number().int(), pinned: z.boolean() })

function marksOf(rows: unknown[]): ThreadMarks {
  const row = MarkRow.parse(rows[0])
  return { thread: row.thread, readN: row.read_n, pinned: row.pinned }
}

const first = (rows: unknown[]): ThreadMessage | null => (rows[0] === undefined ? null : messageOf(rows[0]))

/** The chats' tables on one transaction's connection. */
export function postgresThreadStore(tx: SQL): ThreadStore {
  const select = () => tx`
    SELECT t.thread, t.product, t.products, t.made_at, t.ended_at,
      COALESCE(t.title, (
        SELECT left(btrim(regexp_replace(m.text, '\\s+', ' ', 'g')), ${THREAD_TITLE_CUT}::int)
        FROM factory.thread_messages m WHERE m.thread = t.thread ORDER BY m.n LIMIT 1
      ), '') AS title
    FROM factory.threads t`
  const one = (rows: unknown[]): Thread | null => (rows[0] === undefined ? null : threadOf(rows[0]))

  return {
    async open({ madeId, product, products, at }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.threads (made_id, product, products, made_at)
        VALUES (${madeId}, ${product}, ${tx.array(products, 'TEXT')}, ${at})
        ON CONFLICT (made_id) DO NOTHING
        RETURNING thread`
      return rows[0] === undefined ? null : ThreadRow.pick({ thread: true }).parse(rows[0]).thread
    },

    async thread(thread) {
      return one(await tx`${select()} WHERE t.thread = ${thread}`)
    },

    async madeBy(madeId) {
      return one(await tx`${select()} WHERE t.made_id = ${madeId}`)
    },

    async threads() {
      const rows: unknown[] = await tx`${select()} ORDER BY t.ended_at IS NOT NULL, t.thread DESC`
      return rows.map(threadOf)
    },

    async lock(thread) {
      await tx`SELECT pg_advisory_xact_lock(${LOCKS.thread}, ${thread}::int)`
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
          INSERT INTO factory.thread_messages (id, thread, plan, author, kind, to_n, text, source_sha, stored_at)
          VALUES (${m.id}, ${m.thread}, ${m.plan}, ${m.author}, ${m.kind}, ${m.to}, ${m.text}, ${m.sourceSha ?? null}, ${m.at})
          ON CONFLICT DO NOTHING
          RETURNING *`,
      )
    },

    async answered(n, at) {
      await tx`UPDATE factory.thread_messages SET answered_at = ${at} WHERE n = ${n} AND answered_at IS NULL`
    },

    async read(thread, n) {
      return marksOf(
        await tx`
          UPDATE factory.threads t SET read_n = GREATEST(t.read_n, LEAST(${n}::bigint, COALESCE(
            (SELECT max(m.n) FROM factory.thread_messages m WHERE m.thread = t.thread), 0)))
          WHERE t.thread = ${thread}
          RETURNING t.thread, t.read_n, t.pinned_at IS NOT NULL AS pinned`,
      )
    },

    async pin(thread, at) {
      const value = at === null ? tx`NULL` : tx`COALESCE(pinned_at, ${at})`
      return marksOf(
        await tx`
          UPDATE factory.threads SET pinned_at = ${value} WHERE thread = ${thread}
          RETURNING thread, read_n, pinned_at IS NOT NULL AS pinned`,
      )
    },

    async unanswered(thread) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages
        WHERE thread = ${thread} AND kind IN ('message', 'marks') AND answered_at IS NULL ORDER BY n`
      return rows.map(messageOf)
    },

    async openAt(thread, at) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages
        WHERE thread = ${thread} AND kind IN ('message', 'marks') AND taken_at <= ${at}
          AND (answered_at IS NULL OR answered_at > ${at}) ORDER BY n`
      return rows.map(messageOf)
    },

    async said(thread, sourceSha, from, to) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.thread_messages
        WHERE thread = ${thread} AND source_sha = ${sourceSha} AND stored_at BETWEEN ${from} AND ${to} LIMIT 1`
      return rows.length > 0
    },

    async heard(thread, line) {
      const rows: unknown[] = await tx`
        UPDATE factory.thread_sessions SET
          last_hook = ${line.kind},
          last_hook_at = ${line.at},
          transcript = COALESCE(${line.transcript}::text, transcript),
          background = COALESCE(${line.background}::boolean, background),
          walled_at = CASE WHEN ${line.walled} THEN ${line.at}::timestamptz ELSE walled_at END,
          context_at = CASE WHEN ${line.context} THEN ${line.at}::timestamptz ELSE context_at END
        WHERE thread = ${thread} AND ended_at IS NULL
          AND (last_hook_at IS NULL OR last_hook_at < ${line.at})
          AND (started_at IS NULL OR started_at < ${line.at})
        RETURNING id`
      return rows.length > 0
    },

    async taken(ns, at) {
      if (ns.length === 0) return
      await tx`UPDATE factory.thread_messages SET taken_at = ${at} WHERE n IN ${tx([...ns])} AND taken_at IS NULL`
    },

    async page(thread, { before, limit }) {
      const below = before === undefined ? tx`` : tx`AND n < ${before}`
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages WHERE thread = ${thread} ${below} ORDER BY n DESC LIMIT ${limit}`
      return rows.map(messageOf).reverse()
    },

    async act(thread, a) {
      await tx`
        INSERT INTO factory.thread_acts AS held (thread, act, target, message, wrong, detail, at)
        VALUES (${thread}, ${a.act}, ${a.target}, ${a.message}, ${a.wrong}, ${a.detail}::jsonb, ${a.at})
        ON CONFLICT ON CONSTRAINT thread_acts_once DO UPDATE SET wrong = EXCLUDED.wrong, told_at = NULL
        WHERE EXCLUDED.wrong IS NOT NULL AND EXCLUDED.wrong IS DISTINCT FROM held.wrong`
    },

    async acts(thread) {
      // a plan's state is the fold of its events, which the use case reads
      const rows: unknown[] = await tx`
        SELECT a.act, a.target, a.message, a.detail, a.at,
          COALESCE(i.title, p.title, r.title) AS title,
          i.state
        FROM factory.thread_acts a
        LEFT JOIN factory.issues i ON i.id = a.target
        LEFT JOIN factory.plans p ON p.id = split_part(a.target, '@', 1)
        LEFT JOIN factory.artifacts r ON r.id = a.target
        WHERE a.thread = ${thread} ORDER BY a.at, a.id`
      return rows.map(actOf)
    },

    async tellWrong(thread, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.thread_acts SET told_at = ${at}
        WHERE thread = ${thread} AND wrong IS NOT NULL AND told_at IS NULL RETURNING wrong`
      const numbers = rows.map((row) => z.object({ wrong: z.coerce.number().int() }).parse(row).wrong)
      return [...new Set(numbers)].toSorted((a, b) => a - b)
    },

    async holdPlan({ thread, project, plan, at }) {
      await tx`
        INSERT INTO factory.thread_plans (thread, project, plan, since)
        VALUES (${thread}, ${project}, ${plan}, ${at})
        ON CONFLICT (project, plan) WHERE until IS NULL DO NOTHING`
    },
  }
}
