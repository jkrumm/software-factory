import { NOW_WORDS, type MachinesModel, type NowModel } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { limitFixture, nowFixture, unknownLimitFixture } from '../../../tests/e2e/now-fixture.ts'
import { machinesFixture } from '../../../tests/e2e/machines-fixture.ts'
import { LANGUAGE } from '../src/lib/language.gen.ts'
import {
  bootWindow,
  type Clock,
  clockLine,
  clockTicks,
  clockOf,
  githubLoad,
  hatch,
  limitHeadline,
  machineLoads,
  nowReadings,
  pointAt,
  scaleTicks,
  yoursOf,
} from '../src/lib/now.ts'
import { hhmm, open, type Reading, tickWords } from '../src/lib/sealed.ts'

const NOW = Date.parse('2026-12-26T14:10:00Z')
const HOUR = 3_600_000
const read = (model: NowModel | undefined, now = NOW, isError = false) => nowReadings({ data: model, isError }, now)
const seen = <T>(reading: Reading<T>) => ({ state: reading.state, value: open(reading) })
const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error('nothing to look at')
  return value
}
const day = (patch = {}) => nowFixture({ now: NOW, ...patch })

describe('the words', () => {
  test("the Console's glossary says each word of the read with the read's own sentence", () => {
    for (const { word, sentence } of [NOW_WORDS.queued, NOW_WORDS.atWork, NOW_WORDS.shipped])
      expect(LANGUAGE[word as keyof typeof LANGUAGE], word).toStartWith(sentence)
  })
})

describe('the largest words', () => {
  test('without a limit they are what shipped since this hour yesterday and what is at work', () => {
    expect(open(read(day()).headline)).toEqual({
      title: `216 shipped since yesterday\u00a0${hhmm(NOW - 24 * HOUR)}, 32 at work`,
      proof: null,
    })
  })

  test('a quiet factory says zero, it does not hide', () => {
    expect(must(open(read(day({ quiet: true })).headline)).title).toStartWith('0 shipped since yesterday')
  })

  test('a limit is named with one line of proof, the looks left out', () => {
    const { title, proof } = limitHeadline(limitFixture(NOW), NOW)
    expect(title).toBe('Held back by the merge line')
    expect(proof).toBe(`Since ${hhmm(NOW - 3 * HOUR)}. 7 lands wait, the oldest for 41 min`)
  })

  test('a limit nobody knows, no limit and no single one are never "held back by"', () => {
    const titled = (kind: string) => limitHeadline({ ...unknownLimitFixture(NOW), kind }, NOW)
    expect(titled('unknown')).toEqual({ title: 'What holds it back is not known', proof: null })
    expect(titled('idle').title).toBe('Nothing holds it back')
    expect(titled('other').title).toBe('No single limit holds it back')
  })
})

describe('how old a figure is', () => {
  test('nothing read yet is loading, a refused read without an earlier one failed', () => {
    expect(read(undefined).atWork.state).toBe('loading')
    expect(read(undefined, NOW, true).atWork.state).toBe('failed')
  })

  test('two hours later every figure is old and keeps its value', () => {
    const late = read(day(), NOW + 2 * HOUR)
    for (const [name, reading] of Object.entries(late)) expect(reading.state, name).toBe('old')
    expect(seen(late.queued)).toEqual({ state: 'old', value: '212' })
  })

  test('a part that is old or failed takes only its own figures along', () => {
    const model = day()
    const one = read({
      ...model,
      parts: { ...model.parts, clock: { state: 'old', readAt: model.at } },
      counts: { ...model.counts, canStart: null, cannotYet: null },
    })
    expect(one.shipped.state).toBe('old')
    expect(one.clock.state).toBe('old')
    // the sentence is as old as the older of its two halves
    expect(one.headline.state).toBe('old')
    expect(one.atWork.state).toBe('live')
    expect(seen(one.split)).toEqual({ state: 'failed', value: null })
  })
})

test('at work stands against its average, each bucket by its length', () => {
  const model = day()
  const [bucket] = model.buckets
  if (!bucket) throw new Error('the fixture has no bucket')
  const whole = { ...bucket, from: '2026-12-26T12:00:00.000Z', to: '2026-12-26T14:00:00.000Z', atWork: 30 }
  const part = { ...bucket, from: '2026-12-26T14:00:00.000Z', to: '2026-12-26T14:15:00.000Z', atWork: 3 }
  expect(open(read({ ...model, buckets: [whole, part] }).usual)).toBe('27')
  expect(read({ ...model, buckets: [] }).usual.state).toBe('failed')
})

describe('the clock', () => {
  const clock = (window: '24h' | '7d' | '30d' = '24h'): Clock => must(clockOf(day({ window }), NOW))

  test('ends with the hour the present is in, and its last point at the reading', () => {
    const { end, points, readAt } = clock()
    expect(end.toISOString()).toBe('2026-12-26T15:00:00.000Z')
    expect(+must(points.at(-1)).at).toBeLessThan(+readAt)
  })

  test('two hours after the reading the axis runs to now and the points stay where they were', () => {
    const late = must(clockOf(day(), NOW + 2 * HOUR))
    expect(late.end.toISOString()).toBe('2026-12-26T17:00:00.000Z')
    expect(+must(late.points.at(-1)).at).toBeLessThan(NOW)
  })

  test('an hour in the address opens its bucket, in the window it belongs to', () => {
    expect(must(pointAt(clock(), '2026-12-26T09:00Z')).key).toBe('2026-12-26T09:00Z')
    expect(must(pointAt(clock('7d'), '2026-12-26T10:20Z')).key).toBe('2026-12-26T09:00Z')
    expect(pointAt(clock(), 'yesterday')).toBeNull()
    expect(clockLine(clock(), '2026-12-01T09:00Z')).toBe('The linked hour is not in the last 24 hours')
    expect(clockLine(clock(), '')).toContain(' so far: ')
  })

  test('a clock that was never read is a failed reading, not an empty chart', () => {
    const model = day()
    const never = {
      ...model,
      buckets: [],
      parts: { ...model.parts, clock: { state: 'failed', readAt: null } as const },
    }
    expect(read(never).clock.state).toBe('failed')
  })

  test('the axis names each time once, and midnight by its date', () => {
    for (const window of ['24h', '7d', '30d'] as const) {
      const { bucket, ...ends } = clock(window)
      const names = clockTicks({ bucket, ...ends }).map((at) => tickWords(at, bucket))
      expect(names.length).toBeGreaterThanOrEqual(4)
      expect(names.length).toBeLessThanOrEqual(5)
      expect(new Set(names).size).toBe(names.length)
    }
  })

  test('a scale has round steps from zero and holds the most', () => {
    expect(scaleTicks(212)).toEqual([0, 60, 120, 180, 240])
    expect(scaleTicks(15)).toEqual([0, 4, 8, 12, 16])
    expect(scaleTicks(38.4)).toEqual([0, 10, 20, 30, 40])
    expect(scaleTicks(0)).toEqual([0, 1])
    for (let most = 1; most < 3_000; most += 7) {
      const ticks = scaleTicks(most)
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(most)
      expect(ticks.length).toBeLessThanOrEqual(5)
    }
  })

  test('the hatching stays inside the stretch nobody read', () => {
    const plot = { start: new Date(0), end: new Date(100 * HOUR), width: 1000, height: 100, top: 10 }
    const strokes = hatch({ from: new Date(80 * HOUR), to: new Date(100 * HOUR) }, plot)
    expect(strokes.length).toBeGreaterThan(10)
    for (const { x1, x2, y1, y2 } of strokes) {
      expect(+x1).toBeGreaterThanOrEqual(80 * HOUR - 1)
      expect(+x2).toBeLessThanOrEqual(100 * HOUR + 1)
      expect(y1).toBeGreaterThanOrEqual(0)
      expect(y2).toBeLessThanOrEqual(10.001)
    }
    expect(hatch({ from: plot.end, to: plot.end }, plot)).toEqual([])
  })
})

describe('the meters', () => {
  test('load against its ceiling, and since when a machine is away', () => {
    const model: MachinesModel = machinesFixture()
    const loads = machineLoads(model, Date.now())
    expect(loads.map((load) => load.key)).toEqual(['mini', 'macbook', 'vps'])
    expect(loads[0]).toMatchObject({ share: 0.25, words: '25 %' })
    expect(loads[1]).toMatchObject({ share: null })
    expect(loads[1]?.words).toStartWith('away since ')
  })

  test('a load nobody read has no bar and says so', () => {
    const model = machinesFixture()
    const [mini] = machineLoads({ ...model, machines: model.machines.map((m) => ({ ...m, load: null })) }, Date.now())
    expect(mini).toMatchObject({ share: null, words: 'load not read' })
  })

  test("GitHub's reads count in the hour that runs, never a past one", () => {
    const hour = (resetAt: number, used: number) => ({
      resetAt: new Date(resetAt).toISOString(),
      used,
      limit: 5000,
      calls: [],
    })
    expect(githubLoad({ github: [hour(NOW - 1, 4000), hour(NOW + HOUR, 1250)] }, NOW)).toMatchObject({
      share: 0.25,
      words: '25 %',
    })
    expect(githubLoad({ github: [hour(NOW - 1, 4000)] }, NOW)).toMatchObject({
      share: null,
      words: 'not read this hour',
    })
  })
})

test('the boot read takes the window of the address, and the day for one it does not know', () => {
  expect(bootWindow('?window=7d&at=x')).toBe('7d')
  expect(bootWindow('?window=year')).toBe('24h')
})

describe('yours', () => {
  const matter = (id: string, minutes: number | null) =>
    ({ id, act: `Do ${id}`, minutes }) as Parameters<typeof yoursOf>[0]['matters'][number]
  const list = (matters: ReturnType<typeof matter>[], sentence = 'Some are yours') =>
    yoursOf({ matters, head: { count: matters.length, minutes: 0, unknown: 0, next: null, sentence } })

  test('five matters in the order of the read, with their minutes, and how many more there are', () => {
    const { lines, more } = list(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => matter(id, id === 'b' ? null : 2)))
    expect(lines.map((line) => line.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(lines.slice(0, 2).map((line) => line.time)).toEqual(['2 min', 'no time'])
    expect(more).toBe('2 more on Yours')
  })

  test('nothing is his: the sentence of the read, no line and no rest', () => {
    expect(list([], 'Nothing is yours')).toEqual({ sentence: 'Nothing is yours.', lines: [], more: null })
  })
})
