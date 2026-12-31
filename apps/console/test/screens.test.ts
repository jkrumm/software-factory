import { describe, expect, test } from 'bun:test'
import { parentOf, stepChoice, stepIndex } from '../src/lib/shortcuts.ts'
import { RAIL_HIDDEN, NAV as RAIL } from '../src/lib/nav.ts'
import { SCREENS as NAV } from '../src/lib/screens.ts'

describe('shortcuts', () => {
  test('every screen has a g chord of its own', () => {
    expect(new Set(NAV.map((item) => item.key)).size).toBe(NAV.length)
  })

  const drawn = (hidden: readonly string[]) =>
    RAIL.sections.flatMap((section) =>
      section.items.filter((item) => !hidden.includes(item.id)).map((item) => item.label),
    )

  test('the rail has the six places in one group', () => {
    expect(drawn(RAIL_HIDDEN)).toEqual(['Overview', 'Yours', 'Work', 'Results', 'Limits', 'Documents'])
    expect(RAIL.sections).toHaveLength(1)
  })

  test("the phone's bar has Overview, Yours, Chats and Find around its middle act", () => {
    const slots = RAIL.sections.flatMap((section) =>
      section.items.flatMap((item): string[] => ('mobile' in item && item.mobile === 'slot' ? [item.label] : [])),
    )
    expect(slots).toEqual(['Overview', 'Yours', 'Chats', 'Find'])
  })

  test('every screen of the nav is named by it', () => {
    const named = NAV.filter((item) => item.nav).map((item): string => item.label)
    expect([...drawn([])].sort()).toEqual([...named, 'Find'].sort())
  })

  test('j and k step through rows and hold at the ends', () => {
    expect(stepIndex(-1, 3, 1)).toBe(0)
    expect(stepIndex(-1, 3, -1)).toBe(2)
    expect(stepIndex(2, 3, 1)).toBe(2)
    expect(stepIndex(0, 3, -1)).toBe(0)
    expect(stepIndex(-1, 0, 1)).toBe(-1)
  })

  test('[ and ] step through windows and hold at the ends', () => {
    expect(stepChoice(['24h', '7d', '30d'], '7d', 1)).toBe('30d')
    expect(stepChoice(['24h', '7d', '30d'], '30d', 1)).toBe('30d')
    expect(stepChoice([7, 14, 30], 7, -1)).toBe(7)
  })

  test('Escape leaves a page of one thing for its list, and nothing else', () => {
    expect(parentOf('/issues/12')).toBe('/')
    expect(parentOf('/artifacts/abc')).toBe('/documents')
    expect(parentOf('/artifacts/collections/x')).toBe('/documents')
    expect(parentOf('/projects/argo/plan')).toBe('/products')
    expect(parentOf('/projects')).toBeNull()
    expect(parentOf('/')).toBeNull()
  })
})
