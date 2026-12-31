import type { ThreadAuthor, ThreadKind, ThreadOption, ThreadVia } from '@software-factory/contract'
import { nextMorning } from '../../kernel/clock.ts'
import type { PortError, Result } from '../../kernel/result.ts'
import { ORDER_IDS } from './orders.ts'

/**
 * What of a chat goes back to Iris as a post: the answer or question to a message he spoke there, the answer to the news of
 * what that message ordered (`orders.ts`), news marked as a risk, and once that it is stuck. Each lands in the conversation he
 * spoke in; a risk, in that of the chat's newest message he spoke. Pure, bar the ports.
 */

/** Nothing stored before this is posted: every answer of the days before would else arrive at once. */
export const OUTBOX_SINCE = new Date('2026-12-30T16:00:00Z')

/** A message younger than this waits: he may be reading it in the Console. */
export const OUTBOX_SETTLE_MS = 30_000

/** While he wrote in the chat this long ago, a risk does not wait out his quiet hours. */
const OUTBOX_PRESENT_MS = 30 * 60_000

/** Iris's limit for a title. */
const TITLE_MAX = 100

/** A message as the outbox reads it. */
export interface OutboxMessage {
  n: number
  id: string
  thread: number
  /** the chat it was moved or copied from */
  fromThread: number | null
  author: ThreadAuthor
  kind: ThreadKind
  to: number | null
  text: string
  options: ThreadOption[] | null
  via: ThreadVia | null
  heldWhy: string | null
}

/** A message nothing is stored about yet. */
export interface Undecided {
  message: OutboxMessage
  /** it is one of his that is held, not a word of the agent */
  stuck: boolean
  /** the chat's title, and how far he has read it */
  title: string
  readN: number
  /** his last message in the chat before this one */
  lastHis: number | null
  /** of news marked as a risk, else null: what says where it goes and when */
  risk: {
    /** his messages of the chat that may have been spoken into Iris, newest first */
    spoken: number[]
    /** when he last wrote in the chat */
    wroteAt: Date | null
  } | null
}

/** The body of `POST /v1/posts` of Iris. */
export interface PostBody {
  key: string
  from: string
  title: string
  body: string
  notify: 'push'
  replyTo: string
  conversation: string
  chat: { number: number; message: number; title: string; url: string }
}

/**
 * What became of a post. `sent`: Iris has it; `read`: he read the message in the Console first; `over`: a stuck message
 * got its answer first; `refused`: Iris will never take it; `none`: nothing for Iris.
 */
export type OutboxOutcome = 'sent' | 'read' | 'over' | 'refused' | 'none'

export interface OutboxRow {
  key: string
  /** the message it is about */
  n: number
  stuck: boolean
  /** it is never sent in his quiet hours */
  byDay: boolean
  /** as first built: a retry sends the same; null for `none` and `read` */
  body: PostBody | null
  dueAt: Date
  outcome: OutboxOutcome | null
}

/** A stored post that is due, with what its message says now. */
export interface DuePost {
  key: string
  n: number
  stuck: boolean
  byDay: boolean
  body: PostBody
  readN: number
  answered: boolean
  held: boolean
}

export interface OutboxStore {
  /** oldest first, stored from `since` to `until` */
  undecided(span: { since: Date; until: Date }): Promise<Undecided[]>
  messages(ns: readonly number[]): Promise<OutboxMessage[]>
  /** whether Iris knows each memo, for those it was asked about */
  memos(ids: readonly string[]): Promise<Map<string, boolean>>
  keepMemo(memo: { id: string; known: boolean; at: Date }): Promise<void>
  /** a key stored already stays as it is */
  put(rows: readonly OutboxRow[], at: Date): Promise<void>
  due(at: Date): Promise<DuePost[]>
  settle(key: string, end: { outcome: OutboxOutcome; conversationId: string | null; at: Date }): Promise<void>
}

/** What Iris holds of a memo. */
export interface IrisMemo {
  device: string
  transcript: string | null
  createdAt: string
  /** the sender of a post; absent on what he said */
  from?: string | undefined
  kind?: string | undefined
  /** the conversation it is in */
  threadId?: string | undefined
}

export interface PostPort {
  /** null: Iris has no such memo */
  memo(id: string): Promise<Result<IrisMemo | null, PortError>>
  /** idempotent by its key; `refused`: Iris will never take it, any other error passes. The conversation is null when Iris holds the key already and does not name it */
  post(body: PostBody): Promise<Result<{ conversationId: string | null }, PortError>>
}

/** What an id of Iris's can look like; the ids the server and the Console's marks make hold a colon. */
const MEMO_ID = /^[\w-]{1,64}$/

/**
 * The memo a message of his came from: the one Hermes passed it on from, else its id (the app sends a transcript under its
 * memo's id). Iris is asked whether it knows it.
 */
const memoOf = (message: Pick<OutboxMessage, 'author' | 'kind' | 'id' | 'via'>): string | null => {
  if (message.author !== 'owner' || message.kind !== 'message') return null
  const memo = message.via?.memo ?? message.id
  return MEMO_ID.test(memo) ? memo : null
}

const numberIn = (match: RegExpExecArray | null): number | null => (match ? Number(match[1]) : null)
/** The message a copy in another chat stands for. */
const passedFrom = (id: string): number | null => numberIn(/(?:^|:)pass:(\d+)$/.exec(id))
/** The message whose ordered work the factory reports on: it is over, or one of it is lost or waits for him. */
const orderedOn = ({ author, id }: Pick<OutboxMessage, 'author' | 'id'>): number | null =>
  author === 'factory' && id.startsWith(ORDER_IDS) ? numberIn(/^(\d+):/.exec(id.slice(ORDER_IDS.length))) : null

/** The messages a message leads to: they are read before `relaysOf` is asked. */
export const leadsTo = (message: OutboxMessage): number[] =>
  [message.to, passedFrom(message.id), orderedOn(message)].filter((n) => n !== null)

/** Where a post goes. */
export interface Relay {
  memo: string
  conversation: string
  /** it is never sent in his quiet hours */
  byDay: boolean
}

type Found = ReadonlyMap<number, OutboxMessage>

/** A message, or for a copy in another chat the one he said first. */
function firstOf(n: number, found: Found): OutboxMessage | undefined {
  const message = found.get(n)
  const from = message ? passedFrom(message.id) : null
  // a copy is younger than what it copies, so this ends
  return message && from !== null && from < message.n ? firstOf(from, found) : message
}

function relayed(n: number, found: Found, byDay: boolean): Relay | null {
  const message = firstOf(n, found)
  const memo = message ? memoOf(message) : null
  return message && memo !== null ? { memo, conversation: `chat-${message.fromThread ?? message.thread}`, byDay } : null
}

function relayOf({ message, stuck, lastHis }: Undecided, found: Found): Relay | null {
  if (stuck) return relayed(message.n, found, true)
  // a question that names no message follows his last one; one that names a message stands for its answer
  const about = message.kind === 'question' ? (message.to ?? lastHis) : message.to
  if (about === null) return null
  const asked = found.get(about)
  const order = asked ? orderedOn(asked) : null
  return order === null ? relayed(about, found, false) : relayed(order, found, true)
}

/**
 * Where a message may go back to: the first whose memo Iris knows, and none is nothing for Iris. A risk waits out his quiet
 * hours unless he wrote in the chat just now.
 */
export function relaysOf(item: Undecided, found: Found, now: Date): Relay[] {
  const { risk } = item
  if (risk === null) return [relayOf(item, found)].filter((relay) => relay !== null)
  const present = risk.wroteAt !== null && now.getTime() - risk.wroteAt.getTime() <= OUTBOX_PRESENT_MS
  return risk.spoken.map((n) => relayed(n, found, !present)).filter((relay) => relay !== null)
}

export const outboxKey = (n: number, stuck: boolean): string => `thread:${n}${stuck ? ':stuck' : ''}`

/** At most `TITLE_MAX` long as Iris counts, never half a character. */
const cutTitle = (title: string): string =>
  title
    .slice(0, TITLE_MAX)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim()

/** Why a message of his waits, as the end of a sentence. */
function heldWords(why: string): string {
  if (why === 'draft') return 'an unsent text is in its terminal'
  return why.replace(/^stuck: /, '').replace(/^no account(?= until |$)/, 'no account is free')
}

function wordsOf({ message, stuck }: Undecided): string {
  if (stuck)
    return `This chat is stuck on your message: ${heldWords(message.heldWhy ?? 'its agent does not work on it')}.`
  const options = message.kind === 'question' ? (message.options ?? []) : []
  if (options.length === 0) return message.text
  return [message.text, '', ...options.map((o) => `- ${o.answer}: ${o.means}`)].join('\n')
}

/** The post of a message. `quiet`: `now` is in his quiet hours. */
export function postOf(
  item: Undecided,
  relay: Relay,
  { consoleUrl, now, quiet }: { consoleUrl: string; now: Date; quiet: boolean },
): OutboxRow {
  const { message, stuck } = item
  const key = outboxKey(message.n, stuck)
  const title = cutTitle(item.title) || `Chat ${message.thread}`
  const url = `${consoleUrl.replace(/\/+$/, '')}/chats/${message.thread}`
  return {
    key,
    n: message.n,
    stuck,
    body: {
      key,
      from: 'factory',
      title,
      body: `${wordsOf(item)}\n\n${url}`,
      notify: 'push',
      replyTo: relay.memo,
      conversation: relay.conversation,
      chat: { number: message.thread, message: message.n, title, url },
    },
    byDay: relay.byDay,
    dueAt: relay.byDay && quiet ? nextMorning(now) : now,
    outcome: null,
  }
}

/** Whether he has read a word of the agent; that he is stuck is told whatever he has read. */
export const isRead = ({ stuck, n, readN }: { stuck: boolean; n: number; readN: number }): boolean =>
  !stuck && readN >= n

/**
 * What a due post comes to before it is sent. `wait`: his quiet hours began since it was stored, or it is stuck no more
 * and has no answer yet.
 */
export function beforeSending(post: DuePost, quiet: boolean): 'send' | 'wait' | 'read' | 'over' {
  if (isRead(post)) return 'read'
  if (post.stuck && post.answered) return 'over'
  return (post.byDay && quiet) || (post.stuck && !post.held) ? 'wait' : 'send'
}
