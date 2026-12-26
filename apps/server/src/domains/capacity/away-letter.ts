/**
 * The letter the owner gets each morning while he is away (row pg-away-letter): one text a day replaces the pages, built in
 * code from reads, so no model writes a word of it. It extends the daily letter's rules (`team/letter.ts`: at most ten lines of at
 * most 160 characters, built from facts, the same facts give the same text) and replaces its send while an away record is
 * active. Fixed order; a section with nothing to say is left out, the first one excepted. Pure.
 */

/** The daily letter's bounds (`team/letter.ts`), which this one keeps: a domain imports no other domain. */
const LETTER_MAX_LINES = 10
const LETTER_LINE_MAX = 160
/** A login or token reads as ending when it ends within this many days. */
const LOGIN_WARN_DAYS = 14
/** What counts as "since yesterday". */
export const LETTER_SINCE_MS = 24 * 3_600_000
/** The most lines one list section writes; the rest is counted in one line. */
const LIST_MAX = 3
const INCIDENT_MAX = 2
/** The oldest parked items a line names. */
const OLDEST = 3

export type ParkedClass = 'Decision' | 'gate' | 'Errand'

/** A Decision, gate or Errand waiting for the owner. */
export interface LetterParked {
  class: ParkedClass
  issue: number | null
  ageMinutes: number
}

/** A look Decision the factory answered by its recommendation, for him to overrule. */
export interface LetterDefault {
  issue: number
  answer: string
  ageMinutes: number
  /** the Decision to change */
  decision: string
}

/** An Errand that needs his hands. */
export interface LetterErrand {
  issue: number | null
  summary: string
  ageMinutes: number
}

/** A login or token with its end. */
export interface LetterLogin {
  id: string
  endsAt: Date
}

/** An incident whose page went out since yesterday, and how it stands. */
export interface LetterIncident {
  issue: number
  repo: string
  /** `still open`, or how it closed */
  ended: string
}

export interface LetterShipped {
  /** closed done or healed in the last 24 hours */
  last24h: number
  /** the median of the last seven days' counts */
  medianDay: number
  ready: number
  queued: number
}

export interface LetterCredit {
  capUsd: number
  /** null: the spend could not be read, which holds the cap shut */
  spentUsd: number | null
}

export interface LetterDrain {
  project: string
  reason: string | null
}

export interface AwayLetterFacts {
  now: Date
  /** null: could not be read */
  shipped: LetterShipped | null
  /** what waits for him; an Errand he signed for is left out, it runs by itself */
  parked: readonly LetterParked[]
  defaults: readonly LetterDefault[]
  /** oldest first */
  errands: readonly LetterErrand[]
  logins: readonly LetterLogin[]
  incidents: readonly LetterIncident[]
  credit: LetterCredit | null
  drains: readonly LetterDrain[]
}

const DAY_MIN = 24 * 60

/** `20 min`, `5 h`, `3 d`. */
function ageWords(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  if (minutes < DAY_MIN) return `${Math.floor(minutes / 60)} h`
  return `${Math.floor(minutes / DAY_MIN)} d`
}

const issueWords = (issue: number | null): string => (issue === null ? 'no Issue' : `Issue ${issue}`)
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`
const usd = (value: number): string => `$${Number.isInteger(value) ? value : value.toFixed(2)}`
const quoted = (text: string): string => `"${text.replace(/["“”]/g, "'")}"`

function shippedLine({ shipped }: AwayLetterFacts): string[] {
  if (shipped === null) return ['Shipped: could not be read']
  return [
    `Shipped ${shipped.last24h} in 24 h, median day ${shipped.medianDay}; ${shipped.ready} ready, ${shipped.queued} queued`,
  ]
}

function parkedLine({ parked }: AwayLetterFacts): string[] {
  if (parked.length === 0) return []
  const fresh = parked.filter((item) => item.ageMinutes < DAY_MIN)
  const count = (kind: ParkedClass) => fresh.filter((item) => item.class === kind).length
  const oldest = [...parked].sort((a, b) => b.ageMinutes - a.ageMinutes).slice(0, OLDEST)
  return [
    `Parked since yesterday: ${plural(count('Decision'), 'Decision', 'Decisions')}, ${plural(count('gate'), 'gate', 'gates')}, ${plural(count('Errand'), 'Errand', 'Errands')}; oldest: ${oldest
      .map((item) => `${issueWords(item.issue)} ${item.class} ${ageWords(item.ageMinutes)}`)
      .join(', ')}`,
  ]
}

function defaultLines({ defaults }: AwayLetterFacts): string[] {
  const lines = defaults.slice(0, LIST_MAX).map(
    (taken) =>
      // the command comes before the answer: a long line is cut at its end
      `Default taken: Issue ${taken.issue}, ${ageWords(taken.ageMinutes)} ago. Change: factory decision change ${taken.decision} "<option>". Holds ${quoted(taken.answer)}`,
  )
  const rest = defaults.length - lines.length
  return rest > 0 ? [...lines, `+${rest} more defaults taken: factory read needs`] : lines
}

function errandLine({ errands }: AwayLetterFacts): string[] {
  if (errands.length === 0) return []
  const named = errands
    .slice(0, LIST_MAX)
    .map((errand) => `${issueWords(errand.issue)} (${ageWords(errand.ageMinutes)}): ${errand.summary}`)
  const rest = errands.length - named.length
  return [`Errands for your hands: ${named.join('; ')}${rest > 0 ? `; +${rest} more` : ''}`]
}

function loginLine({ logins, now }: AwayLetterFacts): string[] {
  const ending = logins
    .map((login) => ({ ...login, days: Math.ceil((login.endsAt.getTime() - now.getTime()) / 86_400_000) }))
    .filter((login) => login.days <= LOGIN_WARN_DAYS)
    .sort((a, b) => a.endsAt.getTime() - b.endsAt.getTime())
  if (ending.length === 0) return []
  return [
    `Logins ending within ${LOGIN_WARN_DAYS} days: ${ending
      .map((login) => (login.days <= 0 ? `${login.id} expired` : `${login.id} in ${login.days} d`))
      .join(', ')}`,
  ]
}

function incidentLines({ incidents }: AwayLetterFacts): string[] {
  const lines = incidents
    .slice(0, INCIDENT_MAX)
    .map((incident) => `Incident: Issue ${incident.issue} (${incident.repo}), ${incident.ended}`)
  const rest = incidents.length - lines.length
  return rest > 0 ? [...lines, `+${rest} more incidents: factory read needs`] : lines
}

function creditLine({ credit }: AwayLetterFacts): string[] {
  if (credit === null) return []
  return [
    credit.spentUsd === null
      ? `Credit: spend not read, the ${usd(credit.capUsd)} cap holds metered calls`
      : `Credit: ${usd(Math.round(credit.spentUsd * 100) / 100)} of ${usd(credit.capUsd)} used`,
  ]
}

function drainLine({ drains }: AwayLetterFacts): string[] {
  if (drains.length === 0) return []
  const reason = drains.find((drain) => drain.reason !== null)?.reason
  return [`Drains held: ${drains.map((drain) => drain.project).join(', ')}${reason ? ` (${reason})` : ''}`]
}

interface Section {
  key: string
  lines(facts: AwayLetterFacts): string[]
}

/** The sections in the letter's order. */
const SECTIONS: readonly Section[] = [
  { key: 'shipped', lines: shippedLine },
  { key: 'parked', lines: parkedLine },
  { key: 'defaults', lines: defaultLines },
  { key: 'errands', lines: errandLine },
  { key: 'logins', lines: loginLine },
  { key: 'incidents', lines: incidentLines },
  { key: 'credit', lines: creditLine },
  { key: 'drains', lines: drainLine },
]

const cut = (line: string): string => {
  const flat = line.replace(/\s+/g, ' ').trim()
  return flat.length <= LETTER_LINE_MAX ? flat : `${flat.slice(0, LETTER_LINE_MAX - 1)}…`
}

/** The letter's text: at most ten lines, `clean` sees each whole line before it is cut. */
export function awayLetterOf(facts: AwayLetterFacts, clean: (line: string) => string = (line) => line): string {
  const lines = SECTIONS.flatMap((section) => section.lines(facts)).map((line) => cut(clean(line)))
  if (lines.length <= LETTER_MAX_LINES) return lines.join('\n')
  const kept = lines.slice(0, LETTER_MAX_LINES - 1)
  return [...kept, `+${lines.length - kept.length} more lines: factory away letter`].join('\n')
}
