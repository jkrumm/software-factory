import { ageShort } from './age.ts'
import type { ScreenReading } from './screen-reading.ts'
import type { StaleRead } from './freshness.ts'
import type { Lateness } from './stream-health.ts'

export interface LiveStatus {
  tone: 'good' | 'warn' | 'bad'
  /** "Live 09:42", "Polling 09:42", "12:54, 6 min old", "Offline since 12:58", "Reconnecting" */
  words: string
  /** which way the screen is read */
  way: string
  /** how old its oldest reading is */
  age: string
}

export interface StatusInput {
  offline: boolean
  restarting: boolean
  live: boolean
  /** how late an open stream is, or how long it has been silent */
  lateness: Lateness | null
  /** epoch ms of the stream's last frame; null before the first */
  lastEventAt: number | null
  /** epoch ms of the oldest polled read on screen; 0 when none has landed */
  oldestPolledAt: number
  /** the polled reads that are behind their interval */
  stale: readonly StaleRead[]
  readings: readonly ScreenReading[]
  now: number
}

/** The header's status: the worst thing true of the screen, and the time of its oldest reading. */
export function liveStatus(input: StatusInput, clock: (at: number) => string): LiveStatus {
  const { offline, restarting, live, lateness, lastEventAt, oldestPolledAt, stale, readings, now } = input
  // on time, the screen is as new as the last word of the stream: what did not change was not read again
  const heard = lastEventAt === null ? [] : [lastEventAt]
  const read = [...(oldestPolledAt > 0 ? [oldestPolledAt] : []), ...readings.map((reading) => reading.at)]
  const times = live ? heard : read
  const oldest = times.length > 0 ? Math.min(...times) : null
  const oldAges = [
    ...stale.map((read) => ({ ms: read.ageMs, label: read.label })),
    ...readings.filter((reading) => reading.old).map((reading) => ({ ms: now - reading.at, label: '' })),
  ].sort((a, b) => b.ms - a.ms)
  const worst = oldAges[0]
  const at = (word: string) => (oldest === null ? word : `${word} ${clock(oldest)}`)
  const oldestAge = oldest === null ? null : Math.max(0, now - oldest)
  const age =
    oldestAge === null
      ? 'Nothing read yet.'
      : live && !worst
        ? 'Read again when something changes.'
        : `Oldest reading ${oldestAge < 60_000 ? 'under a minute' : ageShort(oldestAge)} old.${worst?.label ? ` ${worst.label}: ${ageShort(worst.ms)} old.` : ''}`
  if (restarting)
    return {
      tone: 'warn',
      words: 'Reconnecting',
      way: 'Server restarting. The screen reconnects by itself.',
      age,
    }
  if (offline) {
    const newest = Math.max(0, lastEventAt ?? 0, ...read)
    const words = newest > 0 ? `Offline since ${clock(newest)}` : 'Offline'
    return { tone: 'bad', words, way: 'Offline. Showing the last data read.', age }
  }
  const down = lateness
    ? `The live stream is ${lateness.silent ? 'silent for' : 'behind by'} ${ageShort(lateness.ms)}. Asking every 15 seconds.`
    : 'Live connection down. Asking every 15 seconds.'
  const way = live ? 'The screen updates by itself.' : down
  if (worst) {
    // the time and the age are of one read, the one furthest behind
    return { tone: 'warn', words: `${clock(now - worst.ms)}, ${ageShort(worst.ms)} old`, way, age }
  }
  return { tone: live ? 'good' : 'warn', words: at(live ? 'Live' : 'Polling'), way, age }
}
