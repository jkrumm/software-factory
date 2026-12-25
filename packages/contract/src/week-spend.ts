import * as z from 'zod'

/**
 * Where the subscription week went (`readWeekSpend` of `apps/server/src/read/week-spend.ts`). A week is one weekly window
 * of every Max account, each ending at its own reset. A percent is of everything those windows gave: what was used and what
 * expired at the reset.
 */

/** What a session was, in the order a table lists them. */
export const WEEK_KINDS = ['built', 'upkeep', 'reviews', 'his own sittings', 'helpers', 'not known'] as const
export type WeekKind = (typeof WEEK_KINDS)[number]

export const NOT_KNOWN = 'not known'
export const WORK_REPO = 'work-repo'

export const WeekShare = z.strictObject({ key: z.string(), percent: z.number() })
export type WeekShare = z.infer<typeof WeekShare>

export const WeekAccount = z.strictObject({
  account: z.string(),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  /** weeks of a Max account this plan's week is */
  units: z.number(),
  /** percent of the window used, early resets added up (above 100 is possible); null when no reading says */
  usedPercent: z.number().nullable(),
  /** percent that expired at the reset; null while the window runs or when no reading says */
  unusedPercent: z.number().nullable(),
  /** below 1: the stored weights said more than the account used, so this account's parts were scaled by it */
  scaled: z.number().nullable(),
})
export type WeekAccount = z.infer<typeof WeekAccount>

export const WeekSeat = z.strictObject({
  seat: z.string(),
  /** finished changes of the week on this seat whose every session has a weight */
  changes: z.number().int(),
  medianPercent: z.number(),
})
export type WeekSeat = z.infer<typeof WeekSeat>

export const SubscriptionWeek = z.strictObject({
  /** 0 is the running week, 1 the last full one */
  back: z.number().int(),
  running: z.boolean(),
  accounts: z.array(WeekAccount),
  /** percent that expired unused; null when no account's reading says */
  unusedPercent: z.number().nullable(),
  /** percent not used yet; 0 in a full week */
  leftPercent: z.number(),
  /** each of these three adds up to 100 with `unusedPercent` and `leftPercent` */
  byProduct: z.array(WeekShare),
  byKind: z.array(WeekShare),
  byModel: z.array(WeekShare),
  seats: z.array(WeekSeat),
})
export type SubscriptionWeek = z.infer<typeof SubscriptionWeek>

export const WeekSpendModel = z
  .strictObject({
    generatedAt: z.iso.datetime(),
    /** why there are no figures: the usage database cannot be read; null when it was */
    unavailable: z.string().nullable(),
    weeks: z.array(SubscriptionWeek),
  })
  .meta({ id: 'WeekSpendModel' })
export type WeekSpendModel = z.infer<typeof WeekSpendModel>

export const WEEK_SPEND_MAX_WEEKS = 8
export const WEEK_SPEND_DEFAULT_WEEKS = 1

const WEEKS_TEXT = `a whole number of full weeks, 1 to ${WEEK_SPEND_MAX_WEEKS}`

/** `?weeks=4`: the full weeks to read beside the running one. */
export const WeekSpendQuery = z.object({
  weeks: z
    .string()
    .regex(/^[0-9]{1,2}$/, WEEKS_TEXT)
    .refine((text) => Number(text) >= 1 && Number(text) <= WEEK_SPEND_MAX_WEEKS, WEEKS_TEXT)
    .optional(),
})
export type WeekSpendQuery = z.infer<typeof WeekSpendQuery>
