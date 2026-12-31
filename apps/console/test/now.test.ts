import { NOW_WORDS, PlanRoadmapModel, type NowModel } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { atWorkFixture, limitFixture, nowFixture, unknownLimitFixture } from '../../../tests/e2e/now-fixture.ts'
import { placesFixture } from '../../../tests/e2e/places-fixture.ts'
import { LANGUAGE } from '../src/lib/language.gen.ts'
import {
  bootWindow,
  cardSignal,
  faultsOf,
  poolWords,
  railBlind,
  type Clock,
  clockLine,
  clockTicks,
  clockOf,
  hatch,
  nowReadings,
  pointAt,
  scaleTicks,
  yoursOf,
} from '../src/lib/now.ts'
import { plansByProduct, productsTableOf, type ProductRow } from '../src/lib/now-products.ts'
import { roadmapOf } from '../../../tests/e2e/roadmap-fixture.ts'
import { hhmm, open, type Reading, readingOf, seal, tickWords } from '../src/lib/sealed.ts'

const NOW = Date.parse('2026-12-26T14:10:00Z')
const HOUR = 3_600_000
const work = atWorkFixture({ now: NOW })
const read = (model: NowModel | undefined, now = NOW, isError = false) =>
  nowReadings({ data: model, isError }, now, { data: model && work, isError }, undefined)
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
  test('the axis ends at now, and two dates within half an hour are named once', () => {
    const clock = must(clockOf(day(), NOW))
    expect(clock.end.getTime()).toBe(NOW)
    // the archived Finances is another wait's end: no name
    expect(clock.next.map(({ words, needsHim }) => [words, needsHim])).toEqual([
      [`${hhmm(NOW + 29 * 60_000)} your free reset ends, 1 more`, true],
    ])
  })

  test('a date that has passed goes', () => {
    const clock = must(clockOf(day(), NOW + HOUR))
    expect(clock.next).toEqual([])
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
    // the head's at work turns grey with the belt, which shows the shipped count of the clock too
    expect(one.atWork.state).toBe('old')
    expect(seen(one.split)).toEqual({ state: 'failed', value: null })
  })
})

test("at work stands against the read's own usual, never a mean the Console makes", () => {
  const model = day()
  expect(open(read({ ...model, usualAtWork: 27 }).usual)).toBe('27')
  expect(read({ ...model, usualAtWork: null }).usual.state).toBe('failed')
})

describe('the clock', () => {
  const clock = (window: '24h' | '7d' | '30d' = '24h'): Clock => must(clockOf(day({ window }), NOW))

  test('ends at now, and the running bucket ends at the reading', () => {
    const { end, points, readAt } = clock()
    expect(+end).toBe(NOW)
    expect(+must(points.at(-1)).until).toBe(+readAt)
  })

  test('two hours after the reading the axis runs to now and the points stay where they were', () => {
    const late = must(clockOf(day(), NOW + 2 * HOUR))
    expect(+late.end).toBe(NOW + 2 * HOUR)
    expect(+must(late.points.at(-1)).until).toBeLessThanOrEqual(NOW)
  })

  test('an hour in the address opens its bucket, in the window it belongs to', () => {
    expect(must(pointAt(clock(), '2026-12-26T09:00Z')).key).toBe('2026-12-26T09:00Z')
    expect(must(pointAt(clock('7d'), '2026-12-26T10:20Z')).key).toBe('2026-12-26T09:00Z')
    expect(pointAt(clock(), 'yesterday')).toBeNull()
    expect(clockLine(clock(), '2026-12-01T09:00Z')).toBe('The linked hour is not in the last 24 hours')
    expect(clockLine(clock(), '')).toContain(' so far: ')
  })

  test('an hour holds the mean of its load, and the running one says what the head says', () => {
    const points = [20, 40].map((minutes) => ({ at: new Date(Date.parse('2026-12-26T09:00Z') + minutes * 60_000) }))
    const model = {
      ...day(),
      series: {
        hours: 1,
        points: points.map(({ at }) => ({ at: at.toISOString(), atWork: 1, atWorkMost: 1, queued: 1, queuedMost: 1 })),
        machines: [{ key: 'a', name: 'mini', load: [0.5, 1], loadMost: [1, 1], checks: [1, 1], checksMost: [1, 1] }],
      },
    }
    const { points: hours, machines } = must(clockOf(model, NOW, { atWork: 7, queued: 9 }))
    expect(must(hours.find((point) => point.key === '2026-12-26T09:00Z')).load).toEqual([0.75])
    const last = must(hours.at(-1))
    expect([last.atWork, last.queued]).toEqual([7, 9])
    // now is the live read's: a last point in the series says nothing about a machine that went quiet
    expect([last.load, machines]).toEqual([[null], [{ key: 'a', name: 'mini', now: null }]])
    const live = must(clockOf(model, NOW, { load: new Map([['a', 0.4]]) }))
    expect([must(live.points.at(-1)).load, live.machines[0]?.now]).toEqual([[0.4], 0.4])
  })

  test("a machine's load now is the places read's share of its limit, and an old read gives none", () => {
    const places = { ...placesFixture(), at: new Date(NOW).toISOString() }
    const model = day()
    const loadNow = (at: string) =>
      open(
        nowReadings({ data: model, isError: false }, NOW, { data: undefined, isError: false }, { ...places, at }).clock,
      )?.machines.map((machine) => machine.now)
    const counted = must(model.series).machines.map(({ key }) => {
      const place = places.places.find((entry) => entry.key === key)
      return place?.used != null && place.limit ? place.used / place.limit : null
    })
    expect(counted.some((value) => value !== null)).toBe(true)
    expect(loadNow(places.at)).toEqual(counted)
    expect(loadNow(new Date(NOW - 24 * HOUR).toISOString())).toEqual(counted.map(() => null))
  })

  test('an old count of the queue never stands in for the running hour', () => {
    const model = day()
    const stale = {
      ...model,
      counts: { ...model.counts, queued: 999 },
      parts: { ...model.parts, work: { ...model.parts.work, state: 'old' as const } },
    }
    expect(open(read(model).clock)?.points.at(-1)?.queued).toBe(model.counts.queued ?? undefined)
    expect(open(read(stale).clock)?.points.at(-1)?.queued).not.toBe(999)
  })

  test('a series the server could not read is said, never an absent lane', () => {
    expect(must(clockOf({ ...day(), series: null }, NOW)).loadUnread).toBe(true)
    expect(clock().loadUnread).toBe(false)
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
      const { bucket, start, end } = clock(window)
      const names = clockTicks({ bucket, start, end }).map((at) => tickWords(at, bucket))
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
    yoursOf(
      {
        matters,
        head: { count: matters.length, minutes: 0, unknown: 0, next: null, sentence },
      },
      NOW,
    )

  test('four matters in the order of the read, with their minutes, and how many more there are', () => {
    const { lines, more } = list(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => matter(id, id === 'b' ? null : 2)))
    expect(lines.map((line) => line.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(lines.slice(0, 2).map((line) => line.time)).toEqual(['2 min', null])
    expect(more).toBe('3 more')
  })

  test('one that ends within a day comes first, with its time, and each names its product', () => {
    const soon = new Date(NOW + 3_600_000).toISOString()
    const later = new Date(NOW + 3 * 86_400_000).toISOString()
    const { lines } = list([matter('a', 1), matter('b', 1, later), matter('c', 1, soon)])
    expect(lines.map((line) => [line.id, line.ends])).toEqual([
      ['c', soon],
      ['a', null],
      ['b', null],
    ])
    expect(lines[0]?.product).toBe('Argo')
  })

  test('nothing is his: the sentence of the read, no line and no rest', () => {
    expect(list([], 'Nothing is yours')).toEqual({ sentence: 'Nothing is yours.', count: 0, lines: [], more: null })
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

  test('40 products: six rows by what shipped, the rest in one line, and every column adds up to the head', () => {
    const { model, table: got } = table({ productCount: 40 })
    expect(got.rows).toHaveLength(6)
    const window = got.rows.map((row) => row.bars.reduce((sum, n) => sum + n, 0))
    expect(window).toEqual(window.toSorted((a, b) => b - a))
    expect(got.rows[0]?.name).toBe('alpha')
    expect(must(got.folded).label).toBe('34 more')
    expect(column(got, 'day')).toBe(must(model.counts.shipped24h))
    expect(column(got, 'atWork')).toBe(must(model.counts.atWork))
    expect(column(got, 'queued')).toBe(must(model.counts.queued))
    expect(must(got.other).name).toBe('Other work')
    model.buckets.forEach((bucket, i) => {
      expect(every(got).reduce((sum, row) => sum + (row.bars[i] ?? 0), 0)).toBe(bucket.shipped)
    })
    // one scale for what is drawn: the rows, the folded line's sum and the other work
    const drawn = [...got.rows, ...(got.other ? [got.other] : [])].flatMap((row) => row.bars)
    expect(got.most).toBe(Math.max(...drawn, ...must(got.folded).bars))
  })

  test('4 products: every one has its row, with its plans, and nothing folds', () => {
    const { table: got } = table({ productCount: 4 })
    expect(got.rows.map((row) => row.name)).toEqual(['alpha', 'beta', 'gamma', 'delta'])
    expect([got.folded, got.other, got.plans]).toEqual([null, null, true])
    const plans = plansByProduct(PlanRoadmapModel.parse(roadmapOf(NOW)))
    expect(must(plans.alpha).map((line) => line.name)).toContain('Launch the export')
    expect(must(must(plans.alpha)[0]).words).toMatch(/^\d+ of \d+ shipped\. /)
  })

  test('a Sunday without a ship keeps those at work and folds the rest', () => {
    const { model, table: got } = table({ productCount: 40, noShip: true })
    expect(got.rows.length).toBeGreaterThan(0)
    for (const row of got.rows) expect([row.day, row.atWork === '0']).toEqual(['0', false])
    expect(must(got.folded).label).toEndWith(' more')
    expect(must(got.folded).day).toBe('0')
    expect(column(got, 'atWork')).toBe(must(model.counts.atWork))
    expect(got.most).toBe(1)
  })

  test("two hours after the reading the rows keep the clock's axis, which runs to now", () => {
    const model = day({ productCount: 4 })
    const { domain } = productsTableOf(model, must(clockOf(model, NOW + 2 * HOUR)))
    expect(+domain[1]).toBe(NOW + 2 * HOUR)
    expect(read(model, NOW + 2 * HOUR).products.state).toBe('old')
    expect(read(model).products.state).toBe('live')
  })
})

describe('what the rail says', () => {
  const quietPool = { state: 'live', value: { words: '', his: false } }
  const down = (projects: string[]) => faultsOf({ count: projects.length, names: projects })
  const signal = (limit: ReturnType<typeof limitFixture>, projects: string[] = [], age = 0) => {
    const model = day({ limit, ageMs: age })
    const held = read(model).held
    return cardSignal(
      held,
      seal(down(projects), { at: new Date(NOW).toISOString(), old: false }),
      seal(quietPool.value, { at: new Date(NOW).toISOString(), old: false }),
      false,
    )
  }

  test('is grey while the factory handles it, amber for a rule of his own, red while something is down', () => {
    const limit = limitFixture(NOW)
    const his = { ...limit, kind: 'places', words: 'your rule: 2 places for argo' }
    expect(signal(limit)).toEqual({ tone: 'calm', words: 'Limited by the merge line' })
    expect(signal(his).tone).toBe('act')
    // an old reading asks nothing of him, and it is not calm either
    expect(signal(his, [], 2 * HOUR).tone).toBe('unread')
    expect(signal(his, ['argo', 'vps'])).toEqual({ tone: 'down', words: '2 broken: argo, vps' })
    // a read that failed is not a calm factory
    const failed = readingOf<never, never>({ data: undefined, isError: true }, NOW, () => ({ at: '', value: null }))
    const known = seal(quietPool.value, { at: new Date(NOW).toISOString(), old: false })
    expect(cardSignal(read(day()).held, failed, known, false).tone).toBe('unread')
    // nor is the answer a failed refresh left behind to age
    const aged = seal(down([]), { at: new Date(NOW - HOUR).toISOString(), old: true })
    expect(cardSignal(read(day()).held, aged, known, false).tone).toBe('unread')
    // a failed refresh says so at once, while its older answer still reads as live
    const fresh = seal(down([]), { at: new Date(NOW).toISOString(), old: false })
    expect(cardSignal(read(day()).held, fresh, known, true).tone).toBe('unread')
    // one part of /v1/now that failed alone
    expect(cardSignal(read(day()).held, fresh, known, false, ['live', 'failed']).tone).toBe('unread')
  })

  test('the card reads the faults of /v1/now and nothing else: no fault leaves it calm', () => {
    const limit = limitFixture(NOW)
    const known = seal(quietPool.value, { at: new Date(NOW).toISOString(), old: false })
    const calm = read(day({ limit, faults: { count: 0, names: [] } }))
    expect(cardSignal(calm.held, calm.faults, known, false).tone).toBe('calm')
    const two = read(day({ limit, faults: { count: 2, names: ['dotfiles', 'vps'] } }))
    expect(cardSignal(two.held, two.faults, known, false)).toEqual({ tone: 'down', words: '2 broken: dotfiles, vps' })
    const three = read(day({ limit, faults: { count: 3, names: ['argo', 'dotfiles', 'vps'] } }))
    expect(cardSignal(three.held, three.faults, known, false)).toEqual({ tone: 'down', words: '3 broken' })
    // a work repo's fault is counted and not named: one of two unnamed, so a count alone
    const hidden = read(day({ limit, faults: { count: 2, names: ['dotfiles'] } }))
    expect(cardSignal(hidden.held, hidden.faults, known, false)).toEqual({ tone: 'down', words: '2 broken' })
    // two open faults on one product name it once
    const twice = read(day({ limit, faults: { count: 2, names: ['argo', 'argo'] } }))
    expect(cardSignal(twice.held, twice.faults, known, false)).toEqual({ tone: 'down', words: '2 broken: argo' })
    // only work repos broken: counted, never named
    const onlyWork = read(day({ limit, faults: { count: 1, names: [] } }))
    expect(cardSignal(onlyWork.held, onlyWork.faults, known, false)).toEqual({ tone: 'down', words: '1 broken' })
    const unread = read(day({ limit, faults: null }))
    expect(cardSignal(unread.held, unread.faults, known, false).tone).toBe('unread')
  })

  test('a lost login is his to act on, with or without a forecast', () => {
    const lost = { pool: null, accounts: [{ enabled: true, auth_ok: false }] }
    const view = lost as unknown as Parameters<typeof poolWords>[0]
    expect(poolWords(view, new Date(NOW))).toEqual({ words: 'An account needs your login', his: true })
  })

  test('a card whose reads have not landed is not calm, and draws no mark', () => {
    const loading = readingOf<never, never>({ data: undefined, isError: false }, NOW, () => ({ at: '', value: null }))
    const known = seal(quietPool.value, { at: new Date(NOW).toISOString(), old: false })
    // nor is a limit nobody stored said to be unknown before the other reads landed
    const held = read(day()).held
    expect(cardSignal(held, loading, known, false)).toEqual({ tone: 'loading', words: 'reading' })
    const unknown = read(day({ limit: unknownLimitFixture(NOW) })).held
    expect(cardSignal(unknown, loading, known, false)).toEqual({ tone: 'loading', words: 'reading' })
  })

  test('a limit nobody knows is not calm', () => {
    const known = seal(quietPool.value, { at: new Date(NOW).toISOString(), old: false })
    const nothing = seal(down([]), { at: new Date(NOW).toISOString(), old: false })
    const held = read(day({ limit: unknownLimitFixture(NOW) })).held
    expect(cardSignal(held, nothing, known, false).tone).toBe('unread')
  })
})

describe('whether the rail can say who works and what is broken', () => {
  const failed = readingOf<never, never>({ data: undefined, isError: true }, NOW, () => ({ at: '', value: null }))
  const calm = read(day({ limit: limitFixture(NOW), faults: { count: 0, names: [] } }))
  const atWork = calm.atWork as Reading<unknown>

  test('a failed read of the head, the faults or who works is never calm', () => {
    expect(railBlind(calm.faults, atWork, false)).toBe(false)
    expect(railBlind(failed, atWork, false)).toBe(true)
    expect(railBlind(calm.faults, failed, false)).toBe(true)
    expect(railBlind(calm.faults, atWork, true)).toBe(true)
  })
})
