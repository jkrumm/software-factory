import * as z from 'zod'

/**
 * A temporary setting is written as `<value> until <time>` (`off until 2027-01-04T00:00:00Z`): the value holds before that
 * instant and no longer from it on, so whoever reads the setting asks the clock at each question.
 */
export interface UntilValue {
  value: string
  until: Date
}

/** A setting in force with an end, as a read lists it. */
export interface TimedSetting {
  /** the setting's name in the env file */
  name: string
  value: string
  until: Date
  /** what the factory does until then, as a title */
  holds: string
}

const FORM = /^(\S+) until (\S+)$/
const Instant = z.iso.datetime({ offset: true })

/** `text` read as `<value> until <time>` (ISO 8601 with `Z` or an offset); null when it is not that form or the time is no date. */
export function readUntil(text: string): UntilValue | null {
  const [, value, time] = FORM.exec(text) ?? []
  if (value === undefined || !Instant.safeParse(time).success) return null
  return { value, until: new Date(time as string) }
}
