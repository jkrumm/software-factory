import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parentOf, SHORTCUT_GROUPS, stepChoice, stepIndex } from '../src/lib/shortcuts.ts'
import { SCREENS as NAV } from '../src/lib/screens.ts'

describe('purposes', () => {
  test("DESIGN.md's table of questions is the one each screen shows", () => {
    const design = readFileSync(join(import.meta.dir, '..', 'DESIGN.md'), 'utf8')
    for (const item of NAV) expect(design).toContain(`| ${item.label} | ${item.purpose} |`)
  })
})

describe('shortcuts', () => {
  test('the overlay lists a g chord for every screen of the navigation', () => {
    const goTo = SHORTCUT_GROUPS.find((group) => group.title === 'Go to')
    expect(goTo?.items.map((item) => item.keys)).toEqual(NAV.map((item) => ['G', item.key]))
    expect(new Set(NAV.map((item) => item.key)).size).toBe(NAV.length)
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
    expect(parentOf('/artifacts/abc')).toBe('/artifacts')
    expect(parentOf('/artifacts/collections/x')).toBe('/artifacts')
    expect(parentOf('/projects/argo/plan')).toBe('/projects')
    expect(parentOf('/projects')).toBeNull()
    expect(parentOf('/')).toBeNull()
  })
})
