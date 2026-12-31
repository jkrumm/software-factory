import { describe, expect, test } from 'bun:test'
import { barParts, MARKS_MOST, PART_WORDS, type PlanMark } from '../src/lib/mark.ts'

const marks = (states: Record<string, number>) =>
  Object.entries(states).flatMap(([state, count]) =>
    Array.from({ length: count }, () => ({ state }) as Pick<PlanMark, 'state'>),
  )

describe("a long plan's bar", () => {
  test('40 changes are squares, 41 are a bar', () => {
    expect(marks({ shipped: 40 }).length > MARKS_MOST).toBe(false)
    expect(marks({ shipped: 41 }).length > MARKS_MOST).toBe(true)
  })

  test('its parts stand in the order of the squares and add up to the whole', () => {
    const all = marks({ blocked: 100, ready: 8, working: 11, stuck: 1, shipped: 11 })
    const parts = barParts(all)
    expect(parts.map((part) => part.state)).toEqual(['shipped', 'stuck', 'working', 'ready', 'blocked'])
    expect(parts.reduce((sum, part) => sum + part.count, 0)).toBe(all.length)
  })

  test('a part of one change is there, an empty one is not', () => {
    expect(barParts(marks({ shipped: 130, working: 1 }))).toEqual([
      { state: 'shipped', count: 130 },
      { state: 'working', count: 1 },
    ])
    expect(PART_WORDS.blocked).toBe('cannot start yet')
  })
})
