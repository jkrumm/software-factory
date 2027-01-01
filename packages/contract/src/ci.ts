import * as z from 'zod'

/** CI by window, from the stored runs (`readCi` of `apps/server/src/read/ci-window.ts`): one definition per figure. */

/** The window asked when none is given, the longest one, and how many earlier windows of the same hours stand beside it. */
export const CI_WINDOW_DEFAULT_HOURS = 12
export const CI_WINDOW_MAX_HOURS = 168
export const CI_BEFORE_DEFAULT = 3
export const CI_BEFORE_MAX = 7

export const CiQuery = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  before: z
    .string()
    .regex(/^[0-7]$/, 'a whole number of earlier windows, 0 to 7')
    .optional(),
  repo: z.string().min(1).max(100).optional(),
})
export type CiQuery = z.infer<typeof CiQuery>

const count = z.number().int().min(0)

export const CiGreenPr = z.strictObject({
  runs: count,
  medianMinutes: z.number().nullable(),
  /** the slowest of them, with its longest job (null: its jobs were not read with their names) */
  slowest: z
    .strictObject({
      runId: z.number().int(),
      minutes: z.number(),
      job: z.string().nullable(),
      jobMinutes: z.number().nullable(),
    })
    .nullable(),
  /** the job that was most often the longest one of a run, over the runs that name theirs */
  usualSlowestJob: z.strictObject({ name: z.string(), runs: count, medianMinutes: z.number() }).nullable(),
})

export const CiWindowFigures = z.strictObject({
  from: z.string(),
  to: z.string(),
  /** workflow runs created in the window that have ended, each once */
  runs: count,
  /** attempts that ended in a failure or a time out */
  red: count,
  cancelled: count,
  prRuns: count,
  prRed: count,
  /** minutes of the jobs that ran, in sum; a run with none stored adds nothing (`runsWithoutJobs`) */
  runnerMinutes: z.number(),
  runsWithoutJobs: count,
  /** Issues closed done or healed in the window */
  shipped: count,
  minutesPerShipped: z.number().nullable(),
  greenPr: CiGreenPr,
})
export type CiWindowFigures = z.infer<typeof CiWindowFigures>

/** A full run of the default branch (`FULL_CI_WORKFLOW`) that ended, with the commit it tested. */
export const CiBatchRun = z.strictObject({
  sha: z.string(),
  runId: z.number().int(),
  startedAt: z.string(),
  minutes: z.number(),
  conclusion: z.string(),
})

export const CiRepo = z.strictObject({
  repo: z.string(),
  /** the newest run of the repo the ledger holds ended then */
  storedThrough: z.string(),
  /** the asked window first, then the same hours of the earlier days */
  windows: z.array(CiWindowFigures),
  /** the full runs created in the asked window, newest first; absent: none */
  batches: z.array(CiBatchRun).optional(),
})

export const CiModel = z
  .strictObject({
    from: z.string(),
    to: z.string(),
    repos: z.array(CiRepo),
    /** what the figures do not hold */
    notes: z.array(z.string()),
  })
  .meta({ id: 'CiModel' })
export type CiModel = z.infer<typeof CiModel>
