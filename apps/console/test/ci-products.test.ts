import { expect, test } from 'bun:test'
import { MACBOOK } from '@software-factory/contract'
import { dayPoints, stepWords } from '../src/lib/ci-products.ts'

test('a job with one day of figures draws no bar', () => {
  expect(dayPoints([null, null, null, null, null, null, 3])).toEqual([])
  expect(dayPoints([null, null, null, null, null, 2, 3])).toHaveLength(7)
})

test("a step's machines are named by their places, the slowest first", () => {
  const step = {
    step: 'software-factory unit',
    machines: [
      { host: 'mini', medianMinutes: 1.2, runs: 3 },
      { host: 'some-laptop', medianMinutes: 3.4, runs: 2 },
    ],
  }
  // a place's key is the step host's name in the settings; the one in runner mode is called MacBook
  const places = [
    { key: 'mini', name: 'mini' },
    { key: 'some-laptop', name: MACBOOK },
  ]
  expect(stepWords(step, places)).toBe('The MacBook 3.4 min · The mini 1.2 min')
  expect(stepWords(step, [])).toBe('Some-laptop 3.4 min · The mini 1.2 min')
})
