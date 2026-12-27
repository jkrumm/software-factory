import type { SettledBack, SettledEntry } from '@software-factory/contract'
import { whenWords } from './yours.ts'

/** The page shows this many lines before "n more"; the Overview's block fewer. */
export const PAGE_LINES = 6
export const BLOCK_LINES = 4

/** From yesterday's start in the reader's zone: what the folded list holds. */
export const sinceYesterday = (entries: readonly SettledEntry[], now: Date): SettledEntry[] => {
  const from = new Date(now)
  from.setDate(from.getDate() - 1)
  from.setHours(0, 0, 0, 0)
  return entries.filter((entry) => Date.parse(entry.at) >= from.getTime())
}

/** The line under the sentence: the proof (and since when its limit holds), else who ended it. */
export function proofWords(entry: SettledEntry, time: (at: Date) => string): string {
  if (entry.proof === null) return `Closed by ${entry.by}.`
  return entry.since === null ? entry.proof : `${entry.proof}, since ${time(new Date(entry.since))}.`
}

/** The time alone today, else the day too. */
export function lineTime(
  at: Date,
  now: Date,
  f: { date: (at: Date, style: 'long') => string; time: (at: Date) => string },
): string {
  const [day = '', time = ''] = whenWords(at, now, f).split(/, (?=[^,]*$)/)
  return day === 'today' ? time : `${day}, ${time}`
}

export const BACK_LABEL: Record<SettledBack['kind'], string> = {
  change: 'Undo',
  reopen: 'Still needed',
  resume: 'Copy command',
  undo_next: 'Undo',
  stop: 'Stop',
  say: 'Write back',
}
