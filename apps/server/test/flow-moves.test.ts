import { describe, expect, test } from 'bun:test'
import { foldChecks } from '../src/read/flow-map.ts'

const move = (second: number, from: string, to: string, why: string | null = null) => ({
  issue: 'issue_1',
  product: 'argo',
  at: new Date(Date.UTC(2026, 11, 30, 4, 0, second)).toISOString(),
  from,
  to,
  name: 'Mail saves',
  minutes: 1,
  why,
})
const out = (second: number) => move(second, 'building', 'checking')
const back = (second: number, why: string | null = null) => move(second, 'checking', 'building', why)

describe('a change’s runs of checks', () => {
  test('six moves between building and checking are one with the count', () => {
    const six = [out(0), back(10), out(20), back(30), out(40), back(48)]
    expect(foldChecks(six)).toEqual([{ ...back(48), checked: { count: 3, minutes: 0.8 } }])
  })

  test('a landing between them splits the run', () => {
    const rows = foldChecks([out(0), back(5), move(10, 'building', 'landing'), back(15), out(20)])
    expect(rows.map((row) => [row.to, row.checked?.count])).toEqual([
      ['building', 1],
      ['landing', undefined],
      ['checking', 2],
    ])
  })

  test('a move with a reason stays alone', () => {
    const red = back(20, 'the check "unit" failed')
    const rows = foldChecks([out(0), back(5), out(10), red, out(30)])
    expect(rows.slice(1)).toEqual([red, out(30)])
    expect(rows[0]?.checked?.count).toBe(2)
  })
})
