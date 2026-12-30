import type { Matter, OwnerLoad } from '@software-factory/contract'
import { format } from './format.ts'

/** What a row says its matter is. */
export const KIND_WORD: Record<Matter['kind'], string> = {
  decision: 'A question',
  gate: 'A question',
  chat: 'A question',
  review: 'Your word',
  comment: 'Your word',
  errand: 'An errand',
  held_signal: 'From outside',
}

export type YoursSearch = Partial<{ yours: string }>

export const yoursOpen = (search: Record<string, unknown>): string | null =>
  typeof search.yours === 'string' && search.yours !== '' ? search.yours : null

const DAY_MS = 24 * 60 * 60_000

/** An end within a day, or one that has passed, is said in the row. */
export const endsSoon = (matter: Pick<Matter, 'endsAt'>, now: number): boolean =>
  matter.endsAt !== null && Date.parse(matter.endsAt) - now <= DAY_MS

/** The one line under a matter's act: the words themselves, else what happens if he leaves it, else where it is done. */
export function matterLine(matter: Pick<Matter, 'kind' | 'text' | 'ifYouLeave' | 'atEnd' | 'place'>): string {
  if (matter.kind === 'held_signal' && matter.text !== undefined) return `"${matter.text}"`
  if (matter.kind === 'chat' && matter.text !== undefined) return `${matter.text} asks`
  return matter.ifYouLeave ?? matter.atEnd ?? matter.place
}

/** "today, 15:47", "tomorrow, 02:00", else the date: in the reader's own zone and format. */
export function whenWords(
  at: Date,
  now: Date,
  f: { date: (at: Date, style: 'long') => string; time: (at: Date) => string },
): string {
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000)
  const day = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : f.date(at, 'long')
  return `${day}, ${f.time(at)}`
}

const HOUR = 60 * 60_000
const MORNING = 9
const EVENING = 19

/** A day at an hour, `days` from `now` in the reader's own zone. */
const dayAt = (now: Date, days: number, hour: number): Date => {
  const at = new Date(now)
  at.setDate(at.getDate() + days)
  at.setHours(hour, 0, 0, 0)
  return at
}

/** The times "Not now" offers: tonight only while it is still to come, then tomorrow and next Monday morning. */
export function laterTimes(now: Date): { label: 'Tonight' | 'Tomorrow' | 'Monday'; until: Date }[] {
  const tonight = dayAt(now, 0, EVENING)
  return [
    ...(tonight.getTime() - now.getTime() > HOUR ? [{ label: 'Tonight' as const, until: tonight }] : []),
    { label: 'Tomorrow' as const, until: dayAt(now, 1, MORNING) },
    { label: 'Monday' as const, until: dayAt(now, (8 - now.getDay()) % 7 || 7, MORNING) },
  ]
}

/** A date of the picker (`2027-01-04`) as that morning; null for a day that is not to come. */
export function laterDay(value: string, now: Date): Date | null {
  const match = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value)
  if (!match) return null
  const at = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), MORNING)
  return at.getTime() > now.getTime() ? at : null
}

const NEEDS_WORDS = { secret: 'needs Touch ID', approval: 'needs your yes', hands: null, place: null } as const

/** "2 minutes", "at the MacBook, needs Touch ID": the parts, a missing one left out. */
export function effortWords(matter: Pick<Matter, 'minutes' | 'place' | 'need'>): { time: string | null; rest: string } {
  const where = matter.place === '' ? null : matter.place.charAt(0).toLowerCase() + matter.place.slice(1)
  return {
    time: matter.minutes === null ? null : `${matter.minutes} ${matter.minutes === 1 ? 'minute' : 'minutes'}`,
    rest: [where, matter.need === null ? null : NEEDS_WORDS[matter.need]].filter((part) => part !== null).join(', '),
  }
}

/** The line under the steps: who looks, only where something does. */
export function checkLine(checks: Matter['checks'], sitting = false): string | null {
  const gone = 'When it is done, this goes away by itself.'
  // the sitting asks for the open matter's check itself
  if (sitting && checks !== 'none') return `I look every 20 seconds while this is open. ${gone}`
  if (checks === 'doneWhen') return `I look every quarter of an hour while you are here. ${gone}`
  return checks === 'check' ? gone : null
}

const HIS = new Set(['owner', 'orchestrator', 'owner:hermes'])
/** Whether a line of what was said before is his own. */
export const saidByHim = (who: string): boolean => HIS.has(who)

/** A step's web address and its backticked name or line: what gets a button. */
export function stepParts(step: string): { words: string; url: string | null; copy: string | null } {
  return {
    words: step.replace(/`([^`]+)`/g, '$1'),
    url: /https?:\/\/[^\s)>"'`]*[^\s)>"'`.,;:]/.exec(step)?.[0] ?? null,
    copy: /`([^`]+)`/.exec(step)?.[1] ?? null,
  }
}

const DAY_WORDS: Readonly<Record<number, string>> = { 1: 'day', 7: 'seven days', 14: '14 days' }

/** "Of 3,091 changes in seven days, 60 needed a word of yours: 2 in 100." */
export function reachesWords({ days, ownerActs: { shipped, neededHim } }: OwnerLoad): string {
  if (neededHim === null) return 'Too few changes to say yet.'
  const span = DAY_WORDS[days] ?? `${days} days`
  const needed = Math.round(neededHim * shipped)
  const share = Math.round(neededHim * 100)
  const rate = needed === 0 ? 'none' : share === 0 ? 'fewer than 1 in 100' : `${share} in 100`
  return `Of ${format.number(shipped)} changes in ${span}, ${needed} needed a word of yours: ${rate}.`
}
