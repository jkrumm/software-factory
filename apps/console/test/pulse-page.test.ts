import { expect, test } from 'bun:test'
import { limitName, QUEUE_REASONS } from '@software-factory/contract'
import { ageShort } from '../src/lib/pulse-page.ts'
import { REASON_WORDS } from '../src/lib/work.ts'

test('an Issue being filed is named where a limit is named', () => {
  expect(limitName('settling')).toBe(REASON_WORDS.settling)
  expect(REASON_WORDS.settling).toBe('Being filed')
})

test('every limit has a name of its own, never the stored key', () => {
  for (const reason of [...QUEUE_REASONS, 'settling']) expect(limitName(reason)).not.toBe(reason)
})

test('how long since is said short', () => {
  expect(ageShort('2026-11-22T00:00:00Z', Date.parse('2026-12-04T00:00:00Z'))).toBe('12 d')
})
