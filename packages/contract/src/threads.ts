import * as z from 'zod'
import { isStorable } from './storable.ts'

/** The most characters a message holds. A longer one is refused, never cut. */
export const THREAD_TEXT_MAX = 20_000

/** How many messages one read answers: the default and the most. */
export const THREAD_PAGE = 50
export const THREAD_PAGE_MAX = 200

/** By which way a message came. Only `owner` is his word. */
export const THREAD_AUTHORS = ['owner', 'host', 'thread', 'factory', 'probe'] as const
export type ThreadAuthor = (typeof THREAD_AUTHORS)[number]

export const THREAD_KINDS = ['message', 'answer', 'question', 'news', 'marks'] as const
export type ThreadKind = (typeof THREAD_KINDS)[number]

/** Where a message to the agent stands, derived from its times. */
export const THREAD_STATES = ['received', 'reading', 'answered'] as const
export type ThreadState = (typeof THREAD_STATES)[number]

/** A name a sender gives: short, and one the database can hold. */
const Name = z.string().min(1).max(200).refine(isStorable, 'holds a NUL or a lone surrogate')

/** The most a chat's number can be: it is an `integer` in the database. */
const THREAD_NUMBER_MAX = 2_147_483_647
/** A chat's number, as an address gives it. */
export const ThreadNumber = z.coerce.number().int().min(1).max(THREAD_NUMBER_MAX)

/** How much of a chat's first message stands for its title until it has one. */
export const THREAD_TITLE_CUT = 60

/** A message to store. Strict: the author is the server's to say, and a body that names one is refused. */
export const ThreadSendBody = z
  .strictObject({
    /** made by the sender: the same id again answers the stored message */
    id: Name,
    /** at most ${THREAD_TEXT_MAX} characters */
    text: z.string().min(1),
    /** the plan the message is about */
    plan: Name.optional(),
  })
  .meta({ id: 'ThreadSendBody' })

/** A chat to begin, with its first message. Strict, as a message is. */
export const ThreadNewBody = z
  .strictObject({
    /** made by the sender, the first message's id too: the same id again answers the same chat */
    id: Name,
    /** the first message, at most ${THREAD_TEXT_MAX} characters */
    text: z.string().min(1),
    /** the slug of its home product; null or left out: a chat over several products */
    product: Name.nullable().optional(),
    /** the slugs of the other products it touches */
    products: z.array(Name).max(50).optional(),
  })
  .meta({ id: 'ThreadNewBody' })

const Iso = z.string()

const chatShape = {
  /** the chat's number */
  thread: z.number().int(),
  /** its title, or the start of its first message until it has one */
  title: z.string(),
  /** its home product's slug; null: a chat over several products */
  product: z.string().nullable(),
  /** every product it touches, the home one first */
  products: z.array(z.string()),
  madeAt: Iso,
  endedAt: Iso.nullable(),
}

/** The chats, the open ones first, the newest first in each half. */
export const ThreadsView = z.object({ threads: z.array(z.object(chatShape)) }).meta({ id: 'ThreadsView' })

export const ThreadMessageView = z
  .object({
    /** the order of the messages */
    n: z.number().int(),
    id: z.string(),
    thread: z.number().int(),
    plan: z.string().nullable(),
    author: z.enum(THREAD_AUTHORS),
    kind: z.enum(THREAD_KINDS),
    /** the message this one answers or is about */
    to: z.number().int().nullable(),
    text: z.string(),
    sourceSha: z.string().nullable(),
    heldWhy: z.string().nullable(),
    /** null for what the agent or the factory said */
    state: z.enum(THREAD_STATES).nullable(),
    storedAt: Iso,
    typedAt: Iso.nullable(),
    takenAt: Iso.nullable(),
    answeredAt: Iso.nullable(),
  })
  .meta({ id: 'ThreadMessageView' })
export type ThreadMessageView = z.infer<typeof ThreadMessageView>

export const ThreadQuery = z.object({
  /** only messages whose n is below this one */
  before: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(THREAD_PAGE_MAX).optional(),
})

/** A chat with a page of its messages, oldest first; `more` says older messages exist (`before` the first n). */
export const ThreadView = z
  .object({ ...chatShape, messages: z.array(ThreadMessageView), more: z.boolean() })
  .meta({ id: 'ThreadView' })
export type ThreadView = z.infer<typeof ThreadView>
