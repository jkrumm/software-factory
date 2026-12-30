import { describe, expect, test } from 'bun:test'
import { stayOf } from '../src/lib/stay.ts'

const NOW = Date.parse('2026-12-30T12:00:00Z')

const agent = (over: Partial<Parameters<typeof stayOf>[0]>): Parameters<typeof stayOf>[0] => ({
  station: 'checking',
  hereMinutes: 17,
  usualMinutes: 8,
  stayMinutes: null,
  stuck: true,
  heardAt: null,
  ...over,
})

describe('a long stay says long in its words', () => {
  test('a station other than building names the stay Long, so a mark beside it needs no word', () => {
    const stay = stayOf(agent({ station: 'checking' }), 'Checking', NOW)
    expect(stay?.words).toBe('Long at Checking: 17 min')
    expect(stay?.saysLong).toBe(true)
  })

  test('building says how long nothing has checked, not long, so the word stays beside it', () => {
    const stay = stayOf(agent({ station: 'building', stayMinutes: 20 }), 'Building', NOW)
    expect(stay?.words.startsWith('No check for')).toBe(true)
    expect(stay?.saysLong).toBe(false)
  })
})
