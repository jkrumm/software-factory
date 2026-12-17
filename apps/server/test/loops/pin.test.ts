import { describe, expect, test } from 'bun:test'
import Ajv2020 from 'ajv/dist/2020'
import schema from '../fixtures/iris/show-spec.schema.json'
import { type BoardInput, overviewBoard } from '../../src/app/loops/pin-board.ts'
import { PIN_KEY, PIN_LOOP, pinLoop } from '../../src/app/loops/pin.ts'
import type { PinBody, PinPort } from '../../src/domains/checkpoints/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const NOW = new Date('2026-12-17T10:00:00.000Z')

const runningIssue = (n: number) => ({
  state: 'working',
  title: `Issue ${n}`,
  repoName: 'software-factory',
  insights: { startedAt: '2026-12-17T09:00:00.123Z' },
})

const quiet: BoardInput = {
  counts: { work: { notStarted: 0, inWork: 0, running: 0 }, yours: 0 },
  issues: [],
  health: [],
  uptime: null,
}

const busy: BoardInput = {
  counts: { work: { notStarted: 2, inWork: 12, running: 12 }, yours: 0 },
  issues: Array.from({ length: 10 }, (_, i) => runningIssue(i + 1)),
  health: [],
  uptime: { down: 0 },
}

const red: BoardInput = {
  ...busy,
  counts: { work: { ...busy.counts.work, running: 3 }, yours: 1 },
  health: [{ short: 'Lead ENOTFOUND' }],
  uptime: { down: 2 },
}

const validate = new Ajv2020({ allErrors: true }).compile(schema)

function blocksOf(content: unknown): { type: string; items?: { label: string; value: unknown }[] }[] {
  return (content as { blocks: { type: string; items?: { label: string; value: unknown }[] }[] }).blocks
}

describe('the board', () => {
  test('normal: four stats, at most eight running Issues, no callout', () => {
    const board = overviewBoard(busy, 3)
    expect(board.summary).toBe('12 laufen, nichts wartet auf dich')
    expect(board.tone).toBe('neutral')
    const [stats, list, ...rest] = blocksOf(board.content)
    expect(stats?.items?.map((item) => [item.label, item.value])).toEqual([
      ['in Arbeit', 12],
      ['wartet', 2],
      ['heute fertig', 3],
      ['braucht dich', 0],
    ])
    expect((list as unknown as { items: unknown[] }).items).toHaveLength(8)
    expect(rest).toEqual([])
  })

  test('empty: nothing runs, the list says so', () => {
    const board = overviewBoard(quiet, 0)
    expect(board.summary).toBe('0 laufen, nichts wartet auf dich')
    const list = blocksOf(board.content)[1] as unknown as { items: { text: string; tone?: string }[] }
    expect(list.items).toEqual([{ text: 'Nichts läuft gerade', tone: 'neutral' }])
    expect(blocksOf(board.content)).toHaveLength(2)
  })

  test('red: a danger callout names the health line and the monitors down; the owner waits on one', () => {
    const board = overviewBoard(red, 0)
    expect(board.tone).toBe('danger')
    expect(board.summary).toBe('3 laufen, 1 wartet auf dich')
    const callout = blocksOf(board.content)[2] as unknown as { type: string; tone: string; body: string }
    expect(callout).toMatchObject({ type: 'callout', tone: 'danger', body: 'Lead ENOTFOUND · 2 Monitor down' })
  })

  test('each board is a valid show spec under the Iris schema', () => {
    for (const input of [quiet, busy, red]) {
      const board = overviewBoard(input, 1)
      expect(validate(board.content), JSON.stringify(validate.errors)).toBe(true)
    }
  })
})

function fakePins() {
  const puts: { key: string; pin: PinBody }[] = []
  const state = { down: false }
  const port: PinPort = {
    put: async (key, pin) => {
      if (state.down) return err(portError('gone', 'iris is down'))
      puts.push({ key, pin })
      return ok(undefined)
    },
  }
  return { port, puts, state }
}

function loopOver(read: () => BoardInput, pins: PinPort | null) {
  const reads = { count: 0 }
  const spec = pinLoop(
    { intervalMs: 300_000, said: () => {} },
    {
      clock: fixedClock(NOW),
      overview: async () => {
        reads.count++
        return read()
      },
      doneSince: async () => 0,
      pins,
    },
  )
  return { spec, reads }
}

describe('the pin loop', () => {
  test('runs every five minutes, and PUTs the factory pin when the board changed only', async () => {
    expect(PIN_LOOP.name).toBe('pin')
    let current = busy
    const fake = fakePins()
    const { spec } = loopOver(() => current, fake.port)
    const first = await spec.run()
    expect(first.ok).toBe(true)
    expect(fake.puts).toHaveLength(1)
    expect(fake.puts[0]?.key).toBe(PIN_KEY)
    expect(fake.puts[0]?.pin).toMatchObject({ title: 'Factory', from: 'factory', staleAfter: 900 })
    expect(validate(fake.puts[0]?.pin.content)).toBe(true)

    await spec.run()
    expect(fake.puts).toHaveLength(1)

    current = red
    await spec.run()
    expect(fake.puts).toHaveLength(2)
    expect(fake.puts[1]?.pin.tone).toBe('danger')
  })

  test('a failed PUT is said and tried again on the next pass', async () => {
    const fake = fakePins()
    fake.state.down = true
    const { spec } = loopOver(() => busy, fake.port)
    const failed = await spec.run()
    expect(failed.ok && failed.value).toContain('not put')
    expect(fake.puts).toHaveLength(0)
    fake.state.down = false
    await spec.run()
    expect(fake.puts).toHaveLength(1)
  })

  test('Iris off: no read, no PUT', async () => {
    const { spec, reads } = loopOver(() => busy, null)
    const pass = await spec.run()
    expect(pass.ok && pass.value).toBe('iris is off')
    expect(reads.count).toBe(0)
  })
})
