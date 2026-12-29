import * as z from 'zod'
import { SEEN_BY } from './seen-by.ts'

/**
 * What shipped, split into planned work and upkeep, per project and UTC day (`readShipSplit` of `apps/server/src/read/ship-split.ts`).
 * Shipped is the digest's one meaning: closed done or healed. Planned is an Issue a plan row filed or adopted. Every other
 * shipped Issue is upkeep, in the one class its origin and finder give it.
 */

/** The loops that file findings as Issues (`loop_findings`); each is an upkeep class of its own. */
export const FINDER_LOOPS = ['friction', 'hygiene', 'selfwatch', 'throughput', 'retro', 'telemetry', 'basalt'] as const
export type FinderLoop = (typeof FINDER_LOOPS)[number]

/** The classes of upkeep, in the order a table lists them. */
export const UPKEEP_CLASSES = ['you', 'alerts', 'outside', ...FINDER_LOOPS, 'leads', 'other'] as const
export type UpkeepClass = (typeof UPKEEP_CLASSES)[number]

/** A class in a person's word. */
export const UPKEEP_WORDS: Record<UpkeepClass, string> = {
  you: 'filed by the owner',
  alerts: 'alerts',
  outside: 'from GitHub and feedback',
  friction: 'friction findings',
  hygiene: 'hygiene findings',
  selfwatch: 'selfwatch findings',
  throughput: 'throughput findings',
  retro: 'retro findings',
  telemetry: 'telemetry findings',
  basalt: 'basalt bumps',
  leads: "leads' follow-ups",
  other: 'other',
}

export const UpkeepCounts = z.record(z.enum(UPKEEP_CLASSES), z.number().int().min(0))
export type UpkeepCounts = z.infer<typeof UpkeepCounts>

/** The shipped Issues by who can see the change, as their last ship says it; `notSaid` where it holds no word. */
export const SeenCounts = z.strictObject({
  ...(Object.fromEntries(SEEN_BY.map((word) => [word, z.number().int().min(0)])) as Record<
    (typeof SEEN_BY)[number],
    z.ZodNumber
  >),
  notSaid: z.number().int().min(0),
})
export type SeenCounts = z.infer<typeof SeenCounts>

/** The shipped Issues of one UTC day. */
export const ShipSplitDay = z.strictObject({
  day: z.string().describe('a UTC day, YYYY-MM-DD'),
  planned: z.number().int().min(0),
  upkeep: UpkeepCounts,
  /** who can see them: its sum is `planned` plus the sum of `upkeep` */
  seen: SeenCounts,
})
export type ShipSplitDay = z.infer<typeof ShipSplitDay>

/** One project's calendar week (Monday, UTC), as far as the window reaches into it. */
export const ShipSplitWeek = z.strictObject({
  week: z.string().describe('the Monday of the week, YYYY-MM-DD'),
  seen: SeenCounts,
  /** of the words in `seen`, the ones the factory set because the lead said none */
  seenByCode: z.number().int().min(0),
})
export type ShipSplitWeek = z.infer<typeof ShipSplitWeek>

/** A count of zero for every word. */
export const emptySeen = (): SeenCounts =>
  Object.fromEntries([...SEEN_BY, 'notSaid'].map((word) => [word, 0])) as SeenCounts

/** Where shipped changes went: one product's undertaking (a plan; null: none), one count per day of `days`. */
export const ShipWent = z.strictObject({
  product: z.string(),
  /** the product's first project: where its row leads */
  project: z.string(),
  plan: z.string().nullable(),
  counts: z.array(z.number().int().min(0)),
})
export type ShipWent = z.infer<typeof ShipWent>

/** One project's window: the sums over `days`, so `planned` plus the sum of `upkeep` is the project's shipped count. */
export const ShipSplitProject = z.strictObject({
  project: z.string(),
  planned: z.number().int().min(0),
  upkeep: UpkeepCounts,
  days: z.array(ShipSplitDay),
  weeks: z.array(ShipSplitWeek),
})
export type ShipSplitProject = z.infer<typeof ShipSplitProject>

export const ShipSplitModel = z
  .strictObject({
    /** the window: the last `days` times 24 hours before `to` */
    from: z.string(),
    to: z.string(),
    /** the UTC days the window touches, oldest first; each project carries one entry per day */
    days: z.array(z.string()),
    projects: z.array(ShipSplitProject),
    /** the same changes by product and undertaking, the largest first */
    went: z.array(ShipWent),
  })
  .meta({ id: 'ShipSplitModel' })
export type ShipSplitModel = z.infer<typeof ShipSplitModel>

/** The longest window `GET /v1/ship-split` reads, as long as `read done` reaches back. */
export const SHIP_SPLIT_MAX_DAYS = 31
export const SHIP_SPLIT_DEFAULT_DAYS = 7

/** `?days=14`: a whole number of days, 1 to 31 (a query is text, so the number is read by the route). */
export const ShipSplitQuery = z.object({
  days: z
    .string()
    .regex(/^[0-9]{1,2}$/, 'a whole number of days, 1 to 31')
    .refine((text) => Number(text) >= 1 && Number(text) <= SHIP_SPLIT_MAX_DAYS, 'a whole number of days, 1 to 31')
    .optional(),
})
export type ShipSplitQuery = z.infer<typeof ShipSplitQuery>

/** A count of zero for every class. */
export const emptyUpkeep = (): UpkeepCounts => Object.fromEntries(UPKEEP_CLASSES.map((c) => [c, 0])) as UpkeepCounts
