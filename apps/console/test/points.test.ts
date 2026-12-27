import { describe, expect, test } from 'bun:test'
import { isFull, numbered, partsOf, placeOf, pointsText } from '../src/lib/points.ts'

const size = { width: 200, height: 100 }

describe('a press on a picture', () => {
  test('a tap is a point in shares of the picture', () => {
    expect(placeOf({ x: 50, y: 25 }, { x: 52, y: 26 }, size)).toEqual({ x: 0.25, y: 0.25 })
  })

  test('a drag is a box, whichever way it went, held inside the picture', () => {
    expect(placeOf({ x: 100, y: 50 }, { x: 40, y: 10 }, size)).toEqual({ x: 0.2, y: 0.1, w: 0.3, h: 0.4 })
    expect(placeOf({ x: 100, y: 50 }, { x: 400, y: -30 }, size)).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 })
  })

  test('a picture with no size takes none', () => {
    expect(placeOf({ x: 1, y: 1 }, { x: 1, y: 1 }, { width: 0, height: 0 })).toBeNull()
  })
})

describe('the message', () => {
  test('numbers the points and lists his words', () => {
    const points = numbered([
      { x: 0, y: 0, text: ' too small ' },
      { x: 1, y: 1, text: 'cut\noff' },
    ])
    expect(points?.map((one) => one.n)).toEqual([1, 2])
    expect(pointsText(points ?? [])).toBe('1. too small\n2. cut off')
  })

  test('waits until every point has words', () => {
    expect(numbered([{ x: 0, y: 0, text: '  ' }])).toBeNull()
    expect(numbered([])).toBeNull()
  })

  test('takes no more than twenty', () => {
    expect(isFull(Array.from({ length: 20 }, () => ({ x: 0, y: 0, text: '' })))).toBe(true)
  })
})

describe('the parts of an answer', () => {
  test('each part runs from its number to the next or a blank line', () => {
    const parts = partsOf('Both are in.\n1. Larger now.\n**2.** Opens whole,\nwith its text.\n\nLive since noon.')
    expect([...parts]).toEqual([
      [1, 'Larger now.'],
      [2, 'Opens whole,\nwith its text.'],
    ])
  })

  test('an answer that names no number has none', () => {
    expect(partsOf('Done, live since 12:05.').size).toBe(0)
  })
})
