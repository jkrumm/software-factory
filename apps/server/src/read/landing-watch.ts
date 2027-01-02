import type { SQL } from 'bun'
import type { LandingWatch } from '../domains/team/throughput-manager-wakes.ts'
import { type LandingInput, readLanding } from './landing-figures.ts'
import { BATCH_DUE_MS } from './landing-rules.ts'
import { loadOpenProjects } from './work.ts'

/**
 * The Throughput Manager's view of the landing rules: every repo with a batch or a release cadence, work repos never
 * (`landing-figures.ts` counts them; this picks what its wakes, its packet and its figure read).
 */

const DAY_MS = 24 * 3_600_000

type Self = LandingInput['self']

/** The 7 days before `now` per ruled repo. */
export async function readLandingWatch(sql: SQL, now: Date, self?: Self): Promise<LandingWatch[]> {
  const open = await loadOpenProjects(sql)
  const from = new Date(now.getTime() - 7 * DAY_MS)
  const { model, broken } = await readLanding(sql, { now, from, before: 0, open, self })
  const today = now.toISOString().slice(0, 10)
  return [...broken].map(([repo, rules]) => {
    const own = model.repos.find((one) => one.repo === repo)
    return {
      repo,
      overdue: rules.overdue.map((landed) => new Date(landed.getTime() + BATCH_DUE_MS)),
      red: rules.red,
      unnamed: rules.unnamed,
      days: (own?.days ?? []).filter((day) => day.day < today).slice(-2),
      letThroughShare: own?.window.letThroughShare ?? null,
    }
  })
}

/** CI minutes per landed change and minutes the default branch was red, over the ruled repos together. */
export interface LandingFigure {
  ciMinutesPerChange: number | null
  redMinutes: number
}

/** The member's figure: the last 24 hours and the 24 before. */
export async function readLandingMemberFigure(
  sql: SQL,
  now: Date,
  self?: Self,
): Promise<LandingFigure & { before: LandingFigure }> {
  const open = await loadOpenProjects(sql)
  const from = new Date(now.getTime() - DAY_MS)
  const { ruled } = await readLanding(sql, { now, from, before: 1, open, self })
  const of = (figures: LandingFigure): LandingFigure => ({
    ciMinutesPerChange: figures.ciMinutesPerChange,
    redMinutes: Math.round(figures.redMinutes),
  })
  if (!ruled.before) throw new Error('the landing figures of the day before were not read')
  return { ...of(ruled.window), before: of(ruled.before) }
}
