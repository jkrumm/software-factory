import {
  type LimitKind,
  limitNowWords,
  NOW_AWAY_MS,
  type NowDate,
  type NowHead,
  type NowLimit,
} from '@software-factory/contract'

/**
 * The one verdict of the factory (`NowModel.head` of `GET /v1/now`), pure over its figures and in the owner's zone. The
 * first that fits: something is broken, a change is stuck, what came out while he was away, what holds it back, quiet (or no
 * reading).
 */

export interface AwayFacts {
  since: Date
  shipped: number
  /** what somebody cannot use now (`read faults`) however long ago it began, in the list's order; a null name: a work repo's. null: not read */
  open: readonly (string | null)[] | null
  /** those that began while he was away and are closed again */
  repaired: number
  /** plans finished meanwhile, of an absence of `NOW_WEEK_AWAY_MS`; null: shorter, or not read */
  plansDone: number | null
}

export interface StretchFacts {
  from: Date
  to: Date
  /** null: not read */
  shipped: number | null
  /** the limit of most of its hours; null: not known */
  limit: LimitKind | null
}

export interface StuckChange {
  short: string
  station: string
  minutes: number
  usualMinutes: number
}

export interface HeadFacts {
  now: Date
  zone: string
  /** the stretch asked for; its head stands over every other */
  stretch?: StretchFacts | undefined
  /** null: no visit stored, or the figures were not read */
  away: AwayFacts | null
  /** what somebody cannot use now, as in `AwayFacts.open`; null: not read */
  broken: AwayFacts['open']
  /** the agents at work that are far over the usual time of their station (`read at-work`), the longest first; null: not read */
  stuck: readonly StuckChange[] | null
  limit: NowLimit | null
  dates: readonly NowDate[]
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

const dayKey = (at: Date, zone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(at)
const hhmm = (at: Date, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
const dayName = (at: Date, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'short' }).format(at)

/** "23:10", or "24 Dec, 23:10" for another day than `now`'s; a night's start is yesterday's and still reads as a time. */
function sinceWords(since: Date, now: Date, zone: string): string {
  if (now.getTime() - since.getTime() < 24 * HOUR_MS) return hhmm(since, zone)
  return `${dayName(since, zone)}, ${hhmm(since, zone)}`
}

const SMALL = ['no', 'one', 'two'] as const
const small = (n: number): string => SMALL[n] ?? String(n)

/** Two are both named; more are the first and a count. */
function brokenWords({ open, repaired }: { open: readonly (string | null)[]; repaired: number }): string {
  if (open.length === 0) {
    // about now: what came and went unmended by a closed Issue is not counted here
    if (repaired === 0) return 'nothing is broken'
    return repaired === 1 ? 'one broke and is repaired' : `${small(repaired)} broke and are repaired`
  }
  const [name, second] = new Set(open.filter((one) => one !== null))
  const lead = open.length === 1 ? 'one is broken' : `${small(open.length)} are broken`
  if (!name) return lead
  const rest = open.filter((one) => one !== name).length
  if (rest === 0) return `${lead}: ${name}`
  if (open.length === 2 && second) return `${lead}: ${name} and ${second}`
  return `${lead}: ${name} and ${rest} more`
}

const proofOf = (limit: NowLimit, words: string): number | null =>
  limit.proof.find((line) => line.words === words)?.value ?? null

const changes = (n: number, one: string, many: string): string => (n === 1 ? `1 change ${one}` : `${n} changes ${many}`)

/** What the limit means, in one sentence made of its own figures; null: its title says it all. */
function meaningOf(limit: NowLimit): string | null {
  const waiting = proofOf(limit, 'Issues waiting for room')
  const waits = (because: string): string =>
    waiting === null || waiting === 0 ? `${because}.` : `${because}, and ${changes(waiting, 'waits', 'wait')}.`
  switch (limit.kind) {
    case 'merge': {
      const lands = proofOf(limit, 'lands in line')
      const oldest = proofOf(limit, 'the oldest has waited')
      if (lands === null) return 'Finished changes wait in line to merge.'
      const age = oldest === null ? '' : `, the oldest for ${oldest === 1 ? '1 minute' : `${oldest} minutes`}`
      return `${changes(lands, 'stands', 'stand')} in line to merge${age}.`
    }
    case 'places':
      return waits('Every place there is taken')
    case 'memory':
      return waits('The mini has no free memory for one more agent')
    case 'processor':
      return waits('The mini is too busy to start more agents and checks')
    case 'accounts':
      return waits('The subscriptions are used up until their next window')
    case 'ci':
      return waits('Every check runner is busy')
    case 'ramp':
      return waits('Only a few agents may start at a time')
    case 'quiet':
      return waits('Nothing new starts until your quiet window ends')
    case 'other':
      return waits('No one thing holds most of the work')
    default:
      return null
  }
}

/** The limit's title; the kinds "Held back by" does not fit have their own. */
function limitTitle(limit: NowLimit): string {
  if (limit.kind === 'other') return 'No single limit is in the way'
  return `Limited by ${limit.words}`
}

function limitHead({ limit, now, zone }: HeadFacts): NowHead {
  const none = { line: null, under: null }
  if (limit === null) return { kind: 'unknown', title: 'Not known', ...none }
  if (limit.kind === 'unknown')
    return { kind: 'unknown', title: `Not known since ${sinceWords(new Date(limit.since), now, zone)}`, ...none }
  if (limit.kind === 'idle') return { kind: 'idle', title: 'Nothing holds it back. It has no work.', ...none }
  return { kind: 'limit', title: limitTitle(limit), line: meaningOf(limit), under: null }
}

/** "in 29 minutes", "in 3 hours". */
function inWords(at: Date, now: Date): string {
  const minutes = Math.max(1, Math.round((at.getTime() - now.getTime()) / MINUTE_MS))
  if (minutes < 90) return minutes === 1 ? 'in 1 minute' : `in ${minutes} minutes`
  return `in ${Math.round(minutes / 60)} hours`
}

function clockUnder(date: NowDate, now: Date): NonNullable<NowHead['under']> {
  const soon = inWords(new Date(date.at), now)
  if (date.kind === 'reset_offer')
    return {
      words: `Your free reset ends ${soon}.`,
      needsHim: true,
      action: { words: 'Open claude.ai', target: date.target },
    }
  const words = date.kind === 'gate' ? `A default of yours is taken ${soon}.` : `${date.words} ${soon}.`
  return { words, needsHim: true, action: { words: 'Open it', target: date.target } }
}

/** "limited by …" for a limit that names a thing; the others have their own words. */
function heldWords(kind: LimitKind): string {
  if (kind === 'idle') return 'with nothing to do'
  if (kind === 'quiet') return 'in quiet hours'
  if (kind === 'other') return 'limited by no single limit'
  return `limited by ${limitNowWords(kind)}`
}

/** "23:00 to 01:00"; a stretch that began over a day ago, or runs a day or longer, names its days. */
function stretchWords({ from, to }: Pick<StretchFacts, 'from' | 'to'>, now: Date, zone: string): string {
  const long = to.getTime() - from.getTime() >= 24 * HOUR_MS
  if (!long) return `${sinceWords(from, now, zone)} to ${hhmm(to, zone)}`
  return `${dayName(from, zone)}, ${hhmm(from, zone)} to ${dayName(to, zone)}, ${hhmm(to, zone)}`
}

function stretchHead(stretch: StretchFacts, now: Date, zone: string): NowHead {
  const shipped = stretch.shipped === null ? 'ships not read' : `${stretch.shipped} shipped`
  const held = stretch.limit ? `, ${heldWords(stretch.limit)}` : ''
  return { kind: 'stretch', title: `${stretchWords(stretch, now, zone)}: ${shipped}${held}`, line: null, under: null }
}

/** The line under a verdict that is not the limit's: the clock that runs out today and needs him, else the limit in small. */
function underOf(facts: HeadFacts): NowHead['under'] {
  const { now, zone, dates } = facts
  const today = dayKey(now, zone)
  const clock = dates.find(
    (date) => date.needsHim && Date.parse(date.at) > now.getTime() && dayKey(new Date(date.at), zone) === today,
  )
  return clock ? clockUnder(clock, now) : { words: limitHead(facts).title, needsHim: false, action: null }
}

const capital = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`

/** Minutes as a person says them: the measure is fractional, a sentence is not. */
const spanWords = (minutes: number): string => {
  if (minutes < 1) return 'under a minute'
  return minutes < 90 ? `${Math.round(minutes)} min` : `${Math.round(minutes / 60)} h`
}

function stuckHead(stuck: readonly StuckChange[], facts: HeadFacts): NowHead {
  const [worst] = stuck as [StuckChange, ...StuckChange[]]
  return {
    kind: 'stuck',
    title: stuck.length === 1 ? 'One change is stuck' : `${capital(small(stuck.length))} changes are stuck`,
    line: `${worst.short}: ${spanWords(worst.minutes)} ${worst.station.replace('_', ' ')}, usually ${spanWords(worst.usualMinutes)}.`,
    under: underOf(facts),
  }
}

export function headOf(facts: HeadFacts): NowHead {
  const { away, broken, stuck, now, zone } = facts
  if (facts.stretch) return stretchHead(facts.stretch, now, zone)
  if (broken && broken.length > 0)
    return {
      kind: 'broken',
      title: capital(brokenWords({ open: broken, repaired: 0 })),
      line: null,
      under: underOf(facts),
    }
  if (stuck && stuck.length > 0) return stuckHead(stuck, facts)
  if (!away || now.getTime() - away.since.getTime() < NOW_AWAY_MS) return limitHead(facts)
  const done = away.plansDone ? [`${away.plansDone} ${away.plansDone === 1 ? 'plan' : 'plans'} done`] : []
  const mended = away.open ? [brokenWords({ open: away.open, repaired: away.repaired })] : []
  return {
    kind: 'away',
    title: [`${away.shipped} shipped`, ...done, ...mended].join(', '),
    line: `since ${sinceWords(away.since, now, zone)}`,
    under: underOf(facts),
  }
}
