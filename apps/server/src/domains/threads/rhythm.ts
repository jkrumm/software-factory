import type { Key } from '../../kernel/keys.ts'
import { NOTHING_NEW } from '../../kernel/nothing-new.ts'

/**
 * The clock of a chat: one look at every interval until an end date. Pure, over the stored rhythm and the time; the pass
 * (`app/thread-wakes.ts`) stores what it says. A look that was missed (the server was down, the one before is not
 * answered, the hour is outside the window) is skipped, never made up.
 */

export interface Rhythm {
  thread: number
  /** minutes between two looks */
  every: number
  /** the last day it runs, `YYYY-MM-DD` in the host's zone */
  until: string
  /** the hours it looks in, `HH:MM`; both or neither */
  from: string | null
  to: string | null
  /** what to look at, in the agent's words */
  what: string
  /** the first look is one interval later */
  madeAt: Date
  /** the time of the last look handled, stored or skipped */
  lastSlot: Date | null
}

const RHYTHM_EVERY_MIN = 10
const RHYTHM_EVERY_MAX = 7 * 24 * 60
const RHYTHM_DAYS_MAX = 30
/** From this interval on each look starts a fresh agent from the notes. */
export const RHYTHM_FRESH_MIN = 60
/** A look found later than this after its time was missed: the server was down, and no look is made up. */
const LATE_MS = 5 * 60_000
const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

const UNIT_MIN: Record<string, number> = { m: 1, h: 60, d: 24 * 60 }

/** `60m`, `2h` or `1d` in minutes; null when it is none. */
function minutesOf(text: string): number | null {
  const found = /^([1-9]\d{0,5})([mhd])$/.exec(text)
  return found ? Number(found[1]) * (UNIT_MIN[found[2] ?? ''] ?? 0) : null
}

export const everyWords = (minutes: number): string =>
  minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`

const parts = (at: Date, zone: string): { day: string; time: string } => {
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at)
  const [day = '', time = ''] = text.split(', ')
  return { day, time }
}

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

export interface RhythmInput {
  every: string | undefined
  until: string | undefined
  from: string | undefined
  to: string | undefined
  what: string | undefined
}

/** The rhythm the input asks for, or why it is none. */
export function rhythmOf(
  input: RhythmInput,
  at: { thread: number; now: Date; zone: string },
): { rhythm: Rhythm } | { refusal: string } {
  const { every, until, from, to, what } = input
  const minutes = every === undefined ? null : minutesOf(every)
  if (minutes === null || minutes < RHYTHM_EVERY_MIN || minutes > RHYTHM_EVERY_MAX)
    return { refusal: 'every is from 10m to 7d, as in 30m, 2h or 1d' }
  if (until === undefined || !DAY.test(until) || Number.isNaN(Date.parse(until)))
    return { refusal: 'a rhythm needs an end date: until is YYYY-MM-DD' }
  const today = parts(at.now, at.zone).day
  if (until < today) return { refusal: `until ${until} is past` }
  if ((Date.parse(until) - Date.parse(today)) / DAY_MS > RHYTHM_DAYS_MAX)
    return { refusal: `until is at most ${RHYTHM_DAYS_MAX} days ahead` }
  if ((from === undefined) !== (to === undefined)) return { refusal: 'from and to go together' }
  if (from !== undefined && to !== undefined && (!TIME.test(from) || !TIME.test(to) || from === to))
    return { refusal: 'from and to are two different times as HH:MM' }
  if (what === undefined || what.trim() === '') return { refusal: 'say what to look at (do)' }
  const made: { rhythm: Rhythm } = {
    rhythm: {
      thread: at.thread,
      every: minutes,
      until,
      from: from ?? null,
      to: to ?? null,
      what: what.trim(),
      madeAt: at.now,
      lastSlot: null,
    },
  }
  if (nextLook(made.rhythm, at.now, at.zone)) return made
  const hours = from === undefined ? '' : ` and in ${from} to ${to}`
  return { refusal: `it would never look: no time counted from now in steps of ${every} falls before ${until}${hours}` }
}

/** Whether a look at `at` falls in the hours; a window over midnight wraps. */
function inHours(rhythm: Pick<Rhythm, 'from' | 'to'>, time: string): boolean {
  const { from, to } = rhythm
  if (from === null || to === null) return true
  return from < to ? time >= from && time < to : time >= from || time < to
}

const slotAt = (rhythm: Rhythm, k: number): Date => new Date(rhythm.madeAt.getTime() + k * rhythm.every * MINUTE_MS)

/** What the clock comes to now; `skip` only moves the last look on. */
export type RhythmStep = { kind: 'none' } | { kind: 'skip' | 'look'; slot: Date } | { kind: 'end' }

export function rhythmStep(rhythm: Rhythm, input: { now: Date; zone: string; waiting: boolean }): RhythmStep {
  const { now, zone, waiting } = input
  if (parts(now, zone).day > rhythm.until) return { kind: 'end' }
  const k = Math.floor((now.getTime() - rhythm.madeAt.getTime()) / (rhythm.every * MINUTE_MS))
  if (k < 1) return { kind: 'none' }
  const slot = slotAt(rhythm, k)
  if (rhythm.lastSlot && slot <= rhythm.lastSlot) return { kind: 'none' }
  const at = parts(slot, zone)
  const missed =
    now.getTime() - slot.getTime() > LATE_MS || at.day > rhythm.until || !inHours(rhythm, at.time) || waiting
  return { kind: missed ? 'skip' : 'look', slot }
}

/** The next time it looks; null when none is left. */
export function nextLook(rhythm: Rhythm, now: Date, zone: string): Date | null {
  const step = rhythm.every * MINUTE_MS
  const after = Math.max(now.getTime(), rhythm.lastSlot?.getTime() ?? 0)
  for (let k = Math.max(1, Math.floor((after - rhythm.madeAt.getTime()) / step) + 1); ; k++) {
    const slot = slotAt(rhythm, k)
    const at = parts(slot, zone)
    if (at.day > rhythm.until) return null
    if (inHours(rhythm, at.time)) return slot
  }
}

/** The start of the ids of a rhythm's messages: the server's own. */
export const RHYTHM_IDS = 'rhythm:'

export const lookId = (thread: number, slot: Date): Key => `${RHYTHM_IDS}${thread}:${slot.toISOString()}` as Key

export const endId = (rhythm: Rhythm): Key => `${RHYTHM_IDS}${rhythm.thread}:end:${rhythm.madeAt.toISOString()}` as Key

export const lookText = (rhythm: Rhythm): string =>
  [
    `Rhythm: every ${everyWords(rhythm.every)} until ${rhythm.until}. Look now: ${rhythm.what}`,
    `If there is nothing to tell, answer with one line that begins "${NOTHING_NEW}".`,
  ].join('\n')

export const endText = (rhythm: Rhythm): string =>
  `The rhythm ended on ${rhythm.until}: "${rhythm.what}". Set a new one if it is still needed.`
