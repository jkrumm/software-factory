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

const Iso = z.string()

export const ThreadMessageView = z
  .object({
    /** the order of the conversation */
    n: z.number().int(),
    id: z.string(),
    product: z.string(),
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

/** A page of a product's conversation, oldest first; `more` says older messages exist (`before` the first n). */
export const ThreadView = z
  .object({ product: z.string(), messages: z.array(ThreadMessageView), more: z.boolean() })
  .meta({ id: 'ThreadView' })
export type ThreadView = z.infer<typeof ThreadView>
