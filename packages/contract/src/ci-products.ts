import * as z from 'zod'

/**
 * CI by product (`apps/server/src/read/ci-products.ts`): the last 24 hours of `read ci` beside the three days before, and
 * for one product its jobs and test steps over seven days.
 */

export const CI_PRODUCT_JOB_DAYS = 7

export const CiProductsQuery = z.object({
  /** a product's repo: its jobs and test steps come with the table */
  repo: z.string().min(1).max(100).optional(),
})
export type CiProductsQuery = z.infer<typeof CiProductsQuery>

const count = z.number().int().min(0)

export const CiProductRow = z.strictObject({
  /** the project's name; `private`: the work repos, as one row */
  repo: z.string(),
  /** green pull request runs; a repo with none: green pushes to its default branch */
  greenRuns: count,
  /** of those in the last 24 hours, a push counted as its longest run (`read/ci-green.ts`); null: none */
  medianMinutes: z.number().nullable(),
  /** the median of the medians of the three days before; null: none of them had a green run */
  usualMinutes: z.number().nullable(),
  changeMinutes: z.number().nullable(),
  runs: count,
  red: count,
  minutesPerShipped: z.number().nullable(),
  /** the job that was most often the longest of a green run of the last 24 hours */
  slowestJob: z.strictObject({ name: z.string(), minutes: z.number() }).nullable(),
})
export type CiProductRow = z.infer<typeof CiProductRow>

export const CiProductJob = z.strictObject({
  name: z.string(),
  runs: count,
  medianMinutes: z.number(),
  /** its median on each of the seven days, oldest first; null: it ran in no green run that day */
  days: z.array(z.number().nullable()).length(CI_PRODUCT_JOB_DAYS),
})
export type CiProductJob = z.infer<typeof CiProductJob>

export const CiProductStep = z.strictObject({
  step: z.string(),
  machines: z.array(z.strictObject({ host: z.string(), medianMinutes: z.number(), runs: count })),
})
export type CiProductStep = z.infer<typeof CiProductStep>

export const CiProductsModel = z
  .strictObject({
    from: z.string(),
    to: z.string(),
    /** the row the line on Limits names: the one that got slowest, else the longest one; null: none had a green run */
    named: z.string().nullable(),
    /** slowest change first */
    rows: z.array(CiProductRow),
    /** null: none was asked, or the one asked has no row to open (the work repos) */
    detail: z.strictObject({ repo: z.string(), jobs: z.array(CiProductJob), steps: z.array(CiProductStep) }).nullable(),
  })
  .meta({ id: 'CiProductsModel' })
export type CiProductsModel = z.infer<typeof CiProductsModel>
