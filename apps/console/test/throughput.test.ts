import { expect, test } from 'bun:test'
import { levelHeight } from '../src/lib/throughput.ts'

test('the kernel pressure levels are heights 0, 1 and 2, and an unread level is a gap', () => {
  expect([1, 2, 4, null].map(levelHeight)).toEqual([0, 1, 2, null])
})
