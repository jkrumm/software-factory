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

  test('the fullest machine stands first, and one that takes no work last', () => {
    const view = placesView(placesFixture(), now())
    expect(view.machines.map((m) => m.key)).toEqual(['mini', 'vps', 'macbook'])
    expect(view.github.map((m) => m.load.words)).toEqual(['not counted', 'not counted', '25 %'])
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
