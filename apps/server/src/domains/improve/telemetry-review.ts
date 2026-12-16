import { MAX_TEXT_CHARS, type WaitKind } from '@software-factory/contract'
import type { WorkflowAnswer, WorkflowRequest } from '../../kernel/workflows.ts'

/**
 * The telemetry review's rules, with no I/O: what an upkeep plan lets it file, the week a call belongs to, what a finding is called
 * and what its signal says. `app/loops/telemetry-review.ts` makes the calls and files.
 */

export type TelemetryFinding = WorkflowAnswer<'telemetryReview'>['findings'][number]

/** The plan folder that opts a product in: a project is reviewed while `docs/plan/upkeep/plan.md` is on its default branch. */
export const UPKEEP_PLAN = 'upkeep'
export const upkeepPlanId = (project: string): string => `${project}/${UPKEEP_PLAN}`

/** What the loop reads of an upkeep plan's `plan.md`: the owner sets both, never the code. */
export interface UpkeepBounds {
  /** Issues a week the member may file into the plan (Appetite), at most `TELEMETRY_MAX_FINDINGS` */
  budget: number
  /** the list items of Bounds, as written */
  noGos: string[]
  /** the Bound line of Destination in the one form the review reads; null when it states none */
  bound: UpkeepBound | null
  /** the plan has a Bound line that is neither that form nor "none" */
  boundUnread: boolean
}

/** "no route above <factor> times its <medianDays>-day median for <reads> daily reads" */
export type UpkeepBound = NonNullable<WorkflowRequest<'telemetryReview'>['bound']>

/** The lines under `## <name>` up to the next heading of that level; null when the body has no such heading. */
function sectionOf(body: string, name: string): string[] | null {
  const lines = body.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim().toLowerCase() === `## ${name.toLowerCase()}`)
  if (start < 0) return null
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^##?\s/.test(line))
  return end < 0 ? rest : rest.slice(0, end)
}

/** The list items of a section's lines, each with the indented lines that continue it. */
function itemsOf(lines: readonly string[]): string[] {
  const items: string[] = []
  let inItem = false
  for (const line of lines) {
    const item = /^[-*]\s+(.+)$/.exec(line)?.[1]
    if (item) items.push(item.trim())
    else if (inItem && /^\s+\S/.test(line)) items[items.length - 1] += ` ${line.trim()}`
    inItem = item !== undefined || (inItem && /^\s+\S/.test(line))
  }
  return items
}

const READ_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven']
const BOUND_FORM = new RegExp(
  `no route above (\\d+(?:\\.\\d+)?) times its (\\d{1,2})-day median for (${READ_WORDS.join('|')}|\\d) daily reads?`,
  'i',
)

/** The Destination section's Bound line. A plan without a readable one is reviewed as before, so this never refuses a plan. */
function boundOf(body: string): Pick<UpkeepBounds, 'bound' | 'boundUnread'> {
  const line = itemsOf(sectionOf(body, 'Destination') ?? []).find((item) => /^bound:/i.test(item))
  if (line === undefined) return { bound: null, boundUnread: false }
  const [, factorText, daysText, readsText] = BOUND_FORM.exec(line) ?? []
  const factor = Number(factorText)
  const medianDays = Number(daysText)
  const word = READ_WORDS.indexOf(readsText?.toLowerCase() ?? '')
  const reads = word < 0 ? Number(readsText) : word + 1
  // a missing number is NaN, which is in no range
  if (factor >= 1.1 && factor <= 100 && medianDays >= 1 && medianDays <= 28 && reads >= 1 && reads <= 7)
    return { bound: { factor, medianDays, reads }, boundUnread: false }
  return { bound: null, boundUnread: !/\bnone\b/i.test(line) }
}

/**
 * The weekly budget, the no-gos and the Bound of a `plan.md` body; a string says why the budget or the no-gos cannot be
 * read, and then nothing is filed.
 */
export function upkeepBoundsOf(body: string): UpkeepBounds | string {
  const budget = sectionOf(body, 'Appetite')
    ?.map((line) => /^\s*[-*]\s*Issues a week:\s*(\d+)/i.exec(line)?.[1])
    .find(Boolean)
  if (budget === undefined) return 'its Appetite names no "Issues a week: <n>"'
  const bounds = sectionOf(body, 'Bounds')
  if (bounds === null) return 'it has no Bounds section'
  const noGos = itemsOf(bounds)
  if (noGos.length === 0) return 'its Bounds list no "- <no-go>" item'
  return { budget: Math.min(Number(budget), TELEMETRY_MAX_FINDINGS), noGos, ...boundOf(body) }
}

/** A no-go that says "any file an open row ... names" stands for those rows' paths, not for its words. */
const OPEN_ROWS = /\bopen rows?\b/i
/** Words that name no area: articles, and the scaffolding every path has. */
const FILLER = new Set(
  'a an the any all and or of data file files path paths apps packages src lib ts tsx js json md yaml yml'.split(' '),
)
/** Words too common in paths to name an area alone: an entry made of these only needs one path that names them all. */
const GENERIC = new Set(['api', 'public', 'send', 'gate', 'health', 'ingestion', 'code', 'service', 'flow', 'logic'])

const wordsOf = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

/** `payments` also names `payment`; a word of four letters or more also names what starts with it (`auth`, `authz`). */
function names(word: string, pathWord: string): boolean {
  const stem = word.length > 3 ? word.replace(/s$/, '') : word
  return stem.length >= 4 ? pathWord.startsWith(stem) : pathWord === stem
}

/** A path without a leading `./`, a line number, a trailing glob or punctuation. */
const trimmedPath = (path: string): string =>
  path
    .replace(/^\.\//, '')
    .replace(/(:\d+)+$/, '')
    .replace(/(\/\*+)?[/.,:;]*$/, '')

/** Whether one path is the other or lies under it. */
const overlaps = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

/** A word with a slash or a file ending: a path in free text. */
const PATH_IN_TEXT =
  /[\w@.-]+(?:\/[\w@.*-]+)+\/?|\b[\w-]+\.(?:ts|tsx|js|json|md|yaml|yml|sql|go|py|sh|css|astro|swift)\b/g

/** The paths a plan row's or a no-go's free text names. */
export const pathsNamedIn = (text: string): string[] => (text.match(PATH_IN_TEXT) ?? []).map(trimmedPath)

/**
 * Whether one path falls under a no-go that is not the open-row one, matched on the wide side (an idea too many costs less
 * than an Issue in a no-go area): the path lies under one the entry names, or names any area word of the entry
 * (`the Garmin health ingestion path`: `garmin`), or, for an entry of common words only, all of them (`a public API`).
 * No word is ever taken out for looking like a path: `client/server` still names `client`.
 */
function under(path: string, noGo: string): boolean {
  if (pathsNamedIn(noGo).some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return true
  const words = wordsOf(noGo).filter((word) => !FILLER.has(word))
  if (words.length === 0) return false
  const inPath = wordsOf(path)
  const named = (word: string): boolean => inPath.some((other) => names(word, other))
  const areas = words.filter((word) => !GENERIC.has(word))
  return areas.length > 0 ? areas.some(named) : words.every(named)
}

/**
 * The no-go a finding's paths fall under, or null; the open-row entry stands for `owned`. A finding with no path falls
 * under none: the request carried the no-gos to the workflow too.
 */
export function noGoOf(paths: readonly string[], noGos: readonly string[], owned: readonly string[]): string | null {
  const seen = paths.map(trimmedPath).filter(Boolean)
  const ownedPaths = owned.map(trimmedPath).filter(Boolean)
  for (const noGo of noGos) {
    if (OPEN_ROWS.test(noGo)) {
      if (seen.some((path) => ownedPaths.some((other) => overlaps(path, other)))) return noGo
      continue
    }
    if (seen.some((path) => under(path, noGo))) return noGo
  }
  return null
}

/** Monday 00:00 UTC of the ISO week `at` lies in: the weekly budget counts from here. */
export function isoWeekStart(at: Date): Date {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()))
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() || 7) - 1))
  return day
}

/** The days a review reads. */
const TELEMETRY_WINDOW_DAYS = 7
/** The most findings one product-week files (the request's `max`). */
export const TELEMETRY_MAX_FINDINGS = 5
/** The most the workflow may spend on one product-week, in US dollars (the request's `maxCostUsd`). */
export const TELEMETRY_MAX_COST_USD = 2
/** The product's open Issues the request lists, so a fault already filed is not found again; an asleep one is left out. */
export const TELEMETRY_OPEN_LIMIT = 40

const DAY_MS = 86_400_000

/** A wait this old on the clock, a pause or a machine stall means nobody is working on the fault today. */
export const ASLEEP_AFTER_MS = DAY_MS
/** The clock, the owner's pause and the machine stalls; a dependency, decision, review, errand or external wait still covers. */
export const ASLEEP_REASONS: ReadonlySet<string> = new Set<WaitKind>([
  'timer',
  'paused',
  'wall',
  'unreported',
  'blocked',
  'lead_gone',
  'regressed',
])

/** Whether an open Issue in this wait no longer counts as covering a fault. */
export const isAsleep = (wait: { reason: string; since: Date } | null, now: Date): boolean =>
  wait !== null && ASLEEP_REASONS.has(wait.reason) && now.getTime() - wait.since.getTime() >= ASLEEP_AFTER_MS

/** The most left-out Issues a finding's signal names. */
const ASLEEP_NAMED = 5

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

/**
 * The signal's words: what to change first, then what was read, the figure, the onset, the query that shows it again, the
 * paths, and the asleep Issues the review's list left out (one of them may own this fault).
 */
export function signalText(input: {
  finding: TelemetryFinding
  product: string
  week: string
  asleep?: readonly string[]
}): string {
  const { finding, asleep = [] } = input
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
    asleep.length > 0
      ? `Open and not moving, left out of the review's list: ${asleep.slice(0, ASLEEP_NAMED).join(', ')}`
      : null,
    '',
    `Telemetry review of ${input.product}, ${input.week}: type ${finding.type}, severity ${finding.severity}.`,
  ]
  return lines
    .filter((line) => line !== null)
    .join('\n')
    .slice(0, MAX_TEXT_CHARS)
}
