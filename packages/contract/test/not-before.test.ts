import { expect, test } from 'bun:test'
import { NotBefore } from '../src/not-before.ts'

test('a date the calendar does not have is refused', () => {
  for (const value of ['2026-02-30', '2026-04-31T09:00:00Z', '2027-02-29'])
    expect(NotBefore.safeParse(value).success).toBe(false)
  for (const value of ['2028-02-29', '2026-11-13T09:00:00+02:00', '2026-11-13T00:30'])
    expect(NotBefore.safeParse(value).success).toBe(true)
})
