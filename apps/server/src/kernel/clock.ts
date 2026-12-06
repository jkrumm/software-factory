/** What time it is, a port so a test decides. */
export interface Clock {
  now(): Date
}

/** The host's calendar day (local time) of an instant, `YYYY-MM-DD`: where a day-bounded count starts over. */
export const localDay = (at: Date): string =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`

export const systemClock: Clock = { now: () => new Date() }

export interface FixedClock extends Clock {
  set(at: Date): void
  advance(ms: number): void
}

/** A clock that moves only when told to. */
export function fixedClock(start: Date | string): FixedClock {
  let at = new Date(start)
  return {
    now: () => new Date(at),
    set: (next) => {
      at = new Date(next)
    },
    advance: (ms) => {
      at = new Date(at.getTime() + ms)
    },
  }
}
