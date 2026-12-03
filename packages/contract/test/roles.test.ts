import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'
import { DEFAULT_PROGRAM, entryOf, isOpenTier, parseRoleTable, TIERS } from '../src/index.ts'

const table = (row: object) => JSON.stringify({ roles: { lead: { tier: 'sonnet', effort: 'high' }, x: row } })

describe('the role table', () => {
  test('a row may name its program; absent, none is set', () => {
    const parsed = parseRoleTable(table({ tier: 'haiku', effort: 'high', program: 'claude-code' }), [DEFAULT_PROGRAM])
    expect(parsed.get('x')?.program).toBe('claude-code')
    expect(parsed.get('lead')).toEqual({ role: 'lead', tier: 'sonnet', effort: 'high' })
  })

  test('a row naming a program no profile has is refused, naming the row', () => {
    expect(() => parseRoleTable(table({ tier: 'haiku', effort: 'high', program: 'nope' }), [DEFAULT_PROGRAM])).toThrow(
      /role "x" names program "nope"/,
    )
    // with no profile list (the CLI) nothing is checked
    expect(parseRoleTable(table({ tier: 'haiku', effort: 'high', program: 'nope' })).get('x')?.program).toBe('nope')
  })

  test('a row of tier open that names no program is refused, naming the row', () => {
    expect(() => parseRoleTable(table({ tier: 'open', effort: 'high' }), [DEFAULT_PROGRAM])).toThrow(
      /role "x" has the tier open/,
    )
  })

  test('every open tier names a program too, and none is a bare Claude tier', () => {
    for (const tier of ['open-light', 'open-lead', 'open-strong'] as const) {
      expect(() => parseRoleTable(table({ tier, effort: 'high' }), [DEFAULT_PROGRAM])).toThrow(
        new RegExp(`role "x" has the tier ${tier}`),
      )
      expect(parseRoleTable(table({ tier, effort: 'high', program: 'opencode' })).get('x')?.tier).toBe(tier)
      expect(TIERS).toContain(tier)
      expect(isOpenTier(tier)).toBe(true)
    }
    expect(isOpenTier('sonnet')).toBe(false)
  })

  test('the tracked table has the three open rows beside the light, lead and strong ones', () => {
    const text = readFileSync(new URL('../../../config/roles.json', import.meta.url), 'utf8')
    const rows = parseRoleTable(text, [DEFAULT_PROGRAM, 'opencode'])
    expect(rows.has('open')).toBe(false)
    for (const [role, tier] of [
      ['open-light', 'open-light'],
      ['open-lead', 'open-lead'],
      ['open-strong', 'open-strong'],
    ] as const) {
      expect(rows.get(role)).toEqual({ role, tier, effort: 'high', program: 'opencode' })
    }
  })

  test('what role get prints never holds the program; the tier open is the weakest word', () => {
    const row = parseRoleTable(table({ tier: 'open', effort: 'high', program: 'opencode' })).get('x')
    expect(row && entryOf(row)).toEqual({ role: 'x', tier: 'open', effort: 'high' })
    expect(TIERS[0]).toBe('open')
  })
})
