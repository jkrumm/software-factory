import { describe, expect, test } from 'bun:test'
import { placesFixture } from '../../../tests/e2e/places-fixture.ts'
import { overviewLoads, placeBlock, placesView } from '../src/lib/places.ts'

const now = () => Date.now()

describe('the places', () => {
  test('the Overview draws the mini, the MacBook, the VPS and the reads with the words the room uses', () => {
    const model = placesFixture()
    const loads = overviewLoads(model, now())
    expect(loads.map((load) => load.name)).toEqual(['mini', 'MacBook', 'VPS', 'GitHub'])
    expect(loads[0]).toMatchObject({ words: '92 %' })
    expect(loads[1]?.words).toStartWith('away since ')
    const view = placesView(model, now())
    expect(view.machines[0]?.load.words).toBe(loads[0]?.words as string)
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
