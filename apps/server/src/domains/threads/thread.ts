import { createHash } from 'node:crypto'
import { type ThreadAuthor, type ThreadKind, type ThreadState, THREAD_TEXT_MAX } from '@software-factory/contract'
import type { Key } from '../../kernel/keys.ts'

/**
 * A chat of the owner about one undertaking (a thread, in code): what was said, message by message, kept for good. A
 * product has many. A message's state is derived from its times, never stored. Its author says by which way it came; only
 * `owner` is his word.
 */

/** A product's name as it is written everywhere: lower case, every other character a dash. */
export const productSlug = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]/g, '-')

/** A chat as stored, bar its messages. */
export interface Thread {
  thread: number
  /** its title, or the start of its first message until it has one */
  title: string
  /** the slug of its home product; null: a chat over several */
  product: string | null
  /** the slug of every product it touches, the home one first */
  products: string[]
  madeAt: Date
  endedAt: Date | null
}

/** Every product a new chat touches, each once, the home one first. */
export const touched = (home: string | null, others: readonly string[]): string[] => [
  ...new Set([...(home === null ? [] : [home]), ...others]),
]

/** A message as stored. */
export interface ThreadMessage {
  n: number
  id: string
  thread: number
  plan: string | null
  author: ThreadAuthor
  kind: ThreadKind
  to: number | null
  text: string
  sourceSha: string | null
  heldWhy: string | null
  storedAt: Date
  typedAt: Date | null
  takenAt: Date | null
  answeredAt: Date | null
}

/** The state of what was said to the agent; null for its own words, which wait for nothing. */
export function stateOf(message: Pick<ThreadMessage, 'kind' | 'takenAt' | 'answeredAt'>): ThreadState | null {
  if (message.kind !== 'message' && message.kind !== 'marks') return null
  if (message.answeredAt) return 'answered'
  return message.takenAt ? 'reading' : 'received'
}

/** How many of the messages one take hands out: whole ones, oldest first, until the next would pass `max` characters. */
export function takeCount(messages: readonly Pick<ThreadMessage, 'text'>[], max: number): number {
  let used = 0
  const over = messages.findIndex((message) => (used += Array.from(message.text).length) > max)
  return over === -1 ? messages.length : over
}

/** The id of what the agent says on its own: the same say again is the same message. */
export const sayId = (input: { thread: number; kind: ThreadKind; to: number | null; text: string }): Key =>
  `${OWN_IDS}say:${createHash('sha256')
    .update(JSON.stringify([input.thread, input.kind, input.to, input.text]))
    .digest('hex')}` as Key

/** Why a text is not stored; null when it is. A message is never cut. */
export function textRefusal(text: string): string | null {
  if (text.trim() === '') return 'the text is empty'
  if (text.includes('\0') || !text.isWellFormed())
    return 'the text holds a NUL or a lone surrogate, which cannot be stored'
  const length = Array.from(text).length
  return length > THREAD_TEXT_MAX
    ? `the text is ${length} characters: a message takes at most ${THREAD_TEXT_MAX}`
    : null
}

/** The start of the ids the server makes; a sender's id never starts so. */
export const OWN_IDS = 'thread:'

/** The id of the answer to a message: a message has one. */
export const answerId = (to: number): Key => `${OWN_IDS}answer:${to}` as Key

export interface NewThreadMessage {
  id: string
  thread: number
  plan: string | null
  author: ThreadAuthor
  kind: ThreadKind
  to: number | null
  text: string
  at: Date
}

export interface ThreadStore {
  /** makes a chat and answers its number; null when its `madeId` is taken */
  open(input: { madeId: string; product: string | null; products: string[]; at: Date }): Promise<number | null>
  thread(thread: number): Promise<Thread | null>
  madeBy(madeId: string): Promise<Thread | null>
  /** every chat, the open ones first, the newest first in each half */
  threads(): Promise<Thread[]>
  /** takes the chat's turn to write, held until the transaction ends: the order of n is the order of commit */
  lock(thread: number): Promise<void>
  byId(id: string): Promise<ThreadMessage | null>
  get(n: number): Promise<ThreadMessage | null>
  /** stores the message; null when its id, or a second answer to one message, is taken */
  add(message: NewThreadMessage): Promise<ThreadMessage | null>
  answered(n: number, at: Date): Promise<void>
  /** what was said to the chat's agent and has no answer yet, oldest first */
  unanswered(thread: number): Promise<ThreadMessage[]>
  /** marks the messages the agent has in hand; one taken before keeps its first time */
  taken(ns: readonly number[], at: Date): Promise<void>
  /** the newest `limit` messages below `before`, oldest first */
  page(thread: number, input: { before?: number; limit: number }): Promise<ThreadMessage[]>
}
