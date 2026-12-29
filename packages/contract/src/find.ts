import * as z from 'zod'

const Iso = z.string()

/** The kinds `GET /v1/find` answers, in the order their groups come in. */
export const FIND_KINDS = ['chat', 'change', 'product', 'plan', 'document', 'agent'] as const
export type FindKind = (typeof FIND_KINDS)[number]

/** The most hits of one kind. */
export const FIND_PER_KIND = 8

export const FindQuery = z.object({
  /** the words to find, each from its start; a change's number or an artifact id finds that one thing */
  q: z.string().max(200),
})

export const FindHit = z.object({
  kind: z.enum(FIND_KINDS),
  /** a chat or change number, `<project>/<plan>`, a product name, an artifact id or an agent's name */
  ref: z.string(),
  title: z.string(),
  /** a change or agent only: the change's short name (at most 60 characters) */
  short: z.string().optional(),
  /** a chat: open or ended; a change: its state, a closed one its outcome; a plan: open or done; a document: its kind */
  state: z.string(),
  /** when it last moved; null for a product */
  at: Iso.nullable(),
  product: z.string().nullable(),
  /** where the words stand: the title, a text, the notes, the result or his comment */
  where: z.enum(['title', 'text', 'notes', 'result', 'comment']),
  /** the text around the words; empty for a title hit */
  passage: z.string(),
  /** the message of a chat that holds the words; null otherwise */
  message: z.number().int().nullable(),
  /** the words his comment hangs on, to open a document at; null otherwise */
  quote: z.string().nullable(),
})
export type FindHit = z.infer<typeof FindHit>

export const FindView = z
  .object({
    /** grouped by kind, the kinds with a title hit first; at most `FIND_PER_KIND` each */
    results: z.array(FindHit),
    /** kinds that could not be read just now: their hits are missing, not absent */
    unread: z.array(z.enum(FIND_KINDS)),
  })
  .meta({ id: 'FindView' })
export type FindView = z.infer<typeof FindView>
