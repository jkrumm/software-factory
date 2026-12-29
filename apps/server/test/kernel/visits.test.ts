import { expect, test } from 'bun:test'
import { visitsOf } from '../../src/kernel/visits.ts'
import { visitBreaks } from '../../src/read/issue-spans.ts'

const at = (minutes: number): Date => new Date(minutes * 60_000)
const NOW = at(100)
const turn = (from: number, to: number) => ({ kind: 'agent' as const, from: at(from), to: at(to) })
const lengths = (spans: Parameters<typeof visitsOf>[0]) => visitsOf(spans, NOW).map((v) => (v.to - v.from) / 60_000)

test('an unrecorded gap stays in the visit; a recorded wait or another station ends it', () => {
  expect(lengths([turn(0, 10), turn(20, 30)])).toEqual([30])
  expect(lengths([turn(0, 10), { kind: 'owner', from: at(10), to: at(20) }, turn(20, 30)])).toEqual([10, 10])
  expect(lengths([turn(0, 10), { kind: 'wait_start', from: at(10), to: at(20) }, turn(20, 30)])).toEqual([10, 10])
  expect(lengths([turn(0, 30), { kind: 'check', from: at(10), to: at(20) }])).toEqual([10, 10, 10])
})

test('a wait of any reason ends a visit, a timer as much as the owner', () => {
  const events = [
    { at: at(0), state: 'working', reason: null },
    { at: at(10), state: 'waiting', reason: 'timer' },
    { at: at(20), state: 'working', reason: null },
  ]
  expect(lengths([turn(0, 10), ...visitBreaks({ events, queued: [] }), turn(20, 30)])).toEqual([10, 10])
})
