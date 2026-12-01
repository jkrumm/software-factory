import { describe, expect, test } from 'bun:test'
import { resolveSeat } from '../src/app/seat.ts'
import { err, ok, portError } from '../src/kernel/result.ts'

const table = {
  light: { tier: 'haiku', effort: 'high' },
  lead: { tier: 'sonnet', effort: 'high' },
  strong: { tier: 'opus', effort: 'high' },
} as const
const roles = {
  role: async (name: string) => {
    const row = table[name as keyof typeof table]
    return row ? ok({ ...row }) : err(portError('refused', `no role ${name}`))
  },
}
const stored = async (...args: Parameters<typeof resolveSeat>) => {
  const result = await resolveSeat(...args)
  if (!result.ok) throw new Error(JSON.stringify(result.error))
  return result.value
}
const leadStep = { tier: 'sonnet' as const, effort: 'high' as const, role: 'lead', moveUp: true as const }

describe('resolveSeat', () => {
  test('keeps moveUp beside a role and beside tier and effort', async () => {
    expect(await stored(roles, { role: 'light', moveUp: true })).toEqual({
      seat: { tier: 'haiku', effort: 'high', role: 'light', moveUp: true },
    })
    expect(await stored(roles, { tier: 'haiku', effort: 'high', moveUp: true })).toEqual({
      seat: { tier: 'haiku', effort: 'high', moveUp: true },
    })
  })

  test('a seat without moveUp stores none', async () => {
    expect(await stored(roles, { role: 'light' })).toEqual({ seat: { tier: 'haiku', effort: 'high', role: 'light' } })
  })

  test('the lead row with moveUp is stored as the lead row, whether named by role or by tier and effort', async () => {
    expect(await stored(roles, { role: 'lead', moveUp: true })).toEqual({ seat: leadStep })
    expect(await stored(roles, { tier: 'sonnet', effort: 'high', moveUp: true })).toEqual({ seat: leadStep })
  })

  test('a tier above the lead row without a why becomes the lead row with moveUp, and one line says why', async () => {
    for (const asked of [
      { tier: 'opus', effort: 'high' },
      { role: 'strong' },
      { role: 'strong', moveUp: true },
    ] as const) {
      const given = await stored(roles, asked)
      expect(given.seat).toEqual(leadStep)
      expect(given.notice).toContain('seat.why')
      expect(given.notice).not.toContain('\n')
    }
  })

  test('a tier above the lead row with a why is kept, and loses a moveUp it has no row for', async () => {
    const why = 'a schema others build on'
    const kept = { seat: { tier: 'opus' as const, effort: 'high' as const, why } }
    expect(await stored(roles, { tier: 'opus', effort: 'high', why })).toEqual(kept)
    const flagged = await stored(roles, { tier: 'opus', effort: 'high', moveUp: true, why })
    expect(flagged.seat).toEqual(kept.seat)
    expect(flagged.notice).toContain('without moveUp')
  })

  test('an Issue moved up already gets the lead row without moveUp', async () => {
    const given = await stored(roles, { role: 'strong' }, { moveUpSpent: true })
    expect(given.seat).toEqual({ tier: 'sonnet', effort: 'high', role: 'lead' })
    expect(given.notice).toContain('without move-up')
  })

  test('the lead row and below need no why', async () => {
    expect(await stored(roles, { tier: 'sonnet', effort: 'max' })).toEqual({ seat: { tier: 'sonnet', effort: 'max' } })
  })

  test('an unknown role is still refused by name', async () => {
    const refused = await resolveSeat(roles, { role: 'gone' })
    expect(!refused.ok && 'field' in refused.error ? refused.error.field : null).toBe('seat.role')
  })

  test('a table without the lead row leaves the seat as given', async () => {
    const bare = { role: async () => err(portError('refused', 'no such role')) }
    expect(await resolveSeat(bare, { tier: 'opus', effort: 'high' })).toEqual(
      ok({ seat: { tier: 'opus', effort: 'high' } }),
    )
  })
})
