import type { AtWorkPush, ChangeKind, NowPush, ReadChange, StreamAsk } from '@software-factory/contract'
import { CHANGE_KINDS, KIND_ASKED_BY, READ_API_VERSION } from '@software-factory/contract'
import type { SQL } from 'bun'
import type { AtWorkFeed } from './at-work-push.ts'
import { noteStreamed } from '../kernel/fresh-for.ts'
import type { NowFeed } from './now-push.ts'

/**
 * The change stream: `factory.changes` rows (written by triggers, `0800_changes.sql`) read in the order of a cursor.
 *
 * **The cursor is `<txid>.<seq>`**, both decimal and opaque to clients. A row's `txid` is the id of the transaction that
 * wrote it (`xid8`), its `seq` an identity number, and the order is (txid, seq).
 *
 * **Why resume loses nothing and doubles nothing.** `seq` is drawn when a row is inserted, not when its transaction
 * commits, so a transaction that started early can commit its rows after a later one: ordering by `seq` alone would show a
 * reader the later rows first and the late ones behind a cursor already past them. So a reader emits only rows whose
 * `txid` is below the horizon (`horizon`): every transaction with a lower id that could write a change has finished,
 * committed or rolled back. A row that appears after that moment belongs to a transaction whose id is not below that horizon, so it sorts after
 * everything emitted; a row below it is already visible. Rows of one transaction commit together and so appear together,
 * and ordered by `seq` within it. The cursor after a batch is its last row, and the next read is strictly after it:
 * no row is sent twice, and none is skipped, whatever the batch size, the reconnect or the commit order.
 * **Whose transactions count.** The horizon is the lowest running transaction that could still write a change, not the
 * lowest running one: a backend of another database of the cluster, and one whose role cannot insert into
 * `factory.changes`, can never add a row, so it is left out (`horizon`). Without that, one long write of any program on
 * the shared cluster held the stream still. A transaction with an xid and no backend seen (prepared, or over by the time
 * the activity is read) counts. The price: a long write of this database by a role that may write changes still holds the
 * stream, and every beat says how late that makes it (`lagMs`); the server's own transactions are short, and the advisory
 * process lock is a session lock, not a transaction.
 *
 * A cursor that does not parse, or lies beyond every stored row (`seq` past the largest, `txid` past the next transaction
 * id: another database, a reset), is `CursorGone`: the client starts again from `GET /v1/stream` without `since`.
 */

export interface Cursor {
  txid: bigint
  seq: bigint
}

const CURSOR = /^(\d{1,20})\.(\d{1,19})$/
const MAX_TXID = 2n ** 64n - 1n
const MAX_SEQ = 2n ** 63n - 1n

/** The cursor a text names, or null when it is not one. */
export function parseCursor(text: string): Cursor | null {
  const match = CURSOR.exec(text)
  if (!match?.[1] || !match[2]) return null
  const txid = BigInt(match[1])
  const seq = BigInt(match[2])
  return txid > MAX_TXID || seq > MAX_SEQ ? null : { txid, seq }
}

export const formatCursor = (cursor: Cursor): string => `${cursor.txid}.${cursor.seq}`

/** A cursor the stream cannot resume from; the route answers 410 `cursor_gone`. */
export class CursorGone extends Error {
  constructor(readonly cursor: string) {
    super(`the cursor ${JSON.stringify(cursor.slice(0, 64))} is not one this server can resume from`)
    this.name = 'CursorGone'
  }
}

/** The text columns are named apart from `seq` and `txid`: an ORDER BY of the plain name would sort the text ("10" before "8"). */
interface ChangeRow {
  seq_text: string
  txid_text: string
  at: Date
  kind: string
  issue_id: string | null
  subject: string | null
  detail: unknown
}

const isKind = (kind: string): kind is ChangeKind => (CHANGE_KINDS as readonly string[]).includes(kind)

const issueNumber = (id: string | null): number | null => {
  const match = id ? /^issue_([1-9][0-9]*)$/.exec(id) : null
  return match?.[1] ? Number(match[1]) : null
}

function toChange(row: ChangeRow): ReadChange {
  const detail = typeof row.detail === 'string' ? (JSON.parse(row.detail) as unknown) : row.detail
  return {
    cursor: formatCursor({ txid: BigInt(row.txid_text), seq: BigInt(row.seq_text) }),
    kind: isKind(row.kind) ? row.kind : 'issue',
    issue: issueNumber(row.issue_id),
    ref: row.issue_id,
    subject: row.subject,
    detail:
      typeof detail === 'object' && detail !== null && !Array.isArray(detail)
        ? (detail as Record<string, unknown>)
        : {},
    at: row.at.toISOString(),
  }
}

/** The `txid` below which every row a reader will ever see is there (see the header): one value for the whole statement. */
const horizon = (sql: SQL) => sql`COALESCE(
  (SELECT x FROM pg_snapshot_xip(pg_current_snapshot()) AS x
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_stat_activity a
     WHERE a.backend_xid::text::bigint = x::text::numeric % 4294967296
       AND (a.datname <> current_database() OR NOT has_table_privilege(a.usesysid, 'factory.changes', 'INSERT')))
   ORDER BY x LIMIT 1),
  pg_snapshot_xmax(pg_current_snapshot()))`

/**
 * How long the oldest change held back behind the horizon has waited; 0 while none waits. Two statements: the horizon is
 * read first and bound as a value, since a subquery in the comparison makes Postgres scan the whole table while a value
 * uses `changes_by_txid`. So the two may see two snapshots: a beat may count a change that has just been released, and a
 * page calls the stream late only from 10 s on.
 */
export async function streamLag(sql: SQL): Promise<number> {
  const horizons: { horizon: string }[] = await sql`SELECT ${horizon(sql)}::text AS horizon`
  const rows: { lag_ms: number | null }[] = await sql`
    SELECT (extract(epoch FROM clock_timestamp() - min(at)) * 1000)::float8 AS lag_ms FROM factory.changes
    WHERE txid >= ${horizons[0]?.horizon ?? '0'}::xid8`
  return Math.max(0, Math.round(rows[0]?.lag_ms ?? 0))
}

/** The cursor of the newest row a reader may emit now: where a stream with no `since` begins. `0.0` while there is none. */
export async function nowCursor(sql: SQL): Promise<Cursor> {
  const rows: { seq_text: string; txid_text: string }[] = await sql`
    SELECT seq::text AS seq_text, txid::text AS txid_text FROM factory.changes
    WHERE txid < ${horizon(sql)}
    ORDER BY txid DESC, seq DESC LIMIT 1`
  const row = rows[0]
  return row ? { txid: BigInt(row.txid_text), seq: BigInt(row.seq_text) } : { txid: 0n, seq: 0n }
}

async function assertResumable(sql: SQL, cursor: Cursor): Promise<void> {
  if (cursor.txid === 0n && cursor.seq === 0n) return
  const rows: { max_seq: string; next_txid: string }[] = await sql`
    SELECT coalesce(max(seq), 0)::text AS max_seq, pg_snapshot_xmax(pg_current_snapshot())::text AS next_txid
    FROM factory.changes`
  const row = rows[0]
  if (!row) return
  if (cursor.seq > BigInt(row.max_seq) || cursor.txid > BigInt(row.next_txid))
    throw new CursorGone(formatCursor(cursor))
}

/** Where a request resumes: the cursor it sent, else now. Throws `CursorGone` for one that does not parse or lies beyond the stored rows. */
export async function resolveCursor(sql: SQL, since: string | null | undefined): Promise<Cursor> {
  if (!since) return nowCursor(sql)
  const cursor = parseCursor(since)
  if (!cursor) throw new CursorGone(since)
  await assertResumable(sql, cursor)
  return cursor
}

/**
 * The changes strictly after `cursor`, in (txid, seq) order, at most `limit`, only those a reader may emit (see the
 * header), optionally one Issue's (`issue` is `issue_<n>`). `next` is the cursor to ask with next: the last change's, or
 * `cursor` itself when there is none. Throws `CursorGone` for a cursor beyond the stored rows.
 */
export async function changesAfter(
  sql: SQL,
  input: { cursor: Cursor; issue?: string | null; limit: number },
): Promise<{ changes: ReadChange[]; next: Cursor }> {
  const { cursor, limit } = input
  await assertResumable(sql, cursor)
  const only = input.issue ? sql`AND issue_id = ${input.issue}` : sql``
  const rows: ChangeRow[] = await sql`
    SELECT seq::text AS seq_text, txid::text AS txid_text, at, kind, issue_id, subject, detail FROM factory.changes
    WHERE (txid, seq) > (${cursor.txid.toString()}::xid8, ${cursor.seq.toString()}::bigint)
      AND txid < ${horizon(sql)}
      ${only}
    ORDER BY txid, seq LIMIT ${limit}`
  const changes = rows.map(toChange)
  const last = changes.at(-1)
  return { changes, next: (last && parseCursor(last.cursor)) || cursor }
}

// --- the frames ----------------------------------------------------------------------------------------------------------

/** One frame of the stream, before it is text. */
export type StreamEvent =
  | { type: 'hello'; cursor: string }
  | { type: 'change'; change: ReadChange }
  | { type: 'beat'; lagMs: number }
  | { type: 'keepalive' }
  | { type: 'at-work'; push: AtWorkPush }
  | { type: 'now'; push: NowPush }

/** Which ask a frame needs; a change goes by its kind (`KIND_ASKED_BY`). */
const FRAME_ASKED_BY: Record<Exclude<StreamEvent['type'], 'change'>, StreamAsk | 'always'> = {
  hello: 'always',
  keepalive: 'always',
  beat: 'beat',
  'at-work': 'at-work',
  now: 'now',
}

function mayHear(event: StreamEvent, asks: ReadonlySet<StreamAsk>): boolean {
  const ask = event.type === 'change' ? KIND_ASKED_BY[event.change.kind] : FRAME_ASKED_BY[event.type]
  return ask === 'always' || asks.has(ask)
}

/** A frame as SSE text. A change's `data:` carries no cursor of its own: the `id:` line is the cursor. */
export function encodeFrame(event: StreamEvent): string {
  switch (event.type) {
    case 'at-work':
    case 'now':
      // no `id:`: it moves no cursor, a reconnect gets the whole answer again
      return `event: ${event.type}\ndata: ${JSON.stringify(event.push)}\n\n`
    case 'keepalive':
      // a comment: no client reads it as a frame
      return ': keepalive\n\n'
    case 'beat':
      // no `id:`: a beat moves no cursor
      return `event: beat\ndata: ${JSON.stringify({ lagMs: event.lagMs })}\n\n`
    case 'hello':
      return `id: ${event.cursor}\nevent: hello\ndata: ${JSON.stringify({ version: READ_API_VERSION, cursor: event.cursor })}\n\n`
    case 'change': {
      const { cursor, kind, issue, ref, subject, detail, at } = event.change
      return `id: ${cursor}\nevent: ${kind}\ndata: ${JSON.stringify({ kind, issue, ref, subject, detail, at })}\n\n`
    }
  }
}

export const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })

const BEAT_MS = 5_000
const BATCH = 200

export interface FollowInput {
  cursor: Cursor
  issue?: string | null
  pollMs: number
  signal: AbortSignal
  beatMs?: number
  batch?: number
  /** what the client asked for; none, it hears only what every client has always read */
  asks?: readonly StreamAsk[]
  /** the agents at work, sent as they move */
  atWork?: AtWorkFeed | undefined
  /** the counts, sent as they move */
  now?: NowFeed | undefined
}

/**
 * The stream from `cursor` until `signal` aborts: `hello` with the cursor it starts from, then every change after it, polled
 * every `pollMs`, and at once and every `beatMs` a sign of life: a beat with how late the stream is, else a keepalive. Only
 * what the client asked for goes out (`mayHear`); a change held back moves no cursor of the client's. A reader that fell
 * behind drains without sleeping.
 */
export async function* follow(sql: SQL, input: FollowInput): AsyncGenerator<StreamEvent> {
  const asks = new Set(input.asks)
  // a client that asks for anything was built after the beat
  if (asks.size > 0) asks.add('beat')
  // filtered last, so the feeds still see every change
  for await (const event of allFrames(sql, input, asks.has('beat'))) if (mayHear(event, asks)) yield event
}

async function* allFrames(sql: SQL, input: FollowInput, beat: boolean): AsyncGenerator<StreamEvent> {
  const { signal, pollMs, issue, atWork, now: counts } = input
  const beatMs = input.beatMs ?? BEAT_MS
  const batch = input.batch ?? BATCH
  let cursor = input.cursor
  yield { type: 'hello', cursor: formatCursor(cursor) }
  let lastBeatAt = -Infinity
  while (!signal.aborted) {
    if (Date.now() - lastBeatAt >= beatMs) {
      yield beat ? { type: 'beat', lagMs: await streamLag(sql) } : { type: 'keepalive' }
      lastBeatAt = Date.now()
    }
    const { changes, next } = await changesAfter(sql, { cursor, issue, limit: batch })
    // before a page or a feed hears of them, so neither is served an answer from before
    for (const change of changes) noteStreamed(change)
    for (const change of changes) yield { type: 'change', change }
    cursor = next
    const push = atWork?.poll(changes)
    if (push) yield { type: 'at-work', push }
    const moved = counts?.poll(changes)
    if (moved) yield { type: 'now', push: moved }
    if (changes.length === batch) continue
    const waited = sleep(Math.min(pollMs, beatMs), signal)
    const reads = [atWork?.reading(), counts?.reading()].filter((read) => read !== null && read !== undefined)
    // a read that ends wakes the stream: the station is on screen without waiting the poll out
    await Promise.race([waited, ...reads])
  }
}

const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
} as const

/** The SSE response of a followed stream; closing the connection aborts the follow. */
export function streamResponse<E>(
  events: AsyncGenerator<E>,
  abort: AbortController,
  encode: (event: E) => string,
): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await events.next().catch((error: unknown) => {
        controller.error(error)
        return null
      })
      if (!next) return
      if (next.done) return controller.close()
      controller.enqueue(encoder.encode(encode(next.value)))
    },
    cancel() {
      abort.abort()
      void events.return(undefined)
    },
  })
  return new Response(body, { headers: SSE_HEADERS })
}
