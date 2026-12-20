import { describe, expect, test } from 'bun:test'
import Ajv2020 from 'ajv/dist/2020'
import schema from '../fixtures/iris/show-spec.schema.json'
import { type BoardInput, factoryBoard, lastsWords, type ProgrammeInput } from '../../src/app/loops/pin-board.ts'
import { PIN_KEY, PIN_LOOP, pinLoop } from '../../src/app/loops/pin.ts'
import type { PinBody, PinPort } from '../../src/domains/checkpoints/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const NOW = new Date('2026-12-17T10:00:00.000Z')

const REDACTED = 'Item of a work repository.'

const quiet: BoardInput = {
  now: NOW,
  overview: { counts: { work: { running: 0 }, yours: 0 }, health: [], uptime: null },
  needs: { items: [] },
  runway: { shipped24h: 0, all: { days: null } },
  roadmap: { entries: [], folded: { items: [] } },
  finished: [],
}

const days = (...rows: [string, number][]): ProgrammeInput['closed'] => rows.map(([day, n]) => ({ day, rows: n }))

const programme = (
  plan: string,
  state: ProgrammeInput['state'],
  extra: Partial<ProgrammeInput> = {},
): ProgrammeInput => {
  const rows = extra.rows ?? { done: 1, inWork: 0, waiting: 1, held: 0, total: 2 }
  return {
    plan,
    name: plan.split('/')[1] ?? plan,
    state,
    phase: 'building',
    built: rows.done,
    buildTotal: rows.total,
    rows,
    closed: [],
    marks: [],
    ...extra,
  }
}

const busy: BoardInput = {
  ...quiet,
  overview: { counts: { work: { running: 12 }, yours: 0 }, health: [], uptime: { down: 0, downNames: [] } },
  runway: { shipped24h: 309, all: { days: { low: 0.04, high: 0.05 } } },
  roadmap: {
    entries: [programme('app/one', 'building', { rows: { done: 31, inWork: 1, waiting: 7, held: 0, total: 39 } })],
    folded: { items: [] },
  },
}

const red: BoardInput = {
  ...busy,
  overview: {
    counts: { work: { running: 3 }, yours: 1 },
    health: [{ short: 'Lead ENOTFOUND', repo: 'software-factory', visible: false }],
    uptime: { down: 2, downNames: ['api', 'web'] },
  },
  needs: { items: [{ kind: 'gate', title: 'Release the pin?', repo: 'software-factory', redacted: false }] },
}

const validate = new Ajv2020({ allErrors: true }).compile(schema)

type Block = {
  type: string
  title?: string
  body?: string
  tone?: string
  items?: { label?: string; value?: unknown; meter?: number; hint?: string; tone?: string; text?: string }[]
}
const blocksOf = (content: unknown): Block[] => (content as { blocks: Block[] }).blocks
const programmesOf = (board: ReturnType<typeof factoryBoard>) =>
  blocksOf(board.content).find((block) => block.title === 'Programme')?.items ?? []

describe('the runway in words', () => {
  test('hours under a day, days from one', () => {
    expect(lastsWords({ low: 0.09, high: 0.1 })).toBe('2 Std.')
    expect(lastsWords({ low: 0.01, high: 0.02 })).toBe('unter 1 Std.')
    expect(lastsWords({ low: 0.9, high: 1 })).toBe('1 Tag')
    expect(lastsWords({ low: 1.9, high: 2.4 })).toBe('2 Tage')
    expect(lastsWords({ low: 0, high: 0 })).toBe('0 Std.')
    expect(lastsWords(null)).toBe('0 Std.')
  })
})

describe('the board', () => {
  test('three figures in the order done, running, lasts; the runway in hours', () => {
    const board = factoryBoard(busy)
    expect(board.summary).toBe('12 laufen, nichts wartet auf dich')
    expect(board.tone).toBe('neutral')
    const [stats, ...rest] = blocksOf(board.content)
    expect(stats?.items?.map((item) => [item.label, item.value])).toEqual([
      ['fertig in 24 h', 309],
      ['laufen gerade', 12],
      ['Arbeit reicht noch', '1 Std.'],
    ])
    expect(rest.map((block) => block.title)).toEqual(['Programme'])
  })

  test('the runway in days', () => {
    const board = factoryBoard({ ...busy, runway: { shipped24h: 5, all: { days: { low: 1.8, high: 2.2 } } } })
    expect(blocksOf(board.content)[0]?.items?.[2]?.value).toBe('2 Tage')
  })

  test('no running list: the Issues are not on the board', () => {
    expect(JSON.stringify(factoryBoard(busy).content)).not.toContain('"list"')
  })

  test('an empty factory: three zeros, no programmes, no callout', () => {
    const board = factoryBoard(quiet)
    expect(board.summary).toBe('0 laufen, nichts wartet auf dich')
    expect(board.tone).toBe('neutral')
    const blocks = blocksOf(board.content)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.items?.map((item) => item.value)).toEqual([0, 0, '0 Std.'])
  })

  test('a work repo leaves no trace: its redacted health line, need and counts show only as figures', () => {
    const board = factoryBoard({
      ...quiet,
      overview: {
        counts: { work: { running: 2 }, yours: 1 },
        health: [{ short: REDACTED, repo: null, visible: true }],
        uptime: null,
      },
      needs: { items: [{ kind: 'gate', title: REDACTED, repo: 'visible', redacted: true }] },
    })
    const json = JSON.stringify(board)
    expect(json).not.toContain('work repository')
    expect(json).not.toContain('Issue #')
    expect(board.tone).toBe('warning')
    expect(board.summary).toBe('2 laufen, 1 wartet auf dich')
    expect(blocksOf(board.content).map((block) => block.type)).toEqual(['stat'])
  })

  test('an own problem shows what is broken and where, and turns the card red', () => {
    const board = factoryBoard(red)
    expect(board.tone).toBe('danger')
    const callout = blocksOf(board.content).at(-1)
    expect(callout).toMatchObject({
      type: 'callout',
      tone: 'danger',
      body: 'software-factory: Lead ENOTFOUND · Monitor down: api, web',
    })
  })

  test('the card is red only for a problem, not for something that waits on him', () => {
    const board = factoryBoard({ ...red, overview: { ...red.overview, health: [], uptime: null } })
    expect(board.tone).toBe('warning')
    expect(blocksOf(board.content).some((block) => block.tone === 'danger')).toBe(false)
  })

  test('what waits on him comes first, above the figures, with how many more', () => {
    const board = factoryBoard({
      ...red,
      overview: { ...red.overview, counts: { work: { running: 3 }, yours: 3 } },
    })
    expect(board.summary).toBe('3 laufen, 3 wartet auf dich')
    const [first, second] = blocksOf(board.content)
    expect(first).toMatchObject({
      type: 'callout',
      tone: 'warning',
      title: 'Wartet auf dich',
      body: 'Release the pin? · +2 weitere',
    })
    expect(second?.type).toBe('stat')
  })

  test('programmes: his first, then those being built, then the rest by last progress; five, then the fold', () => {
    const board = factoryBoard({
      ...busy,
      needs: { items: [{ kind: 'gate', title: 'Cut over?', repo: 'poker', redacted: false }] },
      overview: { ...busy.overview, counts: { work: { running: 4 }, yours: 1 } },
      roadmap: {
        entries: [
          programme('shutter/ui', 'runs_dry', { rows: { done: 0, inWork: 0, waiting: 20, held: 0, total: 20 } }),
          programme('server/lean', 'waiting_for_date', {
            closed: days(['2026-12-10', 2]),
            marks: [
              { kind: 'date', at: '2026-12-28T12:00:00.000Z' },
              { kind: 'date', at: '2027-01-12T12:00:00.000Z' },
            ],
            rows: { done: 43, inWork: 0, waiting: 3, held: 0, total: 46 },
          }),
          programme('iris/agents', 'building', {
            closed: days(['2026-12-16', 4]),
            rows: { done: 31, inWork: 1, waiting: 7, held: 0, total: 39 },
          }),
          programme('poker/v9', 'waits_on_you', { rows: { done: 166, inWork: 0, waiting: 8, held: 0, total: 174 } }),
          programme('argo/walk', 'next', { closed: days(['2026-12-15', 1]) }),
          programme('old/retired', 'paused'),
          programme('x/ghost', 'waits_on_you'),
          programme('x/finished', 'done'),
          programme('y/more', 'runs_dry'),
        ],
        folded: { items: [] },
      },
    })
    const items = programmesOf(board)
    expect(items.map((item) => [item.label, item.value, item.hint])).toEqual([
      ['v9', '166/174', 'wartet auf dich'],
      ['agents', '31/39', '1 läuft, 7 folgen'],
      ['walk', '1/2', 'startet als Nächstes'],
      ['lean', '43/46', 'nächster Schritt 28. Dez.'],
      ['ui', '0/20', 'wartet auf Vorarbeit'],
    ])
    expect(items[0]).toMatchObject({ tone: 'warning', meter: 166 / 174 })
    const fold = blocksOf(board.content).at(-1)
    expect(fold).toMatchObject({ type: 'list', items: [{ text: '2 weitere Programme' }] })
  })

  test('a programme is its plan name and its build rows; a drained one is left out', () => {
    const board = factoryBoard({
      ...busy,
      roadmap: {
        entries: [
          programme('app/one', 'building', {
            name: 'Agents',
            phase: 'proving',
            built: 31,
            buildTotal: 39,
            rows: { done: 31, inWork: 0, waiting: 9, held: 0, total: 40 },
          }),
          programme('app/drained', 'building', { phase: 'paused' }),
        ],
        folded: { items: [] },
      },
    })
    expect(programmesOf(board).map((item) => [item.label, item.value, item.meter])).toEqual([
      ['Agents', '31/39', 31 / 39],
    ])
  })

  test('a programme waits on him only where his own list has an item of that project', () => {
    const board = factoryBoard({
      ...busy,
      roadmap: { entries: [programme('poker/v9', 'waits_on_you')], folded: { items: [] } },
    })
    expect(programmesOf(board).map((item) => item.hint)).toEqual(['wartet auf Vorarbeit'])
  })

  test('intake beside his list is not his: a quarantined signal of the project does not make its programme wait on him', () => {
    const board = factoryBoard({
      ...busy,
      needs: { items: [{ kind: 'long_wait', title: 'A quarantined signal', repo: 'poker', redacted: false }] },
      roadmap: { entries: [programme('poker/v9', 'waits_on_you')], folded: { items: [] } },
    })
    expect(programmesOf(board).map((item) => item.hint)).toEqual(['wartet auf Vorarbeit'])
  })

  test('a programme built as far as it goes says what it waits for, and sorts below the ones being built', () => {
    const board = factoryBoard({
      ...busy,
      roadmap: {
        entries: [
          // only its checks are left: every row in work is in the Watch
          programme('app/check', 'building', {
            pending: 'watch',
            rows: { done: 38, inWork: 1, waiting: 0, held: 0, total: 39 },
            closed: days(['2026-12-17', 9]),
          }),
          programme('app/other', 'runs_dry', { pending: 'programme' }),
          programme('app/run', 'building', { rows: { done: 3, inWork: 2, waiting: 1, held: 0, total: 6 } }),
        ],
        // only a dated read is open: folded by the roadmap
        folded: {
          items: [{ plan: 'app/read', title: 'read', rows: { done: 12, total: 13 }, next: '2027-01-01T09:00:00.000Z' }],
        },
      },
    })
    expect(programmesOf(board).map((item) => [item.label, item.hint, item.tone])).toEqual([
      ['run', '2 laufen, 1 folgt', 'info'],
      ['check', 'wartet auf Prüfung', 'neutral'],
      ['other', 'wartet auf ein anderes Programm', 'neutral'],
      ['read', 'fertig gebaut, Auswertung am 1. Jan.', 'neutral'],
    ])
    expect(programmesOf(board)[3]).toMatchObject({ value: '12/13', meter: 12 / 13 })
  })

  test('a programme with only a dated read open names the date; one with the date in the past says it waits', () => {
    const only = (marks: ProgrammeInput['marks']) =>
      programmesOf(
        factoryBoard({
          ...busy,
          roadmap: {
            entries: [programme('app/read', 'waiting_for_date', { pending: 'date', marks })],
            folded: { items: [] },
          },
        }),
      )[0]?.hint
    expect(only([{ kind: 'date', at: '2027-01-01T09:00:00.000Z' }])).toBe('fertig gebaut, Auswertung am 1. Jan.')
    expect(only([{ kind: 'date', at: '2026-12-01T09:00:00.000Z' }])).toBe('fertig gebaut, wartet auf einen Termin')
    expect(only([])).toBe('fertig gebaut, wartet auf einen Termin')
  })

  test('a programme with only watches open says it waits for the check, and the date too where there is one', () => {
    const only = (marks: ProgrammeInput['marks']) =>
      programmesOf(
        factoryBoard({
          ...busy,
          roadmap: {
            entries: [programme('app/check', 'building', { pending: 'watch', marks })],
            folded: { items: [] },
          },
        }),
      )[0]?.hint
    expect(only([])).toBe('wartet auf Prüfung')
    expect(only([{ kind: 'date', at: '2026-12-28T12:00:00.000Z' }])).toBe('wartet auf Prüfung, Auswertung am 28. Dez.')
  })

  test('the last three finished in the last 24 h, newest first, by title', () => {
    const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000)
    const board = factoryBoard({
      ...busy,
      finished: [
        { title: 'Oldest of four', at: at(5), redacted: false },
        { title: 'Newest', at: at(1), redacted: false },
        { title: 'Day-old news', at: at(25), redacted: false },
        { title: 'Third', at: at(4), redacted: false },
        { title: 'Second', at: at(2), redacted: false },
      ],
    })
    const [, finished] = blocksOf(board.content)
    expect(finished).toMatchObject({ type: 'list', title: 'Zuletzt fertig' })
    expect(finished?.items?.map((item) => item.text)).toEqual(['Newest', 'Second', 'Third'])
  })

  test('nothing finished in the last 24 h: no Zuletzt fertig block', () => {
    const at = new Date(NOW.getTime() - 30 * 3_600_000)
    const board = factoryBoard({ ...busy, finished: [{ title: 'Yesterday', at, redacted: false }] })
    expect(blocksOf(board.content).some((block) => block.title === 'Zuletzt fertig')).toBe(false)
    expect(blocksOf(factoryBoard(busy).content).some((block) => block.title === 'Zuletzt fertig')).toBe(false)
  })

  test('a work repo finish is counted in the figures, and leaves no title or line on the card', () => {
    const at = new Date(NOW.getTime() - 3_600_000)
    const board = factoryBoard({
      ...busy,
      finished: [
        { title: 'Work in a private repository', at, redacted: true },
        { title: 'Own change', at: new Date(at.getTime() - 60_000), redacted: false },
      ],
    })
    const json = JSON.stringify(board)
    expect(json).not.toContain('private repository')
    const finished = blocksOf(board.content).find((block) => block.title === 'Zuletzt fertig')
    expect(finished?.items?.map((item) => item.text)).toEqual(['Own change'])
    const onlyWork = factoryBoard({
      ...busy,
      finished: [{ title: 'Work in a private repository', at, redacted: true }],
    })
    expect(blocksOf(onlyWork.content).some((block) => block.title === 'Zuletzt fertig')).toBe(false)
    expect(blocksOf(onlyWork.content)[0]?.items?.[0]?.value).toBe(309)
  })

  test('each board is a valid show spec under the Iris schema', () => {
    const finished = [{ title: 'Own change', at: new Date(NOW.getTime() - 3_600_000), redacted: false }]
    for (const input of [quiet, busy, red, { ...busy, finished }]) {
      const board = factoryBoard(input)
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
        return read().overview as never
      },
      needs: async () => read().needs as never,
      runway: async () => read().runway as never,
      roadmap: async () => read().roadmap as never,
      finished: async () => read().finished as never,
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

  test('an unchanged board is PUT again before the card reads stale, never emptied or deleted in between', async () => {
    const fake = fakePins()
    const clock = { now: NOW }
    const reads = { current: busy }
    const spec = pinLoop(
      { intervalMs: 300_000, said: () => {} },
      {
        clock: { now: () => clock.now },
        overview: async () => reads.current.overview as never,
        needs: async () => reads.current.needs as never,
        runway: async () => reads.current.runway as never,
        roadmap: async () => reads.current.roadmap as never,
        finished: async () => [],
        pins: fake.port,
      },
    )
    const minute = 60_000
    await spec.run()
    for (const later of [5, 9]) {
      clock.now = new Date(NOW.getTime() + later * minute)
      await spec.run()
    }
    expect(fake.puts).toHaveLength(1)
    // 10 minutes on: 5 minutes of a 15-minute card left, the next pass would be too late
    clock.now = new Date(NOW.getTime() + 10 * minute)
    await spec.run()
    expect(fake.puts).toHaveLength(2)
    expect(fake.puts[1]?.pin).toEqual(fake.puts[0]?.pin)
    // every request is a PUT of the whole card
    expect(fake.puts.every((put) => put.key === PIN_KEY && put.pin.content !== null)).toBe(true)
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
