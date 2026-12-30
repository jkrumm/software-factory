import { expect, test } from 'bun:test'
import { headSentence, shadeOf, shownRows, stuckWords, type TableRow, workRow } from '../src/lib/products-table.ts'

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
  plan: null,
  liveSince: null,
  upkeep: 0,
  his: 0,
  sign: null,
  stuck: 0,
  reports: 0,
  ...over,
})

const rows = [
  row('quiet', { day: 9 }),
  row('Work repos', { key: '', work: true, atWork: 3 }),
  row('busy', { atWork: 2 }),
  row('stuck', { atWork: 1, stuck: 1, sign: 'stuck' }),
  row('asks', { his: 1 }),
]
const names = (pick: Parameters<typeof shownRows>[1]) => shownRows(rows, pick).rows.map((one) => one.name)

test('what asks him, what is stuck and what moves stand first; the quiet ones below a line, the work repos last', () => {
  expect(names({ q: '', only: '', order: 'moves' })).toEqual(['asks', 'stuck', 'busy', 'quiet', 'Work repos'])
  expect(shownRows(rows, { q: '', only: '', order: 'moves' }).split).toBe(3)
})

test('a pick or a search narrows, and only the default order draws the line', () => {
  expect(names({ q: '', only: 'atWork', order: 'name' })).toEqual(['busy', 'stuck', 'Work repos'])
  expect(names({ q: 'BU', only: '', order: 'moves' })).toEqual(['busy'])
  expect(names({ q: '', only: '', order: 'shipped' })[0]).toBe('quiet')
  expect(shownRows(rows, { q: '', only: '', order: 'name' }).split).toBe(-1)
})

test('the head says what is broken and what is stuck, work repos aside', () => {
  expect(headSentence(rows, true)).toBe('Nothing is broken in 4 products')
  expect(headSentence(rows, false)).toBe('4 products')
  expect(headSentence([row('a', { sign: 'broken' })], true)).toBe('Something is broken in a')
  expect(stuckWords(rows)).toBe('One change is stuck in stuck.')
  expect(stuckWords([])).toBe('No change is stuck.')
})

test('the shade of an hour: none, one, two to three, four or more', () => {
  expect([0, 0.4, 1.6, 3.4, 3.5].map(shadeOf)).toEqual([0, 1, 2, 2, 3])
})

test('the work repos are one row of figures, and no read of them is no row', () => {
  expect(workRow(undefined)).toBeNull()
  expect(workRow(null)).toBeNull()
})
