import { describe, expect, test } from 'bun:test'
import { keepPlace, PLACE_LIMIT, placeKey, placeOf } from '../src/lib/tabs.ts'

describe('reading places', () => {
  test('a place is per revision, and past the limit the one read longest ago goes', () => {
    keepPlace(placeKey('a', 1), 300)
    keepPlace(placeKey('ab', 1), 40)
    expect(placeOf(placeKey('a', 2))).toBe(0)
    expect(placeOf(placeKey('a', 1))).toBe(300)
    for (let i = 0; i < PLACE_LIMIT - 1; i++) keepPlace(placeKey(`b${i}`, 1), 1)
    expect(placeOf(placeKey('a', 1))).toBe(0)
    expect(placeOf(placeKey('ab', 1))).toBe(40)
  })
})
