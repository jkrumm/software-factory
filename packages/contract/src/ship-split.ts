import * as z from 'zod'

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

/** The shipped Issues of one UTC day. */
export const ShipSplitDay = z.strictObject({
  day: z.string().describe('a UTC day, YYYY-MM-DD'),
  planned: z.number().int().min(0),
  upkeep: UpkeepCounts,
})
export type ShipSplitDay = z.infer<typeof ShipSplitDay>

/** One project's window: the sums over `days`, so `planned` plus the sum of `upkeep` is the project's shipped count. */
export const ShipSplitProject = z.strictObject({
  project: z.string(),
  planned: z.number().int().min(0),
  upkeep: UpkeepCounts,
  days: z.array(ShipSplitDay),
})
export type ShipSplitProject = z.infer<typeof ShipSplitProject>

export const ShipSplitModel = z.strictObject({
  /** the window: the last `days` times 24 hours before `to` */
  from: z.string(),
  to: z.string(),
  /** the UTC days the window touches, oldest first; each project carries one entry per day */
  days: z.array(z.string()),
  projects: z.array(ShipSplitProject),
})
export type ShipSplitModel = z.infer<typeof ShipSplitModel>

/** A count of zero for every class. */
export const emptyUpkeep = (): UpkeepCounts => Object.fromEntries(UPKEEP_CLASSES.map((c) => [c, 0])) as UpkeepCounts
