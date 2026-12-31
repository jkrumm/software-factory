import { expect, test } from 'bun:test'
import type { PlanRoadmapEntry, PlanRoadmapModel } from '@software-factory/contract'
import {
  buildingRows,
  doneRows,
  endAt,
  isBuilding,
  laterRows,
  monthsWords,
  openOnDone,
  markLine,
  pausedCount,
  planDetailOf,
  planNameOf,
  standsWords,
} from '../src/lib/plan-roadmap.ts'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const now: PlanRoadmapEntry['now'] = { state: 'building', holder: null, since: null, until: null, sentence: '' }

const entry = (over: Partial<PlanRoadmapEntry> = {}): PlanRoadmapEntry => ({
  plan: 'app/launch',
  product: 'app',
  title: 'Launch',
  name: 'Launch',
  about: [],
  unknownAbout: [],
  outcome: null,
  now,
  phase: 'building',
  documents: [],
  documentCount: 0,
  built: 2,
  buildTotal: 4,
  steps: [],
  atOnce: 0,
  proofDate: null,
  measures: [],
  state: 'building',
  rows: { done: 2, inWork: 1, waiting: 1, held: 0, total: 4 },
  chunks: [],
  closed: Array.from({ length: 14 }, (_, back) => ({
    day: new Date(Date.parse('2026-11-26T00:00:00Z') + back * 86_400_000).toISOString().slice(0, 10),
    rows: back === 13 ? 3 : 0,
  })),
  end: { endsAt: null, hoursLeft: null, by: 'unknown', why: 'Paused' },
  next: '1 at work, the last one',
  pending: null,
  marks: [],
  initiative: null,
  ...over,
})

const model = (entries: PlanRoadmapEntry[], recent: PlanRoadmapModel['recent'] = []): PlanRoadmapModel => ({
  at: new Date(NOW).toISOString(),
  doneRecently: recent.length,
  recent,
  planned: [],
  entries,
  later: [],
  initiatives: [],
  folded: { count: 0, items: [], next: null, plans: [] },
})

const dateMark = (at: string): PlanRoadmapEntry['marks'][number] => ({
  kind: 'date',
  row: 'a-read',
  title: 'Read it',
  short: 'Read it',
  at,
  days: null,
  ref: null,
  default: null,
})

const at = (state: PlanRoadmapEntry['now']['state'], over: Partial<PlanRoadmapEntry['now']> = {}) =>
  entry({ now: { ...now, state, ...over } })

test('Building holds the plans being built and the ones that wait for him; every other state is off it', () => {
  expect(isBuilding(at('building'))).toBe(true)
  expect(isBuilding(at('waiting', { holder: 'you' }))).toBe(true)
  expect(isBuilding(at('waiting', { holder: 'date' }))).toBe(false)
  expect(isBuilding(at('proving'))).toBe(false)
  expect(isBuilding(at('over'))).toBe(false)
  expect(isBuilding(at('later'))).toBe(false)
  expect(isBuilding(entry({ phase: 'paused' }))).toBe(false)
})

test('each state is one word and one line', () => {
  const until = '2026-12-27T00:00:00Z'
  expect(standsWords(at('building'))).toBe('Building')
  expect(standsWords(at('waiting', { holder: 'you' }))).toBe('Waiting for you')
  expect(standsWords(at('waiting', { holder: 'plan' }))).toBe('Waiting for another plan')
  expect(standsWords(at('waiting', { holder: 'release' }))).toBe('Waiting for a release')
  expect(standsWords(at('waiting', { holder: 'pull_request' }))).toBe('Waiting for a pull request')
  expect(standsWords(at('waiting', { holder: 'stopped' }))).toBe('Waiting for a row on hold')
  expect(standsWords(at('waiting', { holder: 'date', until }))).toBe('Waiting until 27 Dec')
  expect(standsWords(at('waiting'))).toBe('Waiting')
  expect(standsWords(at('proving', { until }))).toBe('Proving until 27 Dec')
  expect(standsWords(at('over'))).toBe('Over')
  expect(standsWords(at('later'))).toBe('Later')
})

test('an answer kept from before `now` falls back to the word of its phase', () => {
  const kept = (phase: PlanRoadmapEntry['phase']) => ({ ...entry({ phase }), now: undefined })
  expect(standsWords(kept('building'))).toBe('Building')
  expect(standsWords(kept('proving'))).toBe('Proving no date')
  expect(standsWords(kept('paused'))).toBe('Later')
})

const endsOn = (iso: string) => ({ endsAt: iso, hoursLeft: 48, by: 'pace' as const, why: null })

test("the end is the read's own; none without one", () => {
  expect(endAt(entry())).toBeNull()
  expect(endAt(entry({ end: endsOn('2026-12-12T12:00:00Z') }))).toBe(Date.parse('2026-12-12T12:00:00Z'))
})

test('Building lists the plans a lead builds in the owner order, with the end or why there is none', () => {
  const rows = buildingRows(
    model([
      entry({ plan: 'app/a', name: 'A', end: endsOn('2026-12-12T12:00:00Z') }),
      entry({ plan: 'app/b', name: 'B', now: { ...now, state: 'waiting', holder: 'date' } }),
      entry({ plan: 'app/c', name: 'C', now: { ...now, state: 'waiting', holder: 'you' } }),
    ]),
    NOW,
  )
  expect(rows.map((row) => [row.name, row.built, row.total, row.atWork, row.ends, row.stands])).toEqual([
    ['A', 2, 4, 1, 'about 12 December', 'building'],
    ['C', 2, 4, 1, 'Paused', 'waiting'],
  ])
})

test('Done lists the finished plans latest first, then the open ones by their nearest date; later plans on neither', () => {
  const waiting = (holder: 'date' | 'release', until: string | null) => ({
    ...now,
    state: 'waiting' as const,
    holder,
    until,
  })
  const rows = doneRows(
    model(
      [
        entry({ plan: 'app/run', name: 'Run' }),
        entry({ plan: 'app/late', name: 'Late', now: waiting('date', '2026-12-31T00:00:00Z') }),
        entry({
          plan: 'app/proof',
          name: 'Proof',
          built: 4,
          now: { ...now, state: 'proving', until: '2026-12-20T00:00:00Z' },
        }),
        entry({ plan: 'app/rel', name: 'Release', now: waiting('release', null) }),
        entry({ plan: 'app/off', name: 'Off', phase: 'paused' }),
      ],
      [
        {
          plan: 'app/old',
          product: 'app',
          name: 'Old',
          outcome: null,
          now,
          shipped: 7,
          built: 5,
          total: 5,
          documents: [],
          documentCount: 0,
          at: '2026-12-01T10:00:00Z',
          card: { verdict: 'not_measured', figures: [], notReached: [], elsewhere: [], left: [], pictures: [] },
          initiative: null,
        },
      ],
    ),
  )
  expect(rows.map((row) => [row.name, row.standing, row.when, `${row.built}/${row.total}`])).toEqual([
    ['Old', 'over', 'on 1 Dec', '5/5'],
    ['Proof', 'proving', 'until 20 Dec', '4/4'],
    ['Late', 'waiting', 'until 31 Dec', '2/4'],
    ['Release', 'waiting', 'for a release', '2/4'],
  ])
})

test('the paused plans are counted for the footer', () => {
  expect(pausedCount(model([entry(), entry({ phase: 'paused', state: 'paused' })]))).toBe(1)
})

test('the panel finds an open plan, then a finished one, else none; its title is the plan name', () => {
  const m = model(
    [entry({ plan: 'app/open', name: 'Open' })],
    [
      {
        plan: 'app/old',
        product: 'app',
        name: 'Old',
        outcome: null,
        now,
        shipped: 2,
        built: 2,
        total: 2,
        documents: [],
        documentCount: 0,
        at: '2026-12-01T10:00:00Z',
        card: { verdict: 'not_measured', figures: [], notReached: [], elsewhere: [], left: [], pictures: [] },
        initiative: null,
      },
    ],
  )
  expect(planDetailOf(m, 'app/open')?.kind).toBe('open')
  expect(planDetailOf(m, 'app/old')?.kind).toBe('done')
  expect(planDetailOf(m, 'app/none')).toBeNull()
  expect(planNameOf(m, 'app/old')).toBe('Old')
  expect(planNameOf(undefined, 'app/x')).toBe('app/x')
})

test('a mark says its title and when', () => {
  expect(markLine(dateMark('2026-12-27T00:00:00Z'))).toBe('Read it: on 27 Dec')
  expect(
    markLine({
      kind: 'owner',
      row: 'a',
      title: 'Ship it',
      short: 'Ship it',
      at: '2026-12-30T00:00:00Z',
      days: null,
      ref: null,
      default: 'yes',
    }),
  ).toBe('Ship it: needs you until 30 Dec, default yes')
})

const group = (
  over: Partial<PlanRoadmapModel['initiatives'][number]> = {},
): PlanRoadmapModel['initiatives'][number] => ({
  id: 'app/sweep',
  name: 'The cleanup',
  outcome: 'It is clean',
  window: null,
  now: { ...now, state: 'building' },
  built: 287,
  total: 718,
  over: 31,
  overAt: null,
  card: null,
  plans: ['app/a', 'app/b'].map((plan) => ({
    plan,
    name: plan,
    phase: 'building',
    state: 'building',
    built: 1,
    total: 2,
  })),
  ...over,
})

const withGroup = (one: PlanRoadmapModel['initiatives'][number]): PlanRoadmapModel => ({
  ...model([
    entry({ plan: 'app/a', name: 'A' }),
    entry({ plan: 'app/alone', name: 'Alone' }),
    entry({ plan: 'app/b', name: 'B', now: { ...now, state: 'proving' } }),
  ]),
  initiatives: [one],
})

test('a group is one line in the table of its state, and its plans stand nowhere else', () => {
  const read = withGroup(group())
  expect(buildingRows(read, NOW).map((row) => [row.plan, row.built, row.total, row.atWork])).toEqual([
    ['group:app/sweep', 287, 718, 2],
    ['app/alone', 2, 4, 1],
  ])
  expect(doneRows(read)).toEqual([])
  expect(openOnDone(read)).toBe(0)
  expect(planNameOf(read, 'group:app/sweep')).toBe('The cleanup')
  expect(planDetailOf(read, 'group:app/sweep')?.kind).toBe('group')
})

test('a waiting group moves to Done, whose footer counts its open plans', () => {
  const read = withGroup(group({ now: { ...now, state: 'waiting', holder: 'date' } }))
  expect(doneRows(read).map((row) => row.plan)).toEqual(['group:app/sweep'])
  expect(openOnDone(read)).toBe(2)
})

test('an over group stays 14 days; a later one has no line and its plans stand as themselves', () => {
  const over = (at: string) => group({ now: { ...now, state: 'over' }, overAt: at })
  expect(doneRows(withGroup(over('2026-12-01T00:00:00Z'))).map((row) => row.plan)).toEqual(['group:app/sweep'])
  expect(planDetailOf(withGroup(over('2026-11-01T00:00:00Z')), 'group:app/sweep')).toBeNull()
  const later = withGroup(group({ now: { ...now, state: 'later' } }))
  expect(buildingRows(later, NOW).map((row) => row.plan)).toEqual(['app/a', 'app/alone'])
})

const later = (
  plan: string,
  over: Partial<PlanRoadmapModel['later'][number]> = {},
): PlanRoadmapModel['later'][number] => ({
  plan,
  product: plan.split('/')[0] ?? plan,
  name: plan.split('/')[1] ?? plan,
  about: [],
  outcome: null,
  now: { ...now, state: 'later' },
  window: null,
  when: null,
  after: [],
  releasedBy: 'owner',
  rows: 1,
  initiative: null,
  ...over,
})

const initiative = (plans: string[]): PlanRoadmapModel['initiatives'][number] => ({
  id: 'app/trust',
  name: 'Trust',
  outcome: 'Teams trust it.',
  window: null,
  now: { ...now, state: 'later' },
  built: 0,
  total: 2,
  over: 0,
  overAt: null,
  card: null,
  plans: plans.map((plan) => ({
    plan,
    name: plan.split('/')[1] ?? plan,
    phase: 'later',
    state: 'later',
    built: 0,
    total: 1,
  })),
})

test("Later lists the initiatives' plans first, then the rest by product, keeping the read's order inside each", () => {
  const rows = laterRows({
    ...model([]),
    initiatives: [initiative(['zoo/second', 'app/first'])],
    // as the read orders them: the initiative's by its file, then the rest by month and name
    later: [
      later('zoo/second', { initiative: 'app/trust' }),
      later('app/first', { initiative: 'app/trust' }),
      later('web/dated', { window: { from: '2027-07', to: null } }),
      later('api/one'),
      later('web/undated'),
    ],
  })
  expect(rows.map((row) => row.plan)).toEqual(['zoo/second', 'app/first', 'api/one', 'web/dated', 'web/undated'])
  expect(rows.map((row) => row.group)).toEqual(['Trust', 'Trust', 'api', 'web', 'web'])
})

test('a later plan says when it is aimed at and what releases it', () => {
  expect(monthsWords({ from: '2027-07', to: '2027-12' })).toBe('Jul to Dec 2027')
  expect(monthsWords({ from: '2027-11', to: '2028-02' })).toBe('Nov 2027 to Feb 2028')
  expect(monthsWords({ from: '2027-07', to: '2027-07' })).toBe('Jul 2027')
  expect(monthsWords({ from: '2027-07', to: null })).toBe('from Jul 2027')
  const [aimed, worded, undated] = laterRows({
    ...model([entry()]),
    later: [
      later('app/a', { window: { from: '2027-07', to: null }, releasedBy: 'after', after: ['app/launch'] }),
      later('app/b', { when: 'when it is quiet' }),
      later('app/c'),
    ],
  })
  expect(aimed).toMatchObject({ when: 'from Jul 2027', release: 'after Launch' })
  expect(worded).toMatchObject({ when: 'when it is quiet', release: 'You promote' })
  expect(undated?.when).toBe('No date')
})
