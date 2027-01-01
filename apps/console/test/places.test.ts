import type { Place } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { offWords } from '../src/lib/header-status.ts'
import { placesFixture } from '../../../tests/e2e/places-fixture.ts'
import { placeBlock, placesView } from '../src/lib/places.ts'

const now = () => Date.now()

describe('the places', () => {
  test('a machine says its load against the limit, and since when it is away', () => {
    const view = placesView(placesFixture(), now())
    const words = Object.fromEntries(view.machines.map((m) => [m.key, m.load.words]))
    expect(words.mini).toBe('92 %')
    expect(words.macbook).toStartWith('away')
  })

  test('a machine keeps its place, whatever it reads', () => {
    const model = placesFixture()
    const other = {
      ...model,
      places: model.places.map((p, i) => ({
        ...p,
        used: i * 30,
        state: i === 0 ? ('off' as const) : ('full' as const),
      })),
    }
    const order = (of: typeof model) => placesView(of, now()).machines.map((m) => m.key)
    expect(order(model)).toEqual(['mini', 'macbook', 'vps'])
    expect(order(other)).toEqual(order(model))
    const view = placesView(model, now())
    expect(view.github).toEqual({
      line: '25 % of its reads this hour · tests peak 30 of 40 in 24 h',
      over: [],
    })
  })

  test('a machine that rests by its own limit is not off, and nothing is said twice', () => {
    const [mini] = placesFixture().places
    const off = { ...(mini as Place), state: 'off' as const, used: null, limit: null, reason: null }
    const rests = placeBlock(
      {
        ...off,
        resting: true,
        reason: 'it ran over one core for 15 minutes, so it takes no new step and stays in the free plan',
      },
      now(),
    )
    expect([rests.load.words, rests.stateWords, rests.usage]).toEqual(['resting', null, ''])
    expect(rests.reason).toBe('It ran over one core for 15 minutes, so it takes no new step and stays in the free plan')
    const switchedOff = placeBlock(off, now())
    expect([switchedOff.load.words, switchedOff.stateWords, switchedOff.usage]).toEqual(['off', 'Takes no work', ''])
    const silent = placeBlock({ ...off, silent: true, since: new Date(now() - 3_600_000).toISOString() }, now())
    expect([silent.load.words, silent.stateWords]).toEqual(['away', 'Does not answer'])
    expect([offWords({ resting: true }), offWords({})]).toEqual(['resting', 'takes no work'])
  })

  test('a peak above the limit says which figure is the odd one', () => {
    const model = placesFixture()
    const places = model.places.map((p) => (p.key === 'github-jobs' ? { ...p, peak: 54 } : p))
    expect(placesView({ ...model, places }, now()).github.line).toBe(
      '25 % of its reads this hour · our limit of 40 looks too low: 54 jobs at once in 24 h',
    )
  })

  test('a block says its usage, the time at the limit and the work repo only as a count', () => {
    const [mini] = placesFixture().places
    const block = placeBlock(mini as never, now())
    expect(block.usage).toBe('33 of 36 load')
    expect(block.atLimit).toBe('5 h')
    expect(block.runningMore).toBe('1 more, 1 work step')
    expect(block.points[0]?.key).toMatch(/T\d\d:00Z$/)
  })
})
