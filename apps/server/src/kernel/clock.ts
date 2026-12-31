/** What time it is, a port so a test decides. */
export interface Clock {
  now(): Date
}

/** The host-local hour the owner's day begins: the end of his quiet hours. */
export const OWNER_DAY_HOUR = 7

/** The owner's quiet hours, in the host's local time: from this hour until `OWNER_DAY_HOUR`. */
export const QUIET_FROM = 23

/** The host-local instant the quiet hours last began, at or before `at`. */
export const quietStart = (at: Date): Date =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate() - (at.getHours() < QUIET_FROM ? 1 : 0), QUIET_FROM)

/** The host's calendar day (local time) of an instant, `YYYY-MM-DD`: where a day-bounded count starts over. */
export const localDay = (at: Date): string =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`

/** The host-local instant the owner's day that holds `at` began: OWNER_DAY_HOUR of that day, or of the day before before it. */
export const ownerDayStart = (at: Date): Date =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate() - (at.getHours() < OWNER_DAY_HOUR ? 1 : 0), OWNER_DAY_HOUR)

/** The next 07:00 local after `at`: what ends before it cannot wait for him to look on his own. */
export function nextMorning(at: Date): Date {
  const morning = new Date(at)
  morning.setHours(OWNER_DAY_HOUR, 0, 0, 0)
  if (morning.getTime() <= at.getTime()) morning.setDate(morning.getDate() + 1)
  return morning
}

/** Midnight host time of the day of `at`. */
export const dayStart = (at: Date): Date => new Date(at.getFullYear(), at.getMonth(), at.getDate())

/** Monday 00:00 host time of the week of `at`. */
export const weekStart = (at: Date): Date =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate() - ((at.getDay() + 6) % 7))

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
