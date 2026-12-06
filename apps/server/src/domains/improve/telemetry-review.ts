import { MAX_TEXT_CHARS } from '@software-factory/contract'
import type { WorkflowAnswer } from '../../kernel/workflows.ts'

/**
 * The telemetry review's rules, with no I/O: which products are asked, the week a call belongs to, what a finding is called
 * and what its signal says. `app/loops/telemetry-review.ts` makes the calls and files.
 */

export type TelemetryFinding = WorkflowAnswer<'telemetryReview'>['findings'][number]

/** The products the loop reviews, by project name: an opt-in list until the upkeep plans name them. */
export const TELEMETRY_PRODUCTS: readonly string[] = ['free-planning-poker', 'argo', 'email-gateway']

/** The days a review reads. */
const TELEMETRY_WINDOW_DAYS = 7
/** The most findings one product-week files (the request's `max`). */
export const TELEMETRY_MAX_FINDINGS = 5
/** The most the workflow may spend on one product-week, in US dollars (the request's `maxCostUsd`). */
export const TELEMETRY_MAX_COST_USD = 2
/** The product's open Issues the request lists, so a fault already filed is not found again. */
export const TELEMETRY_OPEN_LIMIT = 40

const DAY_MS = 86_400_000

/** A probe asks this long after an Issue's watch ended. */
const PROBE_AFTER_MS = DAY_MS
/** The most findings one probe files (the request's `max`). */
export const PROBE_MAX_FINDINGS = 3
/** A watch that ended longer ago than this is left to the weekly review: the daily beat sees each ended watch once in its day. */
const PROBE_LATEST_MS = 2 * DAY_MS

/** A watch of an Issue that ended with a verdict (passed or regressed), with the ship it followed. */
export interface EndedWatch {
  issue: string
  /** the project the change landed in */
  repo: string
  /** the commit the ship landed; null when its evidence names none */
  commit: string | null
  shippedAt: Date
  endedAt: Date
}

/** The watches a probe may follow at `now`: those that ended from 48 hours ago up to 24 hours ago. */
export const probeEndedBetween = (now: Date): { from: Date; to: Date } => ({
  from: new Date(now.getTime() - PROBE_LATEST_MS),
  to: new Date(now.getTime() - PROBE_AFTER_MS),
})

/** The UTC day of an instant, `2026-12-08`: one probe per product and day. */
export const dayOf = (at: Date): string => at.toISOString().slice(0, 10)

/** The subject a probe's call is claimed under (the weekly call's is the ISO week). */
export const probeSubject = (now: Date): string => `probe:${dayOf(now)}`

/** Whether a call is a probe's: its subject names a day, never a week. */
const isProbeSubject = (subject: string): boolean => subject.startsWith('probe:')

/** The ship a probe follows: the newest watch of the product that ended in the probe's span and names a commit; null when none. */
export function probeShipOf(watches: readonly EndedWatch[], product: string, now: Date): EndedWatch | null {
  const { from, to } = probeEndedBetween(now)
  let newest: EndedWatch | null = null
  for (const watch of watches) {
    if (watch.repo !== product || watch.commit === null || watch.commit.length < 7) continue
    if (watch.endedAt < from || watch.endedAt > to) continue
    if (newest === null || watch.endedAt > newest.endedAt) newest = watch
  }
  return newest
}

/** Whether a weekly review of the product was claimed in the last 24 hours and did not fail (a probe would read what it read). */
export const weeklyRanRecently = (
  calls: readonly { subject: string; claimedAt: Date; outcome: string | null }[],
  now: Date,
): boolean =>
  calls.some(
    (call) =>
      !isProbeSubject(call.subject) &&
      call.outcome !== 'failed' &&
      call.outcome !== 'rejected' &&
      call.claimedAt.getTime() > now.getTime() - PROBE_AFTER_MS,
  )

/** The window a probe reads: from the ship to now. */
export const probeWindowOf = (ship: EndedWatch, now: Date): { from: string; to: string } => ({
  from: ship.shippedAt.toISOString(),
  to: now.toISOString(),
})

/** The ISO 8601 week of a UTC instant, as `2026-W49`. */
export function isoWeekOf(at: Date): string {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()))
  // the Thursday of the week decides its year
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7))
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((day.getTime() - yearStart) / DAY_MS + 1) / 7)
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** The last seven days up to `now`. */
export const windowOf = (now: Date): { from: string; to: string } => ({
  from: new Date(now.getTime() - TELEMETRY_WINDOW_DAYS * DAY_MS).toISOString(),
  to: now.toISOString(),
})

const SERVICE_ARGUMENTS = ['service', 'service_name', 'serviceName', 'service.name'] as const

const wordOf = (text: string, keep: RegExp, max: number): string =>
  text
    .toLowerCase()
    .replace(keep, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '')

/** The service a finding is about: the one its query names, else the product. */
function serviceOf(finding: TelemetryFinding, product: string): string {
  for (const name of SERVICE_ARGUMENTS) {
    const value = finding.query?.arguments[name]
    if (typeof value === 'string' && value.trim() !== '') return wordOf(value, /[^a-z0-9._]+/g, 60) || product
  }
  return product
}

/**
 * What a finding is about, as the finder gate and intake know it: `telemetry:<type>:<service>:<slug>`. The same fault named in
 * another week's words under one service and title slug is the same key, so the gate's hold and intake's repeat rule apply.
 */
export const findingKey = (finding: TelemetryFinding, product: string): string =>
  ['telemetry', finding.type, serviceOf(finding, product), wordOf(finding.title, /[^a-z0-9]+/g, 60) || 'finding'].join(
    ':',
  )

/**
 * The figure a finding was filed against and the way it should go: the figure's `after` is the number now, and it should
 * fall back to `before` (down) unless `before` is the larger one (up). A finding with no figure has neither.
 */
export function figureOf(finding: TelemetryFinding): { figure: number | null; direction?: 'up' | 'down' } {
  if (!finding.figure) return { figure: null }
  return { figure: finding.figure.after, direction: finding.figure.before > finding.figure.after ? 'up' : 'down' }
}

const MAX_TITLE_CHARS = 512

export const signalTitle = (finding: TelemetryFinding): string => finding.title.slice(0, MAX_TITLE_CHARS)

/** The signal's words: what to change first, then what was read, the figure, the onset, the query that shows it again and the paths. */
export function signalText(input: { finding: TelemetryFinding; product: string; week: string }): string {
  const { finding } = input
  const lines = [
    finding.ask,
    '',
    `Evidence: ${finding.evidence}`,
    finding.figure
      ? `Figure: ${finding.figure.name}, ${finding.figure.before} before and ${finding.figure.after} now (${finding.figure.unit}, ${finding.figure.window}).`
      : null,
    finding.onset
      ? `Onset: ${finding.onset.at}${finding.onset.commit ? `, commit ${finding.onset.commit}` : ''}.`
      : null,
    finding.query ? `Query: ${finding.query.tool} ${JSON.stringify(finding.query.arguments)}` : null,
    finding.paths.length > 0 ? `Paths: ${finding.paths.join(', ')}` : null,
    '',
    `Telemetry review of ${input.product}, ${input.week}: type ${finding.type}, severity ${finding.severity}.`,
  ]
  return lines
    .filter((line) => line !== null)
    .join('\n')
    .slice(0, MAX_TEXT_CHARS)
}
