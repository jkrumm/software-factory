import type { Matter, YoursGroup } from '@software-factory/contract'

/** The groups of the page in their order, as the read sorts its matters. */
export const GROUP_TITLE: Record<YoursGroup, string> = {
  here: 'Here',
  macbook: 'At the MacBook, one sitting',
  hands: 'With your hands',
}

/** `?yours=` holds Yours over any page: the list, or the id of the matter that is open in it. */
export const YOURS_LIST = 'all'

export type YoursSearch = Partial<{ yours: string }>

export const yoursOpen = (search: Record<string, unknown>): string | null =>
  typeof search.yours === 'string' && search.yours !== '' ? search.yours : null

/** A phone's order: what can be settled here, then with the hands; what needs the MacBook stands closed below. */
export const PHONE_GROUPS: readonly YoursGroup[] = ['here', 'hands']

/** The next matter a phone can settle, in the list's order, that is neither the one just answered nor one kept to send. */
export function nextHere(
  matters: readonly Pick<Matter, 'id' | 'group'>[],
  answered: ReadonlySet<string>,
): string | undefined {
  for (const group of PHONE_GROUPS) {
    const found = matters.find((matter) => matter.group === group && !answered.has(matter.id))
    if (found) return found.id
  }
  return undefined
}

/** An option a row can hold: two of these stand side by side on a phone. */
const SHORT_OPTION = 18
export const answeredInRow = (labels: readonly string[]): boolean =>
  labels.length === 2 && labels.every((label) => label.length <= SHORT_OPTION)

const DAY_MS = 24 * 60 * 60_000

/** An end within a day, or one that has passed, is said in the row. */
export const endsSoon = (matter: Pick<Matter, 'endsAt'>, now: number): boolean =>
  matter.endsAt !== null && Date.parse(matter.endsAt) - now <= DAY_MS

/** The one line under a matter's act: the product, then what happens if he leaves it, else where it is done. */
export function matterLine(matter: Pick<Matter, 'product' | 'ifYouLeave' | 'atEnd' | 'place'>): string {
  const what = matter.ifYouLeave ?? matter.atEnd ?? matter.place
  return matter.product === null ? what : `${matter.product}. ${what}`
}

/** The minutes of one sitting: the known sum, and that some have none. */
export function sittingWords(matters: readonly Pick<Matter, 'minutes'>[]): string {
  const known = matters.flatMap((matter) => (matter.minutes === null ? [] : [matter.minutes]))
  if (known.length === 0) return 'no time given'
  const sum = `${known.reduce((total, minutes) => total + minutes, 0)} min`
  return known.length === matters.length ? sum : `${sum} and more`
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

export const intakeWords = (intake: number): string =>
  intake === 1 ? '1 finding waits for a look' : `${intake} findings wait for a look`
