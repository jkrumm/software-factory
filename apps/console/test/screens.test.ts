import { describe, expect, test } from 'bun:test'
import { parentOf, stepChoice, stepIndex } from '../src/lib/shortcuts.ts'
import { NAV as RAIL } from '../src/lib/nav.ts'
import { SCREENS as NAV } from '../src/lib/screens.ts'

describe('shortcuts', () => {
  test('every screen has a g chord of its own', () => {
    expect(new Set(NAV.map((item) => item.key)).size).toBe(NAV.length)
  })

  test('the rail has the five places and Projects is no place of it', () => {
    const places = ['Pulse', 'Reading', 'Needs you', 'Work', 'Factory']
    const railLabels: string[] = []
    for (const section of RAIL.sections) for (const item of section.items) railLabels.push(item.label)
    expect(railLabels).toEqual(places)
    expect(NAV.filter((item) => item.nav).map((item): string => item.label)).toEqual(places)
    expect(NAV.find((item) => item.label === 'Projects')?.nav).toBe(false)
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
    expect(parentOf('/artifacts/abc')).toBe('/reading')
    expect(parentOf('/artifacts/collections/x')).toBe('/reading')
    expect(parentOf('/projects/argo/plan')).toBe('/factory')
    expect(parentOf('/projects')).toBeNull()
    expect(parentOf('/')).toBeNull()
  })
})
