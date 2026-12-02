import { describe, expect, test } from 'bun:test'
import { DEFAULT_PROGRAM, entryOf, parseRoleTable, TIERS } from '../src/index.ts'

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

  test('what role get prints never holds the program; the tier open is the weakest word', () => {
    const row = parseRoleTable(table({ tier: 'open', effort: 'high', program: 'opencode' })).get('x')
    expect(row && entryOf(row)).toEqual({ role: 'x', tier: 'open', effort: 'high' })
    expect(TIERS[0]).toBe('open')
  })
})
