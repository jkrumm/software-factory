import * as z from 'zod'

/**
 * What the landing rules are judged by, per repo and UTC day (`apps/server/src/read/landing-figures.ts`):
 * `GET /v1/landing`, `factory read landing`.
 */

/** A window, and the days compared with it, may each be this long; the ledgers behind the figures keep 30 days. */
export const LANDING_MAX_DAYS = 30

const moment = z.union([z.iso.date(), z.iso.datetime({ offset: true })])

export const LandingQuery = z.object({
  from: moment.optional(),
  to: moment.optional(),
  before: z
    .string()
    .regex(/^([0-9]|[12][0-9]|30)$/, 'a whole number of days before the window, 0 to 30')
    .optional(),
  repo: z.string().min(1).max(100).optional(),
})
export type LandingQuery = z.infer<typeof LandingQuery>

const count = z.number().int().min(0)
const amount = z.number().min(0)

export const LandingFigures = z.strictObject({
  /** Issues closed done or healed */
  changes: count,
  /** runner minutes of the CI runs created in the span, every attempt */
  ciMinutes: amount,
  /** null: no change landed */
  ciMinutesPerChange: amount.nullable(),
  /** the green pull request runs of the CI workflow: how many, and their minutes from start to result */
  quickRuns: count,
  quickMedianMinutes: amount.nullable(),
  quickP90Minutes: amount.nullable(),
  /** minutes a CI run of the default branch was red and no later one had turned it green */
  redMinutes: amount,
  /** red attempts of the CI workflow on pull requests */
  redRuns: count,
  /** of those: the same commit passed too, or each test it failed on failed on another branch within a day */
  redNotOwn: count,
  redNotOwnShare: amount.nullable(),
  /** successful release and deploy workflow runs; this server's own repo: its deploys that went live */
  releases: count,
  /** minutes of the checks agents ran in a slot on the mini */
  miniTestMinutes: amount,
  /** hours lead sessions ran, from the host samples */
  agentHours: amount,
  changesPerAgentHour: amount.nullable(),
  /** merge windows that merged */
  landings: count,
  /**
   * landed changes with no finished full run in time (the repo's `batch.after` plus an hour); null here and below: no repo
   * of the row has a `batch`
   */
  batchOverdue: count.nullable(),
  /** minutes a full run was red and no change was named for it, until one was, it was flaky or a full run passed */
  redUnnamedMinutes: amount.nullable(),
  /** changes a red batch named: the quick check let them through */
  letThrough: count.nullable(),
  /** of `landings`; null also where nothing landed */
  letThroughShare: amount.nullable(),
  /** releases beyond one a cadence, those that may not wait left out; null: no repo of the row has `deploy.cadence` */
  releasesOverCadence: count.nullable(),
  /** at the span's end: minutes since a full run passed a commit that is not live; null: no batch, cadence or release */
  liveBehindGreenMinutes: amount.nullable(),
  /** processor hours of checks that stayed on the mini for a cause a repo or the factory can remove */
  movableMiniHours: amount,
})
export type LandingFigures = z.infer<typeof LandingFigures>

export const LandingDay = LandingFigures.extend({ day: z.iso.date() })

export const LandingRepo = z.strictObject({
  repo: z.string(),
  window: LandingFigures,
  /** the `before` days that end where the window starts; null: none asked */
  before: LandingFigures.nullable(),
  /** the window by UTC day, oldest first; a day the window cuts holds its part of it */
  days: z.array(LandingDay),
})

export const LandingModel = z
  .strictObject({
    from: z.string(),
    to: z.string(),
    /** where the days compared with the window start; null: none asked */
    beforeFrom: z.string().nullable(),
    /** every repo of the answer together: counts and minutes add up, the quick check's figures are over all its runs */
    all: LandingRepo,
    repos: z.array(LandingRepo),
    notes: z.array(z.string()),
  })
  .meta({ id: 'LandingModel' })
export type LandingModel = z.infer<typeof LandingModel>
