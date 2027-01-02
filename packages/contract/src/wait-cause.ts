import { z } from 'zod'
import { CAUSE_NAMES, causeInSentence } from './causes.ts'
import { type WhenOptions, whenWords } from './when.ts'

/**
 * Why a queued Issue waits for a time, as fields: what it waits for and the instant it ends. The client writes the sentence
 * from them in its own zone (`waitTimeWords`); the reason's `message` is the same sentence in the host's.
 */
export const WaitTime = z.discriminatedUnion('kind', [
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
export type WaitTime = z.infer<typeof WaitTime>

export const lowerFirst = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

const gateWords = (gate: Extract<WaitTime, { kind: 'gates' }>['gates'][number], options: WhenOptions): string => {
  if (gate.ends === 'answer' || gate.at === null) return `${gate.name} (no default)`
  const when = whenWords(gate.at, options)
  return `${gate.name} (${gate.ends === 'default' ? 'its default is taken' : 'next check'} ${when})`
}

/**
 * Why something waits, one shape everywhere a wait is reported (the queue, an Issue, a plan row, at work, a chat's work):
 * what it waits for (`kind` and `on`), until when, and who ends it. The list of kinds is closed, and each has its plain
 * word here and nowhere else. `time` carries the fields of a wait for a time, for a client that words them in its own zone.
 */
export const WAIT_CAUSE_KINDS = [
  'change',
  'date',
  'your_word',
  'paused',
  'stopped_product',
  'later_plan',
  'agents_at_once',
  'room',
  'test',
  'elsewhere',
  'release',
] as const
export type WaitCauseKind = (typeof WAIT_CAUSE_KINDS)[number]

export const WAIT_CAUSE_WORDS: Record<WaitCauseKind, string> = {
  change: causeInSentence(CAUSE_NAMES.change),
  date: causeInSentence(CAUSE_NAMES.date),
  your_word: causeInSentence(CAUSE_NAMES.you),
  paused: causeInSentence(CAUSE_NAMES.paused),
  stopped_product: causeInSentence(CAUSE_NAMES.line),
  later_plan: causeInSentence(CAUSE_NAMES.paused),
  agents_at_once: causeInSentence(CAUSE_NAMES.places),
  room: 'room',
  test: causeInSentence(CAUSE_NAMES.test_place),
  elsewhere: causeInSentence(CAUSE_NAMES.reviewer),
  release: causeInSentence(CAUSE_NAMES.release),
}

/** A thing a wait names. A work repo's change has the words of other work in place of its own. */
export const WaitRef = z.strictObject({
  kind: z.enum(['change', 'plan', 'gate', 'product']),
  /** `issue_<n>`, `<project>/<plan>`, `gate_<n>` or the product's name */
  id: z.string(),
  short: z.string(),
  title: z.string(),
  product: z.string().nullable(),
})
export type WaitRef = z.infer<typeof WaitRef>

export const WaitCause = z.strictObject({
  kind: z.enum(WAIT_CAUSE_KINDS),
  on: z.array(WaitRef),
  until: z.iso.datetime({ offset: true }).nullable(),
  /** `you`: only his word ends it */
  by: z.enum(['you', 'machine']),
  time: WaitTime.optional(),
})
export type WaitCause = z.infer<typeof WaitCause>

export const WaitCount = z.strictObject({
  kind: z.enum(WAIT_CAUSE_KINDS),
  words: z.string(),
  by: z.enum(['you', 'machine']),
  count: z.number().int().min(0),
})
export type WaitCount = z.infer<typeof WaitCount>

/** The waits counted by kind and by who ends them, the largest first. Every read that counts waits counts them here. */
export function countWaits(causes: readonly WaitCause[]): WaitCount[] {
  const counts = new Map<string, WaitCount>()
  for (const { kind, by } of causes) {
    const key = `${kind}|${by}`
    const found = counts.get(key)
    if (found) found.count += 1
    else counts.set(key, { kind, words: WAIT_CAUSE_WORDS[kind], by, count: 1 })
  }
  return [...counts.values()].sort(
    (a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.by.localeCompare(b.by),
  )
}

/** One line for a wait: its kind's word, the things it waits for by their short names and until when. */
export function waitCauseSentence(cause: WaitCause, options: WhenOptions = {}): string {
  const names = cause.on.map((ref) => ref.short).join(', ')
  const until = cause.until === null ? '' : `, until ${whenWords(cause.until, options)}`
  return `${WAIT_CAUSE_WORDS[cause.kind]}${names ? `: ${names}` : ''}${until}`
}

/** The sentence of a wait, without its closing full stop. */
export function waitTimeWords(cause: WaitTime, options: WhenOptions = {}): string {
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
