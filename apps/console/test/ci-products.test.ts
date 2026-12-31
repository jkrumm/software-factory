import { expect, test } from 'bun:test'
import { MACBOOK } from '@software-factory/contract'
import { stepWords } from '../src/lib/ci-products.ts'

test("a step's machines are named as on screen, the slowest first", () => {
  const step = {
    step: 'software-factory unit',
    machines: [
      { host: 'mini', medianMinutes: 1.2, runs: 3 },
      { host: 'some-laptop', medianMinutes: 3.4, runs: 2 },
    ],
  }
  const word = (host: string) => (host === 'some-laptop' ? MACBOOK : host)
  expect(stepWords(step, word)).toBe('The MacBook 3.4 min · The mini 1.2 min')
})
