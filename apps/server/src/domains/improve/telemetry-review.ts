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
