import { describe, expect, test } from 'bun:test'
import type { AccountLines } from '@software-factory/contract'
import { ALL, lineRows, onlyPick, shownLines, standApart, toggledLine } from '../src/lib/account-lines.ts'

const HOUR = 3_600_000
const START = Date.parse('2026-11-19T10:00:00Z')
const at = (hours: number) => new Date(START + hours * HOUR).toISOString()

/** Two hours back and two ahead, one reset half an hour before the end. */
const LINES: AccountLines = {
  at: at(2),
  start: at(0),
  step_h: 1,
  now: 2,
  accounts: [{ id: 'a', used: [10, 20, 30, 40, 0], resets: [{ at: at(3.5), before: 45 }] }],
  all: { used: [50, 50, 50, 50, 50], resets: [{ at: at(3.5), before: 60, after: 40 }] },
  reason: null,
}

const rows = (shown: string[], figures: Record<string, number | null> = {}, old = false) =>
  lineRows(LINES, shown, figures, { pool: null, old })
const hours = (of: { at: Date }[]) => of.map((row) => (row.at.getTime() - START) / HOUR)

describe('the pick', () => {
  test('at rest, and with what is gone, all together alone', () => {
    expect(shownLines([], ['a'])).toEqual([ALL])
    expect(shownLines(['gone'], ['a'])).toEqual([ALL])
    expect(shownLines(['a', ALL], ['a'])).toEqual([ALL, 'a'])
  })
  test('a box adds or removes a line, and the rest stores nothing', () => {
    expect(toggledLine([ALL], 'a')).toEqual([ALL, 'a'])
    expect(toggledLine([ALL, 'a'], ALL)).toEqual(['a'])
    expect(toggledLine([ALL, 'a'], 'a')).toEqual([])
    expect(toggledLine(['a'], 'a')).toEqual([])
    expect(onlyPick([ALL])).toEqual([])
  })
})

describe('the rows of the chart', () => {
  test('a reset is a fall at its hour', () => {
    const drawn = rows(['a'])
    const fall = drawn.filter((row) => Math.abs((row.at.getTime() - START) / HOUR - 3.5) < 0.01)
    expect(fall.map((row) => row.usual.a)).toEqual([45, 0])
  })
  test('all together falls to what it keeps', () => {
    const drawn = rows([ALL])
    expect(drawn.map((row) => row.usual[ALL])).toContain(40)
  })
  test('now says the figure of the row, on both sides', () => {
    const now = rows(['a'], { a: 33 }).find((row) => row.at.getTime() === START + 2 * HOUR)
    expect(now?.past.a).toBe(33)
    expect(now?.usual.a).toBe(33)
  })
  test('an old reading ends where it was read', () => {
    const drawn = rows(['a'], {}, true)
    expect(hours(drawn)).toEqual([0, 1, 2])
  })
  test('an account outside the forecast draws its past only', () => {
    const lines = { ...LINES, accounts: [{ id: 'a', used: [10, 20, 30, null, null], resets: [] }] }
    const drawn = lineRows(lines, ['a'], {}, { pool: null, old: false })
    expect(drawn.map((row) => row.usual.a)).toEqual([null, null, 30, null, null])
  })
})

describe('the names on the lines', () => {
  test('stand at their values, apart and inside the plot', () => {
    expect(standApart([100, 20], 200)).toEqual([100, 20])
    expect(standApart([50, 52], 200)).toEqual([50, 64])
    expect(standApart([0, 200, 199], 200)).toEqual([7, 193, 179])
  })
})
