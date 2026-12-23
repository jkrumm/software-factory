import { expect, test } from 'bun:test'
import { BACKOFF_RUNGS, backoffUntil, withoutAwaitedBlocks } from '../../src/kernel/backoff.ts'

const record = (kind: string, payload: Record<string, unknown> = {}, actor = 'lead') => ({ kind, payload, actor })

test('blocks after the first backoff of an attempt are not the lead struggling', () => {
  const first = record('stalled', { cause: 'blocked' })
  const unreported = record('stalled', { cause: 'unreported' })
  const records = [
    record('admitted'),
    first,
    record('answered', { hold: '2026-11-26T17:00:00Z' }, 'judge'),
    record('stalled', { cause: 'blocked' }),
    unreported,
  ]
  expect(withoutAwaitedBlocks(records).filter((r) => r.kind === 'stalled')).toEqual([first, unreported])
  // a new attempt counts its own stalls
  const next = [...records, record('admitted'), first]
  expect(withoutAwaitedBlocks(next)).toEqual(next)
})

test('the ladder has three rungs: one, six and twelve hours, and stays on the last', () => {
  const now = new Date('2026-11-30T00:00:00Z')
  const hours = (prior: number) => (Date.parse(backoffUntil(now, prior)) - now.getTime()) / 3_600_000
  expect(BACKOFF_RUNGS).toBe(3)
  expect(hours(0)).toBe(1)
  expect(hours(1)).toBe(6)
  expect(hours(2)).toBe(12)
  expect(hours(3)).toBe(12)
})
