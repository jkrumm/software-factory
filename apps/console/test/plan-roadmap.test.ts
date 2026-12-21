import { expect, test } from 'bun:test'
import type { PlanRoadmapEntry, PlanRoadmapModel } from '@software-factory/contract'
import { buildingRows, doneRows, endAt, isBuilding, pausedCount } from '../src/lib/plan-roadmap.ts'

const NOW = Date.parse('2026-12-09T12:00:00Z')

const entry = (over: Partial<PlanRoadmapEntry> = {}): PlanRoadmapEntry => ({
  plan: 'app/launch',
  product: 'app',
  title: 'Launch',
  name: 'Launch',
  about: [],
  unknownAbout: [],
  outcome: null,
  phase: 'building',
  built: 2,
  buildTotal: 4,
  proofDate: null,
  measures: [],
  shelved: false,
  state: 'building',
  rows: { done: 2, inWork: 1, waiting: 1, held: 0, total: 4 },
  chunks: [],
  closed: Array.from({ length: 14 }, (_, back) => ({
    day: new Date(Date.parse('2026-11-26T00:00:00Z') + back * 86_400_000).toISOString().slice(0, 10),
    rows: back === 13 ? 3 : 0,
  })),
  estimateDays: null,
  pending: null,
  marks: [],
  ...over,
})

const model = (entries: PlanRoadmapEntry[], recent: PlanRoadmapModel['recent'] = []): PlanRoadmapModel => ({
  at: new Date(NOW).toISOString(),
  doneRecently: recent.length,
  recent,
  entries,
  folded: { count: 0, items: [], next: null, plans: [] },
})

const dateMark = (at: string): PlanRoadmapEntry['marks'][number] => ({
  kind: 'date',
  row: 'a-read',
  title: 'Read it',
  at,
  days: null,
  ref: null,
  default: null,
})

test('a plan is building while a build row is in work, can start or waits on him; else it is on Done', () => {
  expect(isBuilding(entry())).toBe(true)
  expect(isBuilding(entry({ state: 'next' }))).toBe(true)
  expect(isBuilding(entry({ state: 'waits_on_you' }))).toBe(true)
  expect(isBuilding(entry({ state: 'waiting_for_date' }))).toBe(false)
  expect(isBuilding(entry({ state: 'runs_dry' }))).toBe(false)
  expect(isBuilding(entry({ phase: 'proving', state: 'waiting_for_date' }))).toBe(false)
  expect(isBuilding(entry({ phase: 'paused', state: 'paused' }))).toBe(false)
})

test('the end is the estimate counted from now; none without one', () => {
  expect(endAt(entry(), NOW)).toBeNull()
  expect(endAt(entry({ estimateDays: 2 }), NOW)).toBe(NOW + 2 * 86_400_000)
})

test('Building lists the plans a lead builds in the owner order, with the end or why there is none', () => {
  const rows = buildingRows(
    model([
      entry({ plan: 'app/a', name: 'A', estimateDays: 3 }),
      entry({ plan: 'app/b', name: 'B', state: 'waiting_for_date' }),
      entry({ plan: 'app/c', name: 'C', state: 'waits_on_you' }),
      entry({ plan: 'app/d', name: 'D' }),
    ]),
    NOW,
  )
  expect(rows.map((row) => [row.name, row.built, row.total, row.atWork, row.ends])).toEqual([
    ['A', 2, 4, 1, '12 Dec'],
    ['C', 2, 4, 1, 'Needs you'],
    ['D', 2, 4, 1, 'No estimate'],
  ])
})

test('Done lists the open plans by their nearest date, then the finished ones latest first; paused plans on neither', () => {
  const rows = doneRows(
    model(
      [
        entry({ plan: 'app/run', name: 'Run' }),
        entry({ plan: 'app/late', name: 'Late', state: 'waiting_for_date', marks: [dateMark('2026-12-31T00:00:00Z')] }),
        entry({
          plan: 'app/proof',
          name: 'Proof',
          phase: 'proving',
          state: 'waiting_for_date',
          built: 4,
          proofDate: '2026-12-20T00:00:00Z',
        }),
        entry({ plan: 'app/dry', name: 'Dry', state: 'runs_dry' }),
        entry({ plan: 'app/off', name: 'Off', phase: 'paused', state: 'paused' }),
      ],
      [{ plan: 'app/old', product: 'app', name: 'Old', outcome: null, shipped: 7, at: '2026-12-01T10:00:00Z' }],
    ),
  )
  expect(rows.map((row) => [row.name, row.standing, row.when, `${row.built}/${row.total}`])).toEqual([
    ['Proof', 'proving', 'until 20 Dec', '4/4'],
    ['Late', 'scheduled', 'next 31 Dec', '2/4'],
    ['Dry', 'stalled', 'no row can start', '2/4'],
    ['Old', 'done', 'on 1 Dec', '7/7'],
  ])
})

test('the paused plans are counted for the footer', () => {
  expect(pausedCount(model([entry(), entry({ phase: 'paused', state: 'paused' })]))).toBe(1)
})
