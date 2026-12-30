import { expect, test } from 'bun:test'
import { whyWords } from '../../src/read/now-why.ts'

const facts = { atWork: 13, usual: 20, queued: 40, cannotYet: 37, places: new Map([['Argo', 1]]) }

test('why so little runs, with its counts', () => {
  expect(whyWords(facts)).toBe(
    '13 at work, usually 20: 3 can start, 37 of 40 cannot start yet, 1 waits for a place in Argo',
  )
  // all of the queue held: nothing is said of what can start
  expect(whyWords({ ...facts, cannotYet: 40, places: new Map() })).toBe(
    '13 at work, usually 20: 40 of 40 cannot start yet',
  )
  expect(
    whyWords({
      ...facts,
      places: new Map([
        ['Argo', 1],
        ['Iris', 2],
      ]),
    }),
  ).toBe('13 at work, usually 20: 3 can start, 37 of 40 cannot start yet, 3 wait for a place')
  expect(whyWords({ ...facts, usual: null, cannotYet: 0, places: new Map() })).toBe('13 at work: 40 can start')
  expect(whyWords({ ...facts, queued: 0, cannotYet: 0 })).toBe('13 at work, usually 20: nothing is queued')
})
