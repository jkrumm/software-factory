import { describe, expect, test } from 'bun:test'
import {
  keepPlace,
  keptOnly,
  movedTab,
  neighbourOf,
  type OpenDocument,
  pinnedTab,
  PLACE_LIMIT,
  placeKey,
  placeOf,
  TAB_LIMIT,
  withTab,
} from '../src/lib/tabs.ts'

const tab = (id: string, pinned = false): OpenDocument => ({ id, title: id, pinned })
const ids = (tabs: readonly OpenDocument[]) => tabs.map((t) => t.id)

describe('open documents', () => {
  test('a new one goes to the end, an open one keeps its place', () => {
    const two = withTab(withTab([], 'a', 'A'), 'b', 'B')
    expect(ids(two)).toEqual(['a', 'b'])
    expect(withTab(two, 'a', 'A2')).toEqual([{ id: 'a', title: 'A2', pinned: false }, two[1] as OpenDocument])
  })

  test('past the limit the oldest unpinned gives way', () => {
    const full = Array.from({ length: TAB_LIMIT }, (_, i) => tab(`t${i}`, i === 0))
    const next = ids(withTab(full, 'new', 'new'))
    expect(next).toHaveLength(TAB_LIMIT)
    expect(next).toContain('t0')
    expect(next).not.toContain('t1')
  })

  test('closing shows the next one, else the one before', () => {
    const tabs = [tab('a'), tab('b'), tab('c')]
    expect(neighbourOf(tabs, 'b')).toBe('c')
    expect(neighbourOf(tabs, 'c')).toBe('b')
    expect(neighbourOf([tab('a')], 'a')).toBeNull()
  })

  test('pinned tabs lead, survive close others, and a move keeps the rest in order', () => {
    const tabs = pinnedTab([tab('a'), tab('b'), tab('c')], 'c', true)
    expect(ids(tabs)).toEqual(['c', 'a', 'b'])
    expect(ids(keptOnly(tabs, 'b'))).toEqual(['c', 'b'])
    expect(ids(movedTab(tabs, 2, 1))).toEqual(['c', 'b', 'a'])
  })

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
