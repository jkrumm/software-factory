import { expect, test } from 'bun:test'
import { panelAt, waitingFor } from '../src/lib/limit-room.ts'

const NOW = Date.parse('2026-12-30T14:30:00Z')

test("a click on the running hour opens this minute's panel, one on an ended hour its own", () => {
  expect(panelAt('2026-12-30T14:00Z', NOW)).toBe('now')
  expect(panelAt('2026-12-30T13:00Z', NOW)).toBe('2026-12-30T13:00Z')
})

test('the changes waiting are read from the proof, of the merge line too', () => {
  const proof = (unit: string) => ({ proof: [{ words: 'x', value: 4, unit }] })
  expect([waitingFor(proof('Issues')), waitingFor(proof('lands')), waitingFor(proof('min'))]).toEqual([4, 4, null])
})
