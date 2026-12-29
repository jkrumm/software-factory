import { expect, test } from 'bun:test'

import { endsTheHead, keptAway, leftTheHead, markingVisit } from '../src/lib/away.ts'

const night = { awayFrom: '2026-12-25T23:10:00.000Z', awayMs: 9 * 3_600_000 }

test('an absence is kept until he opens another place', () => {
  markingVisit()(night)
  expect(keptAway()).toBe(night.awayFrom)
  leftTheHead()
  expect(keptAway()).toBeUndefined()
})

test('a mark answered after he left the first screen keeps nothing', () => {
  const marked = markingVisit()
  leftTheHead()
  marked(night)
  expect(keptAway()).toBeUndefined()
})

test('two hours less a minute keeps nothing', () => {
  markingVisit()({ awayFrom: night.awayFrom, awayMs: 2 * 3_600_000 - 60_000 })
  expect(keptAway()).toBeUndefined()
})

test('the absence stands on the Overview and on /look, and ends on any other place', () => {
  expect(endsTheHead('/', '/results/look')).toBe(false)
  expect(endsTheHead('/results/look', '/')).toBe(false)
  expect(endsTheHead('/', '/work')).toBe(true)
  expect(endsTheHead('/results/look', '/issues/1')).toBe(true)
  expect(endsTheHead('/work', '/results/look')).toBe(false)
})
