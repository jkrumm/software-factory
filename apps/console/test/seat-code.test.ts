import { describe, expect, test } from 'bun:test'
import type { LeadSeat } from '@software-factory/contract'
import { seatCode } from '../src/components/kit/seat-code.ts'

const seat = (tier: LeadSeat['tier'], effort: LeadSeat['effort']) => ({ tier, effort })

describe('seatCode', () => {
  test('is the tier letter and the effort letter, XX for max', () => {
    expect(seatCode(seat('haiku', 'high'))).toBe('HH')
    expect(seatCode(seat('sonnet', 'high'))).toBe('SH')
    expect(seatCode(seat('sonnet', 'medium'))).toBe('SM')
    expect(seatCode(seat('opus', 'low'))).toBe('OL')
    expect(seatCode(seat('opus', 'xhigh'))).toBe('OX')
    expect(seatCode(seat('opus', 'max'))).toBe('OXX')
  })
})
