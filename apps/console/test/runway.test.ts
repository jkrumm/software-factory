import { expect, test } from 'bun:test'
import { type RunwayLater, type RunwayProject, runwayRangeWords } from '@software-factory/contract'
import { dryWords, laterLine, planNext, runwayRows, runwayWords, shippedIn, trackDays } from '../src/lib/runway.ts'

const NOW = Date.parse('2026-12-09T12:00:00Z')

const project = (name: string, over: Partial<RunwayProject> = {}): RunwayProject => ({
  project: name,
  minutes: 60,
  running: 0,
  ready: 1,
  blocked: 0,
  days: { low: 0.1, high: 0.2 },
  hours: 5,
  paces: [],
  shipped: [],
  why: null,
  ...over,
})
const shipped = (...counts: number[]) => counts.map((count, at) => ({ day: `2026-12-0${at + 1}`, count }))

test('a range is in hours under a day, in days from there, whole from ten', () => {
  expect(runwayRangeWords({ low: 0.08, high: 0.125 })).toBe('2–3 h')
  expect(runwayRangeWords({ low: 0.09, high: 0.09 })).toBe('2 h')
  expect(runwayRangeWords({ low: 1.24, high: 2 })).toBe('1.2–2 days')
  expect(runwayRangeWords({ low: 1, high: 1 })).toBe('1 day')
  expect(runwayRangeWords({ low: 0.5, high: null })).toBe('at least 12 h')
  expect(runwayRangeWords({ low: 0.1, high: 18.4 })).toBe('2 h to 18 days')
  // work that rounds to nothing is still work, never "0 h"
  expect(runwayRangeWords({ low: 0, high: 0.01 })).toBe('under 1 h')
  expect(runwayRangeWords({ low: 0, high: 3.7 })).toBe('under 1 h to 3.7 days')
  expect(runwayRangeWords({ low: 0, high: 0.05 })).toBe('up to 1 h')
})

test('nothing queued is dry, most shipped first; queued work stands shortest first, no pace last', () => {
  const { dry, queued } = runwayRows({
    projects: [
      project('long', { days: { low: 2, high: 3 } }),
      project('quiet', { ready: 0, shipped: shipped(1) }),
      project('stuck', { days: null }),
      project('busy', { ready: 0, shipped: shipped(4, 5) }),
      project('short'),
    ],
  })
  expect(dry.map((p) => p.project)).toEqual(['busy', 'quiet'])
  expect(queued.map((p) => p.project)).toEqual(['short', 'long', 'stuck'])
})

test('under a day, and nothing queued, is the one to plan; no pace says nothing', () => {
  expect(planNext(project('a'))).toBe(true)
  expect(planNext(project('a', { ready: 0, days: { low: 0, high: 0 } }))).toBe(true)
  expect(planNext(project('a', { days: { low: 1, high: 4 } }))).toBe(false)
  expect(planNext(project('a', { days: null }))).toBe(false)
  expect(runwayWords(project('a', { ready: 0 }))).toBe('No work left')
  expect(runwayWords(project('a', { days: null }))).toBe('No pace')
})

test('shipped is summed over the last days; a bar’s track is never under a day', () => {
  expect(shippedIn({ shipped: shipped(9, 1, 2, 3) }, 3)).toBe(6)
  expect(trackDays([project('a')])).toBe(1)
  expect(trackDays([project('a', { days: { low: 2, high: 5 } })])).toBe(5)
})

test('when it runs dry is said over both paces, in UTC days', () => {
  const pace = (dryAt: string | null) => ({ windowDays: 7, minutesPerDay: 1, days: 1, dryAt, weekday: null })
  expect(dryWords({ paces: [pace('2026-12-09T15:00:00Z'), pace('2026-12-09T14:00:00Z')] }, NOW)).toBe('runs out today')
  expect(dryWords({ paces: [pace('2026-12-10T01:00:00Z'), pace('2026-12-12T01:00:00Z')] }, NOW)).toBe(
    'runs out tomorrow to Sat',
  )
  expect(dryWords({ paces: [pace('2026-12-30T01:00:00Z')] }, NOW)).toBe('runs out 30 Dec')
  expect(dryWords({ paces: [pace(null)] }, NOW)).toBeNull()
})

test('the line under the block counts what waits for a date or behind his items', () => {
  const later = (kind: RunwayLater['kind'], date: string | null): RunwayLater => ({
    project: 'a',
    ref: 'issue_1',
    title: 't',
    kind,
    by: 'issue_1',
    date,
    why: 'w',
  })
  const rows = [later('date', '2026-12-10T00:00:00Z'), later('date', null), later('owner', null)]
  expect(laterLine(rows, 1)).toBe(
    'Not in these figures: 2 Issues wait for a date (next 10 Dec) · 1 Issue is held behind your 1 item',
  )
  expect(laterLine([later('owner', null), later('owner', null)], 3)).toBe(
    'Not in these figures: 2 Issues are held behind your 3 items',
  )
  expect(laterLine([later('owner', null)], 0)).toBe('Not in these figures: 1 Issue is held by what you set')
  // a switch of his own is no wait and no hold of an item
  expect(laterLine([later('switch', null)], 0)).toBeNull()
  expect(laterLine([], 0)).toBeNull()
})
