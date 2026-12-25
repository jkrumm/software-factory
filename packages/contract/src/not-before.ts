import * as z from 'zod'

/** `2026-11-13` or `2026-11-13T09:00:00Z`; a date is midnight UTC. A datetime without an offset is UTC too. */
export const NotBefore = z
  .string()
  .refine(
    (value) => /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(value),
    'an ISO date or datetime',
  )
  .refine((value) => !Number.isNaN(notBeforeMs(value)) && isCalendarDay(value.slice(0, 10)), 'a real date')

/** Whether the calendar has the day: `Date.parse` takes `2026-02-30` for the 2nd of March. */
function isCalendarDay(day: string): boolean {
  const at = Date.parse(day)
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(day)
}

/** The instant of a `not_before` value, in UTC where it names no offset. */
export function notBeforeMs(value: string): number {
  const hasOffset = /(Z|[+-]\d{2}:\d{2})$/.test(value)
  return Date.parse(value.includes('T') && !hasOffset ? `${value}Z` : value)
}
