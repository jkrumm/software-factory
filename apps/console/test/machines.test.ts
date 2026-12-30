import { describe, expect, test } from 'bun:test'
import type { MachineEntry, MachineUse, MachineUseModel } from '@software-factory/contract'
import { machineWords, shareSentence, workRows } from '../src/lib/machines.ts'

const AT = '2026-12-04T12:00:00.000Z'

const used = (name: string, cpuHours: number, cpuSharePct: number | null, redRuns = 0) =>
  ({ name, cpuHours, cpuSharePct, redRuns }) as MachineUse

const use = (...machines: MachineUse[]) => ({ hours: 168, machines }) as MachineUseModel

const machine = (patch: Partial<MachineEntry>): MachineEntry => ({
  name: 'vps',
  leads: null,
  leadSeats: null,
  role: 'step-host',
  state: 'available',
  reason: null,
  usage: { cpuBusyPct: null, memoryUsedPct: null, memoryPressure: null },
  load: null,
  loadCeiling: null,
  swapUsedPct: null,
  steps: { running: ['a'], waiting: [], slots: 4 },
  lastContactAt: AT,
  presence: null,
  ...patch,
})

const rows = (...machines: MachineEntry[]) =>
  workRows({ at: AT, machines }, use(used('vps', 12.34, 72.4, 2), used('mac', 0.5, 27.6)), () => '3 h ago')

describe('who does the work', () => {
  test('the shares read as one sentence', () => {
    const word = machineWords([machine({ name: 'book', role: 'runner-mode', presence: 'idle' })])
    const model = use(used('mini', 9, 72), used('vps', 2, 20), used('book', 1, 8), used('spare', 0, 0))
    expect(shareSentence(model, word)).toBe(
      'Over 7 days the mini did 72\u00a0% of the test work, the VPS 20\u00a0%, the MacBook 8\u00a0% and spare 0\u00a0%.',
    )
    expect(shareSentence(use(used('mini', 0, null)), word)).toBe('Over 7 days no test work was measured.')
  })
  test('a row says the steps now, the hours and the red runs', () => {
    expect(rows(machine({}))[0]).toMatchObject({
      detail: '1/4 steps · 2\u00a0red\u00a0runs',
      status: { label: 'Available' },
      value: '12.3 h CPU',
    })
  })
  test('a row says its leads against the ceiling, without one, or nothing for a machine that takes none', () => {
    const detail = (leadSeats: MachineEntry['leadSeats']) => rows(machine({ leadSeats }))[0]?.detail
    expect(detail({ running: 2, atMost: 2 })).toBe('2 of 2 leads · 1/4 steps · 2\u00a0red\u00a0runs')
    expect(detail({ running: 1, atMost: null })).toBe('1 lead · 1/4 steps · 2\u00a0red\u00a0runs')
    expect(detail(null)).toBe('1/4 steps · 2\u00a0red\u00a0runs')
  })
  test('the MacBook says in use, idle, away or off, with its last contact once it takes none', () => {
    const mac = (presence: MachineEntry['presence'], state: MachineEntry['state'] = 'available') =>
      rows(machine({ name: 'mac', role: 'runner-mode', presence, state }))[0]
    expect(mac('in_use')?.status.label).toBe('In use')
    expect(mac('idle')?.status.label).toBe('Idle')
    expect(mac('away', 'off')).toMatchObject({ status: { label: 'Away' }, detail: 'seen 3 h ago' })
    expect(mac('off', 'off')?.status.label).toBe('Off')
  })
  test('a row calls the machine by the owner’s word, an unknown one by its own name', () => {
    expect(rows(machine({}))[0]?.label).toBe('VPS')
    expect(rows(machine({ name: 'book', role: 'runner-mode', presence: 'idle' }))[0]?.label).toBe('MacBook')
    expect(rows(machine({ name: 'spare' }))[0]?.label).toBe('spare')
  })
  test('a machine the use read does not know reads as a dash', () => {
    expect(rows(machine({ name: 'new' }))[0]).toMatchObject({ value: '–' })
  })
})
