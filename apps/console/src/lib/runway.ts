// The Pulse's runway as pure functions over the runway model (`GET /v1/pulse`'s `runway`). Nothing here fetches or draws.
import { type RunwayFigure, type RunwayModel, type RunwayProject, runwayRangeWords } from '@software-factory/contract'
import { format } from './format.ts'

const DAY_MS = 86_400_000

/** A project under this many days is the one to plan for. */
const PLAN_UNDER_DAYS = 1

const queuedOf = (figure: Pick<RunwayFigure, 'running' | 'ready' | 'blocked'>): number =>
  figure.running + figure.ready + figure.blocked

/** The Issues shipped over the last `days` UTC days, today's part included. */
export const shippedIn = (figure: Pick<RunwayFigure, 'shipped'>, days: number): number =>
  figure.shipped.slice(-days).reduce((sum, day) => sum + day.count, 0)

/** The shortest first: by the low end, then the high end (no upper end last), then the name. No pace at all is last. */
function byRunway(a: RunwayProject, b: RunwayProject): number {
  const ends = (p: RunwayProject) => [p.days?.low ?? Infinity, p.days?.high ?? Infinity] as const
  const [aLow, aHigh] = ends(a)
  const [bLow, bHigh] = ends(b)
  if (aLow !== bLow) return aLow < bLow ? -1 : 1
  if (aHigh !== bHigh) return aHigh < bHigh ? -1 : 1
  return a.project.localeCompare(b.project)
}

/**
 * The projects in two parts. `queued` holds work and stands shortest runway first. `dry` holds none, so it is shorter than
 * any of them: the one that shipped most in 7 days is first, as it is the one that most likely needs a plan.
 */
export function runwayRows(model: Pick<RunwayModel, 'projects'>): { dry: RunwayProject[]; queued: RunwayProject[] } {
  const queued = model.projects.filter((p) => queuedOf(p) > 0).sort(byRunway)
  const dry = model.projects
    .filter((p) => queuedOf(p) === 0)
    .sort((a, b) => shippedIn(b, 7) - shippedIn(a, 7) || a.project.localeCompare(b.project))
  return { dry, queued }
}

export const runwayWords = (figure: Pick<RunwayFigure, 'running' | 'ready' | 'blocked' | 'days'>): string => {
  if (queuedOf(figure) === 0) return 'No work left'
  return figure.days === null ? 'No pace' : runwayRangeWords(figure.days)
}

/** Under a day of work, or none at all: the one to plan for. No pace says nothing about how long. */
export const planNext = (figure: Pick<RunwayFigure, 'running' | 'ready' | 'blocked' | 'days'>): boolean =>
  queuedOf(figure) === 0 || (figure.days !== null && figure.days.low < PLAN_UNDER_DAYS)

export const planCommand = (project: string): string => `/plan ${project}`

const utcDay = (at: number): number => Math.floor(at / DAY_MS)

/** The day in words as the model counts it, in UTC: today, tomorrow, the weekday within a week, else the date. */
function dayWords(at: number, now: number): string {
  const ahead = utcDay(at) - utcDay(now)
  if (ahead <= 0) return 'today'
  if (ahead === 1) return 'tomorrow'
  return ahead < 7 ? format.date(at, 'weekday', { timeZone: 'UTC' }) : format.date(at, 'day', { timeZone: 'UTC' })
}

/** When it runs out, over both paces: "runs out today", "runs out tomorrow to Sat"; null with no pace or nothing queued. */
export function dryWords(figure: Pick<RunwayFigure, 'paces'>, now: number): string | null {
  const dry = figure.paces
    .flatMap((pace) => (pace.dryAt === null ? [] : [Date.parse(pace.dryAt)]))
    .sort((a, b) => a - b)
  const first = dry[0]
  const last = dry.at(-1)
  if (first === undefined || last === undefined) return null
  const from = dayWords(first, now)
  const to = dayWords(last, now)
  return from === to ? `runs out ${from}` : `runs out ${from} to ${to}`
}

/** The width of every bar's track in days: the longest runway shown, and never less than the day that asks for a plan. */
export const trackDays = (rows: readonly Pick<RunwayFigure, 'days'>[]): number =>
  Math.max(PLAN_UNDER_DAYS, ...rows.map((row) => row.days?.high ?? row.days?.low ?? 0))

const issues = (count: number, one: string, many: string): string =>
  count === 1 ? `1 Issue ${one}` : `${count} Issues ${many}`

/**
 * What is held behind his items; with no item behind it, by a hold he set, which the server's own read never says, as it
 * counts an item for every such Issue. A switch of his own is in neither.
 */
function heldWords(count: number, items: number): string {
  if (items === 0) return issues(count, 'is held by what you set', 'are held by what you set')
  const behind = items === 1 ? 'item' : 'items'
  return issues(count, `is held behind your ${items} ${behind}`, `are held behind your ${items} ${behind}`)
}

/**
 * The one line under the block: what waits for a date or behind his `items`, which is in no runway; null with neither.
 */
export function laterLine(later: RunwayModel['later'], items: number): string | null {
  const dated = later.filter((one) => one.kind === 'date')
  const held = later.filter((one) => one.kind === 'owner').length
  const next = dated.find((one) => one.date !== null)?.date
  const when = next ? ` (next ${format.date(Date.parse(next), 'day', { timeZone: 'UTC' })})` : ''
  const parts = [
    dated.length > 0 ? `${issues(dated.length, 'waits for a date', 'wait for a date')}${when}` : null,
    held > 0 ? heldWords(held, items) : null,
  ].filter((part) => part !== null)
  return parts.length === 0 ? null : `Not in these figures: ${parts.join(' · ')}`
}
