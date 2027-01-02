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

/**
 * Which way a project tests and releases, per axis, derived from its file and the last seven days: `together` (a batch,
 * a release timer), `each` change by itself within the limit, `stated` (over the limit, the file says why), `open` (over
 * it and nothing says why) and, for releases, `none` (nothing deploys).
 */
export const SHIPPING_WAYS = ['together', 'each', 'stated', 'open', 'none'] as const
export type ShippingWay = (typeof SHIPPING_WAYS)[number]

/** Past this many minutes of CI a landed change, or of the check itself, testing every change needs a reason. */
const EACH_MAX_MINUTES = 5
/** Past this many changes shipped in seven days, releasing every change needs a reason. */
const EACH_MAX_SHIPPED = 20
/** Releases under this share of the changes shipped mean that releases carried several changes. */
const EACH_MIN_RELEASE_SHARE = 0.8
/** Under this many changes in seven days there are too few figures to judge. */
const JUDGED_MIN_SHIPPED = 5

const ShippingAnswer = z.strictObject({
  way: z.enum(SHIPPING_WAYS),
  /**
   * tests: the minutes a change takes, null with no run recorded; releases: in seven days, the changes shipped, or the
   * releases where the way is judged on them
   */
  figure: amount.nullable(),
  sentence: z.string(),
})
type ShippingAnswer = z.infer<typeof ShippingAnswer>

export const ProjectShipping = z.strictObject({ repo: z.string(), tests: ShippingAnswer, releases: ShippingAnswer })
export type ProjectShipping = z.infer<typeof ProjectShipping>

export interface ShippingInput {
  repo: string
  /** of `batch`; null: the file has none */
  batch: { changes: number; after: string } | null
  cadence: string | null
  deployMode: string
  noBatch: string | null
  noCadence: string | null
  /** the last seven days: changes shipped, CI runner minutes, the median minutes of the check (null: none recorded) */
  shipped: number
  ciMinutes: number
  checkMinutes: number | null
  /** the releases of the last seven days, as `LandingFigures.releases` counts them; 0 with a deploy: none is recorded */
  releases: number
}

const counted = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

const minutesWords = (minutes: number): string =>
  minutes < 1 ? 'under a minute' : counted(Math.round(minutes * 10) / 10, 'minute')

const UNIT_WORDS: Record<string, string> = { s: 'second', m: 'minute', h: 'hour', d: 'day' }

/** `2h` as `2 hours`. */
const spanWords = (duration: string): string =>
  counted(Number(duration.slice(0, -1)), UNIT_WORDS[duration.slice(-1)] ?? duration.slice(-1))

function testsOf(input: ShippingInput): ShippingAnswer {
  const perChange = input.shipped > 0 && input.ciMinutes > 0 ? input.ciMinutes / input.shipped : null
  const measured = [perChange, input.checkMinutes].filter((value) => value !== null)
  const figure = measured.length > 0 ? Math.round(Math.max(...measured) * 100) / 100 : null
  // the larger of the two is judged, and named for what it is: CI minutes add up jobs that run side by side
  const ofCi = perChange !== null && perChange > (input.checkMinutes ?? 0)
  const time = figure === null ? '' : minutesWords(figure)
  const takes = ofCi ? `cost ${time} of CI a change` : `take ${time}`
  if (input.batch)
    return {
      way: 'together',
      figure,
      sentence: `All tests run together: once for ${counted(input.batch.changes, 'change')} or after ${spanWords(input.batch.after)} at most`,
    }
  const before = 'All tests run before every change'
  if (input.shipped < JUDGED_MIN_SHIPPED)
    return {
      way: 'each',
      figure,
      sentence: `${before}: ${counted(input.shipped, 'change')} in seven days is too few to judge`,
    }
  if (figure === null) return { way: 'each', figure, sentence: `${before}: no run of them is recorded` }
  if (figure <= EACH_MAX_MINUTES) return { way: 'each', figure, sentence: `${before}: they ${takes}` }
  return input.noBatch === null
    ? { way: 'open', figure, sentence: `${before} and ${takes}: nothing says why not in batches` }
    : { way: 'stated', figure, sentence: `${before}, though they ${takes}: ${input.noBatch}` }
}

/** Over the limit a timer is asked for: `open` while the file does not say why there is none. */
function limitedReleases(
  input: ShippingInput,
  figure: number,
  said: { each: string; open: string; stated: string },
): ShippingAnswer {
  if (figure <= EACH_MAX_SHIPPED) return { way: 'each', figure, sentence: said.each }
  return input.noCadence === null
    ? { way: 'open', figure, sentence: `${said.open}: nothing says why not on a timer` }
    : { way: 'stated', figure, sentence: `${said.stated}: ${input.noCadence}` }
}

function releasesOf(input: ShippingInput): ShippingAnswer {
  const { shipped, releases } = input
  if (input.cadence !== null)
    return { way: 'together', figure: shipped, sentence: `Releases leave together, every ${spanWords(input.cadence)}` }
  const left = `${counted(releases, 'release')} in seven days`
  if (input.deployMode === 'none') {
    if (releases === 0)
      return { way: 'none', figure: shipped, sentence: 'Nothing is released: the project has no deploy' }
    const own = 'Its own workflow releases it'
    return limitedReleases(input, releases, {
      each: `${own}: ${left}`,
      open: `${own}, with ${left}`,
      stated: `${own}, with ${left}`,
    })
  }
  const changes = counted(shipped, 'change')
  // no release recorded says nothing of how many left, and a lead's own `make deploy` of another repo is none: the
  // sentence says what is recorded, not that nothing else left
  if (releases > 0 && releases < shipped * EACH_MIN_RELEASE_SHARE) {
    const carried = `${counted(releases, 'release')} recorded for ${changes} shipped in seven days`
    return limitedReleases(input, releases, { each: carried, open: carried, stated: carried })
  }
  const each = 'Every change is released by itself'
  const said = `${changes} shipped in seven days`
  return limitedReleases(input, shipped, {
    each: `${each}: ${said}`,
    open: `${each} and ${said}`,
    stated: `${each}, though ${said}`,
  })
}

export const shippingOf = (input: ShippingInput): ProjectShipping => ({
  repo: input.repo,
  tests: testsOf(input),
  releases: releasesOf(input),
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
    /** how every project that is no work repo tests and releases, by its file and the last seven days */
    shipping: z.array(ProjectShipping),
    notes: z.array(z.string()),
  })
  .meta({ id: 'LandingModel' })
export type LandingModel = z.infer<typeof LandingModel>
