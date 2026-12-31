import { describe, expect, test } from 'bun:test'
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
      line: '25 % of its reads this hour · tests at most 30 of 40 at once in 24 h',
      over: [],
    })
  })

  test('a peak above the limit says which figure is the odd one', () => {
    const model = placesFixture()
    const places = model.places.map((p) => (p.key === 'github-jobs' ? { ...p, peak: 54 } : p))
    expect(placesView({ ...model, places }, now()).github.line).toBe(
      '25 % of its reads this hour · our GitHub limit of 40 looks too low: 54 CI jobs ran at once in 24 h',
    )
  })

  test('a block says its usage, the time at the limit and the work repo only as a count', () => {
    const [mini] = placesFixture().places
    const block = placeBlock(mini as never, now())
    expect(block.usage).toBe('33 of 36 load')
    expect(block.atLimit).toBe('5 h')
    expect(block.runningMore).toBe('1 work step')
    expect(block.points[0]?.key).toMatch(/T\d\d:00Z$/)
  })
})
