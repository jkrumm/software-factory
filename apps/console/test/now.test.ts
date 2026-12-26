import { NOW_WORDS, PlanRoadmapModel, type MachinesModel, type NowModel } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { limitFixture, nowFixture } from '../../../tests/e2e/now-fixture.ts'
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
  machineLoads,
  nowReadings,
  pointAt,
  scaleTicks,
  yoursOf,
} from '../src/lib/now.ts'
import { plansByProduct, productsTableOf, type ProductRow } from '../src/lib/now-products.ts'
import { roadmapOf } from '../../../tests/e2e/roadmap-fixture.ts'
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
    for (const { word, sentence } of [NOW_WORDS.queued, NOW_WORDS.atWork, NOW_WORDS.shipped, NOW_WORDS.lasts])
      expect(LANGUAGE[word as keyof typeof LANGUAGE], word).toStartWith(sentence)
  })
})

describe('the largest words', () => {
  test('they are the head of the read, as old as the read', () => {
    const model = day()
    expect(seen(read(model).headline)).toEqual({ state: 'live', value: model.head })
    expect(read(model, NOW + 2 * HOUR).headline.state).toBe('old')
  })

  test("a limit's head is as old as its look, by the server's own rule", () => {
    const limit = limitFixture(NOW - HOUR)
    expect(read(day({ limit })).headline.state).toBe('old')
  })
})

describe('the dates ahead', () => {
  test('the chart runs on a third of its window, and two dates within half an hour share one rule', () => {
    const clock = must(clockOf(day(), NOW))
    expect(clock.end.getTime() - clock.present.getTime()).toBe(8 * HOUR)
    expect(clock.rules.map(({ words, needsHim }) => [words, needsHim])).toEqual([
      [`${hhmm(NOW + 29 * 60_000)} your free reset ends, 1 more`, true],
      [`${hhmm(NOW + 5 * HOUR)} Finances stays archived`, false],
    ])
    expect(clock.next).toHaveLength(2)
  })

  test('a date that has passed goes', () => {
    const clock = must(clockOf(day(), NOW + HOUR))
    expect(clock.rules.map((rule) => rule.words)).toEqual([`${hhmm(NOW + 5 * HOUR)} Finances stays archived`])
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
    expect(one.headline.state).toBe('live')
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

  test('reaches the hour the present is in, and its last point the reading', () => {
    const { present: end, points, readAt } = clock()
    expect(end.toISOString()).toBe('2026-12-26T15:00:00.000Z')
    expect(+must(points.at(-1)).at).toBeLessThan(+readAt)
  })

  test('two hours after the reading the axis runs to now and the points stay where they were', () => {
    const late = must(clockOf(day(), NOW + 2 * HOUR))
    expect(late.present.toISOString()).toBe('2026-12-26T17:00:00.000Z')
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
      const { bucket, start, present } = clock(window)
      const names = clockTicks({ bucket, start, end: present }).map((at) => tickWords(at, bucket))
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
  const matter = (id: string, minutes: number | null, endsAt: string | null = null) =>
    ({
      id,
      act: `Do ${id}`,
      minutes,
      endsAt,
      product: 'Argo',
      ifYouLeave: null,
      atEnd: null,
      place: 'At the MacBook',
    }) as Parameters<typeof yoursOf>[0]['matters'][number]
  const list = (matters: ReturnType<typeof matter>[], sentence = 'Some are yours') =>
    yoursOf({ matters, head: { count: matters.length, minutes: 0, unknown: 0, next: null, sentence } }, NOW)

  test('four matters in the order of the read, with their minutes, and how many more there are', () => {
    const { lines, more } = list(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => matter(id, id === 'b' ? null : 2)))
    expect(lines.map((line) => line.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(lines.slice(0, 2).map((line) => line.time)).toEqual(['2 min', 'no time'])
    expect(more).toBe('3 more')
  })

  test('one that ends within a day comes first, with its time, and its line says where it is done', () => {
    const soon = new Date(NOW + 3_600_000).toISOString()
    const later = new Date(NOW + 3 * 86_400_000).toISOString()
    const { lines } = list([matter('a', 1), matter('b', 1, later), matter('c', 1, soon)])
    expect(lines.map((line) => [line.id, line.ends])).toEqual([
      ['c', soon],
      ['a', null],
      ['b', null],
    ])
    expect(lines[0]?.line).toBe('Argo. At the MacBook')
  })

  test('nothing is his: the sentence of the read, no line and no rest', () => {
    expect(list([], 'Nothing is yours')).toEqual({ sentence: 'Nothing is yours.', lines: [], more: null })
  })
})

describe('the products under the clock', () => {
  const table = (patch: Parameters<typeof day>[0]) => {
    const model = day(patch)
    return { model, table: productsTableOf(model, must(clockOf(model, NOW))) }
  }
  const figure = (words: string) => Number(words.replaceAll(',', ''))
  const every = ({ rows, folded, other }: ReturnType<typeof table>['table']): ProductRow[] => [
    ...rows,
    ...(folded?.rows ?? []),
    ...(other ? [other] : []),
  ]
  /** what the page shows: the rows, the folded line and the other work */
  const column = (of: ReturnType<typeof table>['table'], key: 'day' | 'atWork' | 'queued') =>
    [...of.rows, ...(of.folded ? [of.folded] : []), ...(of.other ? [of.other] : [])].reduce(
      (sum, row) => sum + figure(row[key]),
      0,
    )

  test('40 products: sixteen rows by what shipped, the rest in one line, and every column adds up to the head', () => {
    const { model, table: got } = table({ productCount: 40 })
    expect(got.rows).toHaveLength(16)
    const window = got.rows.map((row) => row.bars.reduce((sum, n) => sum + n, 0))
    expect(window).toEqual(window.toSorted((a, b) => b - a))
    expect(got.rows[0]?.name).toBe('alpha')
    expect(must(got.folded).label).toMatch(/^24 more, \d+ shipped$/)
    expect(column(got, 'day')).toBe(must(model.counts.shipped24h))
    expect(column(got, 'atWork')).toBe(must(model.counts.atWork))
    expect(column(got, 'queued')).toBe(must(model.counts.queued))
    expect(must(got.other).name).toBe('Other work')
    model.buckets.forEach((bucket, i) => {
      expect(every(got).reduce((sum, row) => sum + (row.bars[i] ?? 0), 0)).toBe(bucket.shipped)
    })
    expect(got.most).toBe(Math.max(...every(got).flatMap((row) => row.bars)))
  })

  test('4 products: every one has its row, with its plans, and nothing folds', () => {
    const { table: got } = table({ productCount: 4 })
    expect(got.rows.map((row) => row.name)).toEqual(['alpha', 'beta', 'gamma', 'delta'])
    expect([got.folded, got.other, got.plans]).toEqual([null, null, true])
    const plans = plansByProduct(PlanRoadmapModel.parse(roadmapOf(NOW)))
    expect(must(plans.alpha).map((line) => line.name)).toContain('Launch the export')
    expect(must(must(plans.alpha)[0]).words).toMatch(/^\d+ of \d+ built\. /)
  })

  test('a Sunday without a ship keeps those at work and folds the rest', () => {
    const { model, table: got } = table({ productCount: 40, noShip: true })
    expect(got.rows.length).toBeGreaterThan(0)
    for (const row of got.rows) expect([row.day, row.atWork === '0']).toEqual(['0', false])
    expect(must(got.folded).label).toEndWith(' more, 0 shipped')
    expect(column(got, 'atWork')).toBe(must(model.counts.atWork))
    expect(got.most).toBe(1)
  })

  test('lasts is drawn up to 48 hours and then only said; its own limit only where it is another', () => {
    const { table: got } = table({ productCount: 40, limit: limitFixture(NOW) })
    const named = (name: string) => must(got.rows.find((row) => row.name === name))
    const [alpha, gamma, delta] = [named('alpha'), named('gamma'), named('delta')]
    expect(alpha.lasts).toEqual({ words: '17 h', share: 17 / 48 })
    expect(gamma.lasts).toEqual({ words: '3 d', share: null })
    expect([gamma.own, delta.own]).toEqual(['merge line full', null])
    const held = table({ productCount: 40, limit: { ...limitFixture(NOW), kind: 'line' } }).table
    expect(must(held.rows.find((row) => row.name === 'gamma')).own).toBeNull()
  })

  test('two hours after the reading the bars end where it did', () => {
    const model = day({ productCount: 4 })
    // the two hours without a reading, and the third of the window the axis runs on for the dates ahead
    expect(productsTableOf(model, must(clockOf(model, NOW + 2 * HOUR))).gaps).toBe(2 + 8)
    expect(read(model, NOW + 2 * HOUR).products.state).toBe('old')
    expect(read(model).products.state).toBe('live')
  })
})
