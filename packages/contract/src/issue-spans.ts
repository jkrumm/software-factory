import * as z from 'zod'

/** Where the time of a change goes, one word per source (`GET /v1/issues/:id/spans`). */
export const SPAN_KINDS = [
  'wait_start',
  'owner',
  /** someone else's review of the pull request: nothing is done */
  'external',
  'agent',
  'review',
  'check',
  'slot_wait',
  'ci',
  'merge_line',
  'merge_window',
  'live',
  'watch',
] as const
export type SpanKind = (typeof SPAN_KINDS)[number]

const Span = z.object({
  kind: z.enum(SPAN_KINDS),
  from: z.string(),
  /** null while it runs */
  to: z.string().nullable(),
  /** why it was there or how it ended */
  why: z.string().nullable(),
  /** the step, the workflow, the project or the review thread */
  name: z.string().nullable(),
  /** where it ran: a step host, `github` or `self-hosted`; null where no machine ran or none is stored */
  machine: z.string().nullable(),
  /** the table or the live probe the span is read from */
  source: z.string(),
})
export type Span = z.infer<typeof Span>

/** Why minutes of a change were for nothing; the order is which takes a stretch two claim. */
export const LOST_CAUSES = ['same_red', 'known_red', 'no_answer', 'beside_free'] as const
export type LostCause = (typeof LOST_CAUSES)[number]

export const CAUSE_WORDS: Readonly<Record<LostCause, string>> = {
  same_red: 'the same red ran again',
  known_red: 'a known red waited for its agent',
  no_answer: 'a green CI went unread, the hourly GitHub reads ran out',
  beside_free: 'a check queued on the mini while a step host had room',
}

const Lost = z.object({
  from: z.string(),
  to: z.string(),
  cause: z.enum(LOST_CAUSES),
  words: z.string(),
  /** the newest Issue filed against this cause while it is open or once it is live; null where there is none */
  repair: z
    .object({
      issue: z.string(),
      state: z.enum(['open', 'live']),
      /** when a ship of it was first seen live; null while it is open */
      since: z.string().nullable(),
    })
    .nullable(),
})

export const IssueSpans = z
  .object({
    issue: z.string(),
    repo: z.string(),
    state: z.string(),
    at: z.string(),
    note: z.string(),
    attempts: z.array(
      z.object({
        attempt: z.number().int(),
        branch: z.string().nullable(),
        /** null for a wait for a start that no lead has ended yet */
        startedAt: z.string().nullable(),
        spans: z.array(Span),
      }),
    ),
    /** the stretches that were for nothing, one cause each */
    lost: z.array(Lost),
    lostMinutes: z.number(),
    /** the largest cause in a sentence; null where nothing was lost */
    lostSentence: z.string().nullable(),
    /** seconds of each kind with the spans made exclusive (`splitOf`); `watch` takes none */
    split: z.partialRecord(z.enum(SPAN_KINDS), z.number()),
    /** the product's own time over the closed changes of the last seven days (`factory.way_time`) */
    usual: z.object({
      changes: z.number().int(),
      /** median of each change's minutes, its kinds made exclusive; null under three changes */
      minutes: z.number().nullable(),
      /** median seconds of a kind over the changes it occurred in; empty under three changes */
      kinds: z.partialRecord(z.enum(SPAN_KINDS), z.number()),
    }),
    /** where an open change stands now; null for a closed one */
    station: z
      .object({
        kind: z.enum([...SPAN_KINDS, 'unknown']),
        since: z.string().nullable(),
        /** what the answer rests on */
        on: z.string(),
      })
      .nullable(),
    /** the kinds this answer may lack, and why: never guessed */
    unknown: z.array(z.object({ kind: z.enum(SPAN_KINDS), why: z.string() })),
  })
  .meta({ id: 'IssueSpans' })
export type IssueSpans = z.infer<typeof IssueSpans>
