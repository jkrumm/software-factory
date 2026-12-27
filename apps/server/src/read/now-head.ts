import { NOW_AWAY_MS, type LimitCure, type NowDate, type NowHead, type NowLimit } from '@software-factory/contract'

/**
 * The largest words of `GET /v1/now` (`NowModel.head`), pure over its figures and in the owner's zone. The first that fits:
 * what came out while he was away, the limit with its proof and its cure, nothing to do, no reading.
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

export interface HeadFacts {
  now: Date
  zone: string
  /** null: no visit stored, or the figures were not read */
  away: AwayFacts | null
  limit: NowLimit | null
  /** `'none'`: no repair is written; null: the limit has none to look for */
  cure: LimitCure | 'none' | 'unread' | null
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

/** "today at 19:08", "yesterday at 19:08", "on 23 Dec at 19:08". */
function whenWords(at: Date, now: Date, zone: string): string {
  const day = dayKey(at, zone)
  if (day === dayKey(now, zone)) return `today at ${hhmm(at, zone)}`
  if (day === dayKey(new Date(now.getTime() - 24 * HOUR_MS), zone)) return `yesterday at ${hhmm(at, zone)}`
  return `on ${dayName(at, zone)} at ${hhmm(at, zone)}`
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

/** What the factory does about it; a quiet window is his own and needs no repair. */
function cureWords(limit: NowLimit, cure: HeadFacts['cure'], now: Date, zone: string): string | null {
  if (limit.kind === 'quiet' || cure === 'unread') return null
  if (cure === null || cure === 'none') return 'No cure for it is known yet.'
  const since = cure.since === null ? null : new Date(cure.since)
  switch (cure.state) {
    case 'next':
      return 'Its cure is built next.'
    case 'building':
      return 'Its cure is being built.'
    case 'live':
      return since ? `Its cure went live ${whenWords(since, now, zone)}.` : 'Its cure is live.'
    case 'waiting':
      return 'Its cure waits in the queue.'
  }
}

/** The limit's title; the kinds "Held back by" does not fit have their own. */
function limitTitle(limit: NowLimit): string {
  if (limit.kind === 'other') return 'No single limit holds it back'
  return `Held back by ${limit.words}`
}

function limitHead({ limit, cure, now, zone }: HeadFacts): NowHead {
  const none = { line: null, under: null }
  if (limit === null) return { kind: 'unknown', title: 'Not known', ...none }
  if (limit.kind === 'unknown')
    return { kind: 'unknown', title: `Not known since ${sinceWords(new Date(limit.since), now, zone)}`, ...none }
  if (limit.kind === 'idle') return { kind: 'idle', title: 'Nothing holds it back. It has no work.', ...none }
  const line = [meaningOf(limit), cureWords(limit, cure, now, zone)].filter(Boolean).join(' ')
  return { kind: 'limit', title: limitTitle(limit), line: line || null, under: null }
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

export function headOf(facts: HeadFacts): NowHead {
  const { away, now, zone, dates } = facts
  if (!away || now.getTime() - away.since.getTime() < NOW_AWAY_MS) return limitHead(facts)
  const today = dayKey(now, zone)
  const clock = dates.find(
    (date) => date.needsHim && Date.parse(date.at) > now.getTime() && dayKey(new Date(date.at), zone) === today,
  )
  const limit = limitHead(facts)
  const done = away.plansDone ? [`${away.plansDone} ${away.plansDone === 1 ? 'plan' : 'plans'} done`] : []
  const broken = away.open ? [brokenWords({ open: away.open, repaired: away.repaired })] : []
  return {
    kind: 'away',
    title: [`${away.shipped} shipped`, ...done, ...broken].join(', '),
    line: `since ${sinceWords(away.since, now, zone)}`,
    under: clock ? clockUnder(clock, now) : { words: limit.title, needsHim: false, action: null },
  }
}
