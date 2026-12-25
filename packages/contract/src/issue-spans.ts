import * as z from 'zod'

/** Where the time of a change goes, one word per source (`GET /v1/issues/:id/spans`). */
export const SPAN_KINDS = [
  'wait_start',
  'owner',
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
