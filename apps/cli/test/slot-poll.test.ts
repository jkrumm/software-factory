import { describe, expect, test } from 'bun:test'
import { queuedPollMs } from '../src/slot.ts'

describe('how often a queued caller asks again', () => {
  test('first in line at the poll, behind it five times less often, never past the longest poll', () => {
    expect(queuedPollMs(1_000, 0)).toBe(1_000)
    expect(queuedPollMs(1_000, 1)).toBe(5_000)
    expect(queuedPollMs(100, 7)).toBe(500)
    expect(queuedPollMs(3_000, 2)).toBe(5_000)
  })
})
