import { expect, test } from 'bun:test'
import { ciWords, panelAt, waitingFor } from '../src/lib/limit-room.ts'

const NOW = Date.parse('2026-12-30T14:30:00Z')

test("a click on the running hour opens this minute's panel, one on an ended hour its own", () => {
  expect(panelAt('2026-12-30T14:00Z', NOW)).toBe('now')
  expect(panelAt('2026-12-30T13:00Z', NOW)).toBe('2026-12-30T13:00Z')
})

test('a CI peak above the set cap says the limit looks too low, with the peak that proves it', () => {
  expect(ciWords({ peak: 54, cap: 40, minutesAtCap: 12 })).toEqual({
    sentence: 'Our limit of 40 looks too low',
    detail: '54 jobs ran at once in the hour, above the set 40; 12 min at the limit.',
  })
})

test('a CI peak within the cap reads as a count of the cap', () => {
  expect(ciWords({ peak: 30, cap: 40, minutesAtCap: 0 })).toEqual({
    sentence: '30 of 40 jobs at once',
    detail: '30 of 40 jobs at once at the most; 0 min at the limit.',
  })
})

test('the changes waiting are read from the proof, of the merge line too', () => {
  const proof = (unit: string) => ({ proof: [{ words: 'x', value: 4, unit }] })
  expect([waitingFor(proof('Issues')), waitingFor(proof('lands')), waitingFor(proof('min'))]).toEqual([4, 4, null])
})
