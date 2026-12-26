import { expect, test } from 'bun:test'
import { EDGE_STOP_MIN, type EdgeNeed, notNeededShare, stopsEdges } from '../../src/kernel/edge-need.ts'

const need = (over: Partial<EdgeNeed> = {}): EdgeNeed => ({
  source: 'triage',
  added: 20,
  needed: 2,
  notNeeded: 10,
  unknown: 8,
  removed: 0,
  ...over,
})

test('the share counts only measured edges; no measured edge has no share', () => {
  expect(notNeededShare(need())).toBeCloseTo(10 / 12)
  expect(notNeededShare(need({ needed: 0, notNeeded: 0 }))).toBeNull()
})

test('a source is stopped only when enough edges were measured and most were not needed', () => {
  expect(stopsEdges(need())).toBe(true)
  expect(stopsEdges(need({ notNeeded: EDGE_STOP_MIN - 3, needed: 2 }))).toBe(false)
  expect(stopsEdges(need({ notNeeded: 6, needed: 6 }))).toBe(false)
  expect(stopsEdges(need({ notNeeded: 7, needed: 5 }))).toBe(false)
  expect(stopsEdges(need({ notNeeded: 8, needed: 4 }))).toBe(true)
  expect(stopsEdges(undefined)).toBe(false)
})
