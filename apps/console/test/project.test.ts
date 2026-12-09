import { expect, test } from 'bun:test'
import type { ProjectChecks } from '@software-factory/contract'
import { dayLabels, healthOf, laneWords, nextRows, planSummary } from '../src/lib/project.ts'

const row = (key: string, state: 'done' | 'open' | 'filable' | 'waiting') => ({ key, state })

test('the plan summary counts each state and the done share', () => {
  const summary = planSummary({
    rows: [row('a', 'done'), row('b', 'done'), row('c', 'open'), row('d', 'filable'), row('e', 'waiting')],
    pruned: 0,
  })
  expect(summary).toEqual({ total: 5, done: 2, open: 1, filable: 1, waiting: 1, pruned: 0, percent: 40 })
  expect(planSummary({ rows: [], pruned: 0 }).percent).toBeNull()
})

test('a pruned done row counts as done and in the total', () => {
  const summary = planSummary({ rows: [row('a', 'done'), row('b', 'open')], pruned: 3 })
  expect(summary).toEqual({ total: 5, done: 4, open: 1, filable: 0, waiting: 0, pruned: 3, percent: 80 })
})

test('the next rows drop the done ones and put the open ones first, then those that may file, in plan order', () => {
  const rows = [row('a', 'waiting'), row('b', 'done'), row('c', 'filable'), row('d', 'open'), row('e', 'filable')]
  expect(nextRows(rows).map((r) => r.key)).toEqual(['d', 'c', 'e', 'a'])
})

test('seven day labels end at the given day', () => {
  const labels = dayLabels('2026-11-16T12:00:00Z')
  expect(labels).toHaveLength(7)
  expect(new Set(labels).size).toBe(7)
})

const NOW = Date.parse('2026-11-16T12:00:00Z')
const checksCell = (checks: Partial<ProjectChecks>) =>
  healthOf({
    page: {
      production: { watching: [], incidents: [], regressions: [], monitors: [] },
      projectError: null,
      source: 'file',
      syncedAt: null,
    },
    hygiene: {
      checks: { lastPassAt: '2026-11-16T10:00:00Z', outcome: 'answered', findings: 0, notRun: 0, ...checks },
    },
    plan: undefined,
    now: NOW,
  }).find((cell) => cell.key === 'checks')

test('the checks answer counts findings, says what did not run apart, and calls no unjudged pass clean', () => {
  expect(checksCell({ lastPassAt: null, outcome: null })?.tone).toBe('neutral')
  expect(checksCell({})).toMatchObject({ tone: 'good', text: expect.stringContaining('No findings, swept') })
  expect(checksCell({ findings: 3, notRun: 1 })).toMatchObject({
    tone: 'warn',
    text: expect.stringContaining('3 findings, 1 check did not run, swept'),
  })
  expect(checksCell({ notRun: 2 })?.text).toContain('2 checks did not run')
  expect(checksCell({ outcome: 'failed' })?.tone).toBe('bad')
  expect(checksCell({ outcome: 'skipped' })).toMatchObject({
    tone: 'neutral',
    text: expect.stringContaining('files not judged'),
  })
})

test('lanes read as words', () => {
  expect(laneWords({ apple: { leads: 1 }, light: { leads: 4 } })).toEqual(['apple: 1 at once', 'light: 4 at once'])
})
