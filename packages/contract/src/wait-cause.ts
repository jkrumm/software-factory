import { z } from 'zod'
import { type WhenOptions, whenWords } from './when.ts'

/**
 * Why a queued Issue waits for a time, as fields: what it waits for and the instant it ends. The client writes the sentence
 * from them in its own zone (`waitCauseWords`); the reason's `message` is the same sentence in the host's.
 */
export const WaitCause = z.discriminatedUnion('kind', [
  /** its blocker has closed and the edge holds for `days` more */
  z.object({
    kind: z.literal('hold'),
    issue: z.string(),
    /** the blocker's title; null where it is unread or its repo's words are withheld */
    title: z.string().nullable(),
    /** its short name, what the sentence calls it; null with the title */
    short: z.string().nullable().default(null),
    days: z.number().int(),
    /** the blocker closed shipped, so its change is live */
    live: z.boolean(),
    endsAt: z.string(),
  }),
  /** dated work (`not_before`) */
  z.object({ kind: z.literal('date'), endsAt: z.string() }),
  /** gates outside the chain */
  z.object({
    kind: z.literal('gates'),
    gates: z.array(
      z.object({
        /** `owner's answer to gate_7`, `release gate x`: no time in it */
        name: z.string(),
        /** when its default is taken (`ends: 'default'`) or it is checked next (`'check'`); null: only an answer ends it */
        at: z.string().nullable(),
        ends: z.enum(['default', 'check', 'answer']),
      }),
    ),
  }),
])
export type WaitCause = z.infer<typeof WaitCause>

export const lowerFirst = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

const gateWords = (gate: Extract<WaitCause, { kind: 'gates' }>['gates'][number], options: WhenOptions): string => {
  if (gate.ends === 'answer' || gate.at === null) return `${gate.name} (no default)`
  const when = whenWords(gate.at, options)
  return `${gate.name} (${gate.ends === 'default' ? 'its default is taken' : 'next check'} ${when})`
}

/** The sentence of a wait, without its closing full stop. */
export function waitCauseWords(cause: WaitCause, options: WhenOptions = {}): string {
  switch (cause.kind) {
    case 'hold': {
      const days = `${NUMBERS[cause.days - 1] ?? cause.days} ${cause.days === 1 ? 'day' : 'days'}`
      const what = cause.short ?? `Issue ${cause.issue.replace(/^issue_/, '')}`
      return `Starts ${whenWords(cause.endsAt, options)}, ${days} after ${what} ${cause.live ? 'is live' : 'closed'}`
    }
    case 'date':
      return `Starts ${whenWords(cause.endsAt, options)}, the date set for it`
    case 'gates':
      return `Waits for its ${cause.gates.map((gate) => gateWords(gate, options)).join(', ')}`
  }
}
