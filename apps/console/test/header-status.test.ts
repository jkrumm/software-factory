import { describe, expect, test } from 'bun:test'
import { placesFixture } from '../../../tests/e2e/places-fixture.ts'
import { accountSigns, highest, machineSigns, quietWord, unread } from '../src/lib/header-status.ts'
import type { SubscriptionRow } from '../src/lib/subscriptions.ts'

const row = (id: string, used: number | null, account: { auth_ok?: boolean; fresh?: boolean } = {}) =>
  ({ id, used, even: 40, account: { auth_ok: true, fresh: true, ...account } }) as unknown as SubscriptionRow

describe('the signs at the top right', () => {
  test('the accounts stand in the order of their names, whatever they read', () => {
    const signs = accountSigns([row('me2', 10), row('iu', 90), row('me', 50)], false)
    expect(signs.map((sign) => sign.name)).toEqual(['iu', 'me', 'me2'])
    expect(signs[0]).toMatchObject({ value: 90, max: 100, target: 40, state: undefined })
  })

  test('an account that needs a login is amber and shows no figure', () => {
    const [sign] = accountSigns([row('me', 50, { auth_ok: false, fresh: false })], false)
    expect(sign).toMatchObject({ value: null, state: 'warning', sentence: 'me: needs a login' })
  })

  test('an old reading is faint, one account at a time', () => {
    const signs = accountSigns([row('iu', 90, { fresh: false }), row('me', 50)], false)
    expect(signs.map((sign) => sign.state)).toEqual(['faint', undefined])
    expect(accountSigns([row('me', 50)], true)[0]?.state).toBe('faint')
  })

  test('the machines stand as mini, Mac, VPS with the limit as the tick; a silent one keeps its last hour, faint', () => {
    const signs = machineSigns(placesFixture(), false)
    expect(signs.map((sign) => sign.name)).toEqual(['mini', 'Mac', 'VPS'])
    expect(signs[0]).toMatchObject({ value: 92, max: 125, target: 100, state: undefined })
    expect(signs[1]?.state).toBe('faint')
    expect(machineSigns(placesFixture(), true).map((sign) => sign.state)).toEqual(['faint', 'faint', 'faint'])
  })

  test('nothing read yet is the same signs as dashes', () => {
    expect(unread(['mini', 'Mac', 'VPS']).map((sign) => sign.value)).toEqual([null, null, null])
    expect(highest(unread(['mini']))).toBeNull()
    expect(highest(machineSigns(placesFixture(), false))).toBeGreaterThanOrEqual(92)
  })
})

test('the quiet word of an account drops the clock and the comfort', () => {
  expect(quietWord('Full from Tuesday 12:35, others have room')).toBe('Full from Tuesday')
  expect(quietWord('Full and others have room')).toBe('Full')
  expect(quietWord('11 % goes unused')).toBe('11 % goes unused')
})
