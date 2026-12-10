import { expect, test } from 'bun:test'
import type { ProjectChecks } from '@software-factory/contract'
import {
  checksHeadline,
  dayLabels,
  findingTitle,
  healthOf,
  historyWords,
  laneWords,
  nextRows,
  planSummary,
  planWhy,
  productionHeadline,
  standingAge,
  standingWords,
} from '../src/lib/project.ts'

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
      production: { watching: [], incidents: [], regressions: [], healed: [], monitors: [] },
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

const quiet = { watching: [], incidents: [], regressions: [], healed: [], monitors: [] }
const issueOf = (id: string) => ({ id, title: id, kind: 'bug' })
const open = (id: string, reason: string) => ({
  ...issueOf(id),
  openedAt: '2026-11-15T12:00:00Z',
  open: true,
  standing: { count: 'inWork' as const, reason },
})

test('production counts each open Issue once and says what waits on the owner', () => {
  expect(productionHeadline(quiet)).toEqual({ tone: 'good', text: 'Healthy: no open incident or regression' })
  const regression = { ...issueOf('issue_1'), at: '2026-11-14T12:00:00Z', standing: null }
  expect(productionHeadline({ ...quiet, incidents: [open('issue_1', 'on you')], regressions: [regression] })).toEqual({
    tone: 'bad',
    text: 'Not healthy: 1 incident open',
  })
  expect(productionHeadline({ ...quiet, regressions: [regression] })).toEqual({
    tone: 'warn',
    text: 'Regressed: 1 regression open',
  })
})

test('History names only what it holds', () => {
  expect(historyWords(quiet)).toBe('')
  const healed = { ...issueOf('issue_2'), at: '2026-11-10T12:00:00Z', closedAt: '2026-11-15T12:00:00Z' }
  expect(historyWords({ ...quiet, healed: [healed], watching: [{ ...issueOf('issue_3'), since: healed.at }] })).toBe(
    '1 healed regression, 1 in Watch',
  )
})

test('a finding older than 7 days is red, and its title drops the prefix the card says already', () => {
  expect(standingAge('2026-11-07T12:00:00Z', NOW)).toEqual({ text: '9 d', tone: 'bad' })
  expect(standingAge('2026-11-16T09:00:00Z', NOW)).toEqual({ text: '3 h', tone: 'warn' })
  expect(findingTitle('Hygiene: broken links')).toBe('Broken links')
  expect(standingWords({ count: 'inWork', reason: 'on you' })).toEqual({ text: 'Waits on you', tone: 'warn' })
  expect(standingWords({ count: 'inWork', reason: 'running' }).text).toBe('In work')
  expect(checksHeadline({ lastPassAt: '2026-11-16T10:00:00Z', outcome: 'answered', findings: 2, notRun: 1 })).toEqual({
    tone: 'warn',
    text: '2 findings need a look',
  })
})

test("a plan row's reason names the rows it waits for by title and a time as a day", () => {
  const rows = [{ key: 'first', title: 'Draft the schema' }]
  const day = (at: Date) => at.toISOString().slice(0, 10)
  expect(planWhy('after demo:first, other:second', 'demo', rows, day)).toBe('after “Draft the schema”, other:second')
  expect(planWhy('not before 2099-01-01T09:00:00Z', 'demo', rows, day)).toBe('not before 2099-01-01')
  expect(planWhy('held by the owner', 'demo', rows, day)).toBe('held by the owner')
})
