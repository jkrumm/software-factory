import { describe, expect, test } from 'bun:test'
import { plainDays, plainSentence, titleIn } from '../src/lib/library.ts'

describe('the Library page words', () => {
  test('a record line shows no sentence', () => {
    for (const line of [
      'Window: 2026-12-18 02:38 to 2026-12-25 02:38 (+01:00), the 7 days after.',
      'The window runs from 2026-12-07T17:55:17Z on.',
      'Screenshots from the production build of head 8a15921.',
      '25 December 2026. Source: affaan-m/ECC at 88e768f, 330 skills.',
      'argo · planning sitting of 2026-12-23 · 67 rows in 7 repos',
      'Probe: one broken copy of a guard.',
    ])
      expect(plainSentence(line)).toBe('')
  })

  test('a sentence stays, its ISO days said as words', () => {
    expect(plainSentence('The loop ran from 2026-12-23 to 2026-12-24.')).toBe('The loop ran from 23 Dec to 24 Dec.')
    expect(plainSentence('Six minutes to read, longer if you play.')).toBe('Six minutes to read, longer if you play.')
    expect(plainDays('build 1234567 of 2026-13-01')).toBe('build 1234567 of 2026-13-01')
  })

  test('a title under its plan drops the plan', () => {
    expect(titleIn('Plan: Mail: three looks', 'Mail')).toBe('Three looks')
  })
})
