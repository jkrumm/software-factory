import type { SettledBack, SettledEntry, SettledModel, Answerer } from '@software-factory/contract'

/** A group shows this many lines before "n more". */
export const PAGE_LINES = 6

/** The line under the sentence: what was taken, else the proof (and since when its limit holds), else who ended it. */
export function secondLine(entry: SettledEntry, time: (at: Date) => string): string {
  if (entry.taken !== null) return entry.taken
  if (entry.proof === null) return `Closed by ${entry.by}.`
  return entry.since === null ? entry.proof : `${entry.proof}, since ${time(new Date(entry.since))}.`
}

export const BACK_LABEL: Record<SettledBack['kind'], string> = {
  change: 'Undo',
  reopen: 'Still needed',
  resume: 'Copy command',
  undo_next: 'Undo',
  stop: 'Stop',
  say: 'Write back',
}

const ANSWERER_WORDS: Record<Answerer, string> = {
  answer: 'The proposed answer',
  word: 'Your standing word',
  agent: 'An agent',
  check: 'A check',
  factory: 'The factory',
}

const dayKey = (at: Date): string => `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`

/**
 * How many were settled on each day of the reader's zone that the read's `days` times 24 hours touch, oldest first: the
 * oldest day is a part of one, so there are `days` + 1 of them.
 */
export function byDay(tally: SettledModel['tally'], days: number, now: Date): { day: Date; settled: number }[] {
  const counts = new Map<string, number>()
  for (const { at } of tally) counts.set(dayKey(new Date(at)), (counts.get(dayKey(new Date(at))) ?? 0) + 1)
  return Array.from({ length: days + 1 }, (_, at) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - at))
    return { day, settled: counts.get(dayKey(day)) ?? 0 }
  })
}

/** How many each answerer took, the most first. */
export function byWhom(tally: SettledModel['tally']): { label: string; value: number }[] {
  const counts = new Map<Answerer, number>()
  for (const { by } of tally) counts.set(by, (counts.get(by) ?? 0) + 1)
  return [...counts].map(([by, value]) => ({ label: ANSWERER_WORDS[by], value })).toSorted((a, b) => b.value - a.value)
}
