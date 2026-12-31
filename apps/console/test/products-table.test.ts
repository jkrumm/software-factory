import { expect, test } from 'bun:test'
import {
  headFigures,
  headSentence,
  holdOrder,
  type Order,
  shadeOf,
  shownRows,
  type TableRow,
  type TableSources,
  tableRows,
  workRow,
} from '../src/lib/products-table.ts'

const row = (name: string, over: Partial<TableRow> = {}): TableRow => ({
  key: name,
  name,
  work: false,
  shipped: [],
  atWorkHours: [],
  day: 0,
  atWork: 0,
  queued: 0,
  lasts: '',
  stopped: false,
  plan: null,
  chats: 0,
  lastShipAt: null,
  liveSince: null,
  upkeep: 0,
  his: 0,
  sign: null,
  stuck: 0,
  reports: 0,
  ...over,
})

const rows = [
  row('quiet'),
  row('Work repos', { key: '', work: true, atWork: 3, day: 2 }),
  row('shipped', { day: 9 }),
  row('busy', { atWork: 2 }),
  row('asks', { his: 1 }),
  row('broken', { sign: 'broken' }),
]
type Pick = Parameters<typeof shownRows>[1]
const shown = (pick: Pick, order: Order = 'moves', of = rows) => shownRows(of, pick, holdOrder(rows, order))
const names = (...args: Parameters<typeof shown>) => shown(...args).rows.map((one) => one.name)

test('broken, yours, at work, shipped today, then the quiet ones below a line, the work repos last', () => {
  expect(names({ q: '', only: '' })).toEqual(['broken', 'asks', 'busy', 'shipped', 'quiet', 'Work repos'])
  expect(shown({ q: '', only: '' }).split).toBe(4)
})

test('a pick or a search narrows, and only the default order draws the line', () => {
  expect(names({ q: '', only: 'atWork' }, 'name')).toEqual(['busy', 'Work repos'])
  expect(names({ q: 'BU', only: '' })).toEqual(['busy'])
  expect(names({ q: '', only: '' }, 'name')).toEqual(['asks', 'broken', 'busy', 'quiet', 'shipped', 'Work repos'])
  expect(shown({ q: '', only: '' }, 'name').split).toBe(-1)
})

test('the held order stays when a product changes, and one that is new stands last', () => {
  const later = [...rows.map((one) => (one.name === 'quiet' ? { ...one, atWork: 9 } : one)), row('new', { his: 4 })]
  const after = shown({ q: '', only: '' }, 'moves', later)
  expect(after.rows.map((one) => one.name)).toEqual(['broken', 'asks', 'busy', 'shipped', 'quiet', 'new', 'Work repos'])
  expect(after.split).toBe(4)
})

test('the head counts who has agents, what waits, what is broken and what shipped', () => {
  expect(headSentence(rows)).toBe('1 of 5 products has agents at work')
  expect(headSentence([row('a', { atWork: null })])).toBe('1 product')
  expect(headFigures(rows, true)).toEqual({ yours: 1, broken: 'broken is broken', shipped: 11 })
  expect(headFigures([row('a')], true).broken).toBe('none is broken')
  expect(headFigures([row('a')], false).broken).toBeNull()
})

test('the shade of an hour: none, one, two to three, four or more', () => {
  expect([0, 0.4, 1.6, 3.4, 3.5].map(shadeOf)).toEqual([0, 1, 2, 2, 3])
})

test('the work repos are one row of figures, and no read of them is no row', () => {
  expect(workRow(undefined)).toBeNull()
  expect(workRow(null)).toBeNull()
})

test('the next plan is one with a step left; a built one is named only alone, as being proven', () => {
  const entry = (name: string, built: number) => ({
    plan: name,
    name,
    product: 'basalt',
    phase: 'building',
    built,
    buildTotal: 4,
    steps: [],
  })
  const head = {
    key: 'basalt',
    name: 'basalt',
    repos: [],
    nextPlan: null,
    counts: {},
    hours: {},
    findings: 0,
    his: 0,
    chats: { open: 0 },
    lastShippedAt: null,
  }
  const planOf = (...entries: ReturnType<typeof entry>[]) =>
    tableRows({ heads: [head], roadmap: { entries }, down: new Set() } as unknown as TableSources)[0]?.plan

  expect(planOf(entry('whole', 4), entry('half', 2), entry('later', 0))).toMatchObject({
    name: 'half',
    proving: false,
    more: 1,
  })
  expect(planOf(entry('whole', 4))).toMatchObject({ name: 'whole', proving: true, end: null, more: 0 })
})
