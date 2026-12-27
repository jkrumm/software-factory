import * as z from 'zod'
import { isStorable } from './storable.ts'

/** What held the factory back in an hour, in the order the rule looks (`domains/improve/limit-hour.ts`); the first that fits wins. */
export const LIMIT_KINDS = [
  'quiet',
  'idle',
  'memory',
  'accounts',
  'places',
  'merge',
  'ci',
  'processor',
  'ramp',
  'other',
  'unknown',
] as const
export type LimitKind = (typeof LIMIT_KINDS)[number]

/** How a screen names a project: its product, null for a work repo or a project nobody knows, which are not named. */
export interface ProductsNamed {
  productOf(project: string): string | null
}

interface LimitNowNames {
  product?: string | null
  count?: { places: number; ruled: boolean } | null
}

/** How the words of a limit that is a rule of the owner's own begin: raising or dropping it is an act of his that helps. */
export const HIS_RULE_WORDS = 'your rule:'

const places = (n: number): string => (n === 1 ? '1 place' : `${n} places`)

/** Each kind in words short enough for a headline, as the limit of this minute says it. */
const LIMIT_NOW_WORDS: Record<LimitKind, (names: LimitNowNames) => string> = {
  quiet: () => 'your quiet window',
  idle: () => 'nothing waiting',
  memory: () => "the mini's memory",
  accounts: () => 'the account windows',
  places: ({ product, count }) => {
    if (!count) return product ? `the places of ${product}` : 'the places of a repo'
    const words = `${places(count.places)} for ${product ?? 'a repo'}`
    return count.ruled ? `${HIS_RULE_WORDS} ${words}` : words
  },
  merge: ({ product }) => (product ? `the merge line of ${product}` : 'a merge line'),
  ci: () => 'the CI runners',
  processor: () => "the mini's processor",
  ramp: () => 'the pace of starts',
  other: () => 'no single limit',
  unknown: () => 'not known',
}

export const limitNowWords = (kind: LimitKind, names: LimitNowNames = {}): string => LIMIT_NOW_WORDS[kind](names)

/** The sets of samples this far back judge the limit of this minute (`domains/improve/limit-now.ts`). */
export const LIMIT_NOW_WINDOW_MS = 30 * 60_000
/** With no set of samples for this long nothing is known; a stored look as old says nothing either. */
export const LIMIT_NOW_STALE_MS = 15 * 60_000

export const LIMIT_HOURS = 24
export const LIMIT_HOURS_MAX = 2000

/** An hour in UTC as `limit correct` takes it: `2026-12-25T13`, or the same with `:00` and `Z`. */
export const LimitHourKey = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}(:00(:00(\.000)?)?)?Z?$/, 'an hour in UTC, like 2026-12-25T13')
  .refine((text) => !Number.isNaN(Date.parse(`${text.slice(0, 13)}:00:00Z`)), 'no such hour')

/** The start of a `LimitHourKey`'s hour. */
export const hourOfKey = (key: string): Date => new Date(`${key.slice(0, 13)}:00:00.000Z`)

export const LimitCorrectBody = z
  .strictObject({
    /** what held the factory in that hour */
    kind: z.enum(LIMIT_KINDS),
    /** how it is known, in one sentence */
    why: z.string().trim().min(1).max(1000).refine(isStorable, 'holds a NUL or a lone surrogate'),
  })
  .meta({ id: 'LimitCorrectBody' })
export type LimitCorrectBody = z.infer<typeof LimitCorrectBody>

/** What the verdict was judged from: the hour's samples of the reasons, its merge windows and its CI jobs. */
export const LimitParts = z.object({
  /** the sets of `wait_samples` in the hour */
  sets: z.number().int(),
  /** the median number of waiting Issues of a set */
  waiting: z.number(),
  /** per refusal kind, the Issues of all sets it holds as first reason, and at all */
  kinds: z.record(z.string(), z.object({ first: z.number().int(), any: z.number().int() })),
  /** per project, the waiting Issues of all sets */
  projects: z.record(z.string(), z.number().int()),
  /** the lanes that were full in the hour */
  lanes: z.array(z.string()),
  /** the refusal kind that was most often a first reason */
  leading: z.string().nullable(),
  /** the project whose merge window was held longest while another land of it waited, and for how many minutes */
  merge: z.object({ project: z.string(), minutes: z.number() }).nullable(),
  /** the project whose places held the hour (a `places` verdict), and whether the owner's cap set them; absent on hours judged before this field */
  places: z.object({ project: z.string(), ruled: z.boolean() }).nullable().optional(),
  ci: z.object({
    minutesAtCap: z.number(),
    cap: z.number().int(),
    /** runs of the hour whose jobs were not read when it was judged */
    unreadRuns: z.number().int(),
  }),
})
export type LimitParts = z.infer<typeof LimitParts>

export const LimitHourView = z.object({
  /** the hour's start, UTC */
  hour: z.string(),
  /** false: the rule has not judged this hour; its fields from `kind` to `ruleVersion` are null */
  judged: z.boolean(),
  kind: z.enum(LIMIT_KINDS).nullable(),
  figure: z.number().nullable(),
  unit: z.string().nullable(),
  threshold: z.number().nullable(),
  since: z.string().nullable(),
  share: z.number().nullable(),
  second: z.enum(LIMIT_KINDS).nullable(),
  parts: LimitParts.nullable(),
  ruleVersion: z.number().int().nullable(),
  /** what a person or an agent said instead; the rule's verdict stays beside it */
  corrected: z.object({ kind: z.enum(LIMIT_KINDS), why: z.string(), by: z.string(), at: z.string() }).nullable(),
})
export type LimitHourView = z.infer<typeof LimitHourView>

export const LimitsQuery = z.object({ hours: z.coerce.number().int().min(1).max(LIMIT_HOURS_MAX).optional() })

/** The last `hours` hours that have ended, newest first. */
export const LimitsView = z
  .object({ hours: z.number().int(), readAt: z.string(), limits: z.array(LimitHourView) })
  .meta({ id: 'LimitsView' })
export type LimitsView = z.infer<typeof LimitsView>

export const LimitReply = z.object({ limit: LimitHourView }).meta({ id: 'LimitReply' })
export type LimitReply = z.infer<typeof LimitReply>
