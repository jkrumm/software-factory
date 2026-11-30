import * as z from 'zod'

/** `2026-11-13` or `2026-11-13T09:00:00Z`; a date is midnight UTC. A datetime without an offset is UTC too. */
export const NotBefore = z
  .string()
  .refine(
    (value) => /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(value),
    'an ISO date or datetime',
  )
  .refine((value) => !Number.isNaN(notBeforeMs(value)), 'a real date')

/** The instant of a `not_before` value, in UTC where it names no offset. */
export function notBeforeMs(value: string): number {
  const hasOffset = /(Z|[+-]\d{2}:\d{2})$/.test(value)
  return Date.parse(value.includes('T') && !hasOffset ? `${value}Z` : value)
}
