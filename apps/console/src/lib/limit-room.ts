import type { BottleneckModel, LimitCure, LimitKind } from '@software-factory/contract'
import tokens from '../basalt.tokens.ts'
import { LIMIT_HUES } from './band.ts'
import { hhmm, timeWords } from './sealed.ts'

/** The words of the room behind the limit and of the line under the Overview's head: built from the record, no model. */

export const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

/** Why each limit holds, in one sentence of its kind. */
export const WHY_WORDS: Record<LimitKind, string> = {
  quiet: 'Nothing new starts in your quiet window.',
  idle: 'Nothing waits to start.',
  memory: 'Every agent and check needs memory, and the mini has no more free.',
  accounts: 'Agents need quota, and the windows of the accounts are used up.',
  places: 'Only as many agents work in a repo at once as it has places.',
  merge: 'Changes merge one after another, and each runs its checks while it holds the line.',
  ci: 'GitHub runs a fixed number of jobs at once.',
  processor: 'Agents and checks share the cores of the mini.',
  ramp: 'Only a few agents may start at a time.',
  other: 'No one thing holds most of the work in line.',
  unknown: 'Nothing was measured, so nothing is said.',
}

/** Each limit's colour, the one the band under the clock draws it in. */
export const limitColor = (kind: LimitKind): { light: string; dark: string } =>
  tokens.series.limit[LIMIT_HUES[kind === 'unknown' ? 'other' : kind]]

/** The changes waiting for room, out of the proof; null: the limit of this kind counts none. */
export const waitingFor = ({ proof }: Pick<BottleneckModel, 'proof'>): number | null =>
  proof.find((line) => line.unit === 'Issues' || line.unit === 'lands')?.value ?? null

const HOUR_MS = 3_600_000

/** The start of the hour that is running, as the strip and the load charts name it. */
export const runningHour = (now: number): string => new Date(Math.floor(now / HOUR_MS) * HOUR_MS).toISOString()

/** What `?at=` says for a clicked hour: the running one has no verdict yet, so it is this minute's panel. */
export const panelAt = (hour: string, now: number): string =>
  hour.slice(0, 13) === runningHour(now).slice(0, 13) ? 'now' : hour

/** The next 08:00 of the reader's day. */
export function nextMorning(now: number): string {
  const at = new Date(now)
  at.setHours(8, 0, 0, 0)
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  return at.toISOString()
}

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString()

/** The sentence about the cure; null: the limit has none to speak of. */
export function cureSentence(cure: LimitCure | 'none' | null, now: number): string | null {
  if (cure === null) return null
  if (cure === 'none') return 'No repair is written yet; the throughput agent is on it'
  const at = cure.since
  const since = at === null ? null : Date.parse(at)
  switch (cure.state) {
    case 'next':
      return 'Its cure is built next'
    case 'building':
      return at === null ? 'Its cure is being built' : `Its cure is being built since ${timeWords(at, now)}`
    case 'live':
      if (at === null || since === null) return 'Its cure is live'
      return sameDay(since, now)
        ? `Its cure went live at ${hhmm(since)}, the figure is read tomorrow`
        : `Its cure went live ${timeWords(at, now)}`
    case 'waiting':
      return 'Its cure waits in the queue'
  }
}

/** The CI row of the limit: a peak above the set cap says the setting looks low, since GitHub's limit is not read. */
export function ciWords({ peak, cap, minutesAtCap }: { peak: number; cap: number; minutesAtCap: number }): {
  sentence: string
  detail: string
} {
  const minutes = `${Math.round(minutesAtCap)} min at the limit`
  if (peak > cap)
    return {
      sentence: `Our limit of ${cap} looks too low`,
      detail: `${peak} jobs ran at once in the hour, above the set ${cap}; ${minutes}.`,
    }
  return {
    sentence: `${peak} of ${cap} jobs at once`,
    detail: `${peak} of ${cap} jobs at once at the most; ${minutes}.`,
  }
}

/** A proof line: its words and then its figure, so no grammar is guessed. */
export const figureWords = ({ words, value, unit }: BottleneckModel['proof'][number]): string =>
  `${capital(words)}: ${value}${unit === 'min' ? ' min' : ''}`
