import { expect, test } from 'bun:test'
import type { ProjectChecks } from '@software-factory/contract'
import {
  checksHeadline,
  dayLabels,
  findingTitle,
  historyWords,
  lampsOf,
  laneWords,
  nextRows,
  planRowWord,
  planSummary,
  planWhy,
  productionHeadline,
  standingAge,
  standingWords,
  waitWords,
  weekWords,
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
const quiet = { watching: [], incidents: [], regressions: [], healed: [], monitors: [] }
const lamps = (input: Partial<Parameters<typeof lampsOf>[0]>) =>
  lampsOf({ page: { production: quiet }, hygiene: undefined, plan: undefined, runway: undefined, now: NOW, ...input })
const checksLamp = (checks: Partial<ProjectChecks>, since = '2026-11-07T12:00:00Z') => {
  const swept = { lastPassAt: '2026-11-16T10:00:00Z', outcome: 'answered' as const, findings: 0, notRun: 0, ...checks }
  const findings = Array.from({ length: swept.findings }, () => ({
    probe: 'links',
    key: 'links',
    title: 'Broken links',
    count: 1,
    status: 'filed' as const,
    reason: null,
    issue: null,
    issueState: null,
    issueStanding: null,
    since,
  }))
  return lamps({ hygiene: { checks: swept, findings } })[1]
}

test('the checks lamp counts findings with the age of the oldest, and calls no unjudged pass clean', () => {
  expect(checksLamp({ lastPassAt: null, outcome: null })?.tone).toBe('neutral')
  expect(checksLamp({})).toMatchObject({ tone: 'good', title: 'No findings', text: expect.stringContaining('Swept') })
  expect(checksLamp({ findings: 3, notRun: 1 })).toMatchObject({
    tone: 'warn',
    title: '3 findings need a look',
    text: 'The oldest has stood 9 days.',
  })
  expect(checksLamp({ notRun: 2 })?.title).toBe('2 checks did not run')
  expect(checksLamp({ outcome: 'failed' })?.tone).toBe('bad')
  expect(checksLamp({ outcome: 'skipped' })).toMatchObject({ tone: 'neutral', title: 'No finding, files not judged' })
  expect(lamps({ hygieneFailed: true })[1]?.title).toBe('The checks did not load')
})

test('the production lamp says what is open and what waits on the owner, and is healthy only with nothing open', () => {
  expect(lamps({})[0]).toMatchObject({ tone: 'good', text: 'Nothing regressed or broke in 7 days.', action: null })
  const healed = { ...issueOf('issue_2'), at: '2026-11-10T12:00:00Z', closedAt: '2026-11-15T12:00:00Z' }
  expect(lamps({ page: { production: { ...quiet, healed: [healed] } } })[0]?.text).toBe(
    'No open incident or regression.',
  )
  expect(lamps({ page: { production: { ...quiet, incidents: [open('issue_1', 'on you')] } } })[0]).toMatchObject({
    tone: 'bad',
    title: 'Production is not healthy',
    text: '1 incident open, 1 waits on you.',
  })
  const regression = { ...issueOf('issue_3'), at: '2026-11-14T12:00:00Z', standing: null }
  expect(lamps({ page: { production: { ...quiet, regressions: [regression] } } })[0]).toMatchObject({
    tone: 'warn',
    title: 'Production has regressed',
    text: '1 regression open, the oldest for 2 days.',
  })
})

test('the plan lamp says how far the plan is, what moves and when the work runs out', () => {
  const rows = (['done', 'open', 'filable', 'waiting'] as const).map((state) => ({
    key: state,
    title: null,
    state,
    reason: null,
    issue: null,
  }))
  const empty = { running: 0, ready: 0, blocked: 0, days: null, paces: [] }
  const plan = { rows, pruned: 0, error: null } as unknown as NonNullable<Parameters<typeof lampsOf>[0]['plan']>
  const runway = { ...empty } as unknown as NonNullable<Parameters<typeof lampsOf>[0]['runway']>
  expect(lamps({ plan, runway })[2]).toMatchObject({
    tone: 'warn',
    title: '1 of 4 plan rows done',
    warning: 'No work left to run.',
    text: '1 open · 1 may file now · 1 waits.',
    share: 0.25,
  })
  expect(lamps({ plan })[2]).toMatchObject({ tone: 'accent', text: '1 open · 1 may file now · 1 waits.' })
  expect(lamps({ plan: { ...plan, rows: [] } })[2]).toMatchObject({ title: 'No plan', share: null })
})

test("why an Issue waits is the reason table's word, said as a sentence", () => {
  expect(waitWords('on you')).toBe('Waits on you')
  expect(waitWords('the accounts')).toBe('Waits for the accounts')
  expect(waitWords('your switch')).toBe('Held by your switch')
  expect(waitWords('cannot run here')).toBe('Cannot run here')
})

test('a week is said against the one before', () => {
  expect(weekWords(23, 20)).toBe('23 in 7 days · 3 more than the week before')
  expect(weekWords(2, 5)).toBe('2 in 7 days · 3 fewer than the week before')
  expect(weekWords(4, 4)).toBe('4 in 7 days · as many as the week before')
})

test('lanes read as words', () => {
  expect(laneWords({ apple: { leads: 1 }, light: { leads: 4 } })).toEqual(['apple: 1 at once', 'light: 4 at once'])
})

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

test('an open plan row is a word for what holds its Issue, and Open where the read does not say', () => {
  expect(planRowWord({ state: 'open', stands: 'later' })).toBe('Later')
  expect(planRowWord({ state: 'open', stands: 'work' })).toBe('In work')
  expect(planRowWord({ state: 'open', stands: 'waits' })).toBe('Waits')
  expect(planRowWord({ state: 'open' })).toBe('Open')
  expect(planRowWord({ state: 'done' })).toBe('Done')
  expect(planRowWord({ state: 'filable' })).toBe('May file')
})
