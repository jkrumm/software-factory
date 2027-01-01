import { expect, test } from 'bun:test'
import type { ReadAccountQuota } from '@software-factory/contract'
import { meterTone } from '../src/components/kit/tone.ts'
import { accountMeter, isExhausted, resetWords, usedPct } from '../src/lib/strip.ts'

const now = new Date('2026-11-08T12:00:00.000Z')
const quota = (over: Partial<ReadAccountQuota>): ReadAccountQuota => ({
  account: 'a',
  fiveHourUsed: null,
  weeklyUsed: 46.4,
  fiveHourResetsAt: null,
  weeklyResetsAt: null,
  exhaustedUntil: null,
  fresh: true,
  rank: null,
  rankReason: null,
  ...over,
})

test('meterTone is graphite below 75 %, warn from 75 %, bad from 90 %', () => {
  expect(meterTone(0.5)).toBe('neutral')
  expect(meterTone(0.75)).toBe('warn')
  expect(meterTone(0.89)).toBe('warn')
  expect(meterTone(0.9)).toBe('bad')
})

test('accountMeter rounds the weekly share, tones it by the share and says when a reading is stale or at its limit', () => {
  expect(accountMeter(quota({}), now)).toEqual({ account: 'a', weeklyPct: 46, tone: 'neutral', note: null })
  expect(accountMeter(quota({ weeklyUsed: 80 }), now).tone).toBe('warn')
  expect(accountMeter(quota({ weeklyUsed: 95 }), now).tone).toBe('bad')
  expect(accountMeter(quota({ weeklyUsed: 140 }), now).weeklyPct).toBe(100)
  expect(accountMeter(quota({ weeklyUsed: null }), now)).toMatchObject({ weeklyPct: null, tone: 'neutral' })
  expect(accountMeter(quota({ fresh: false }), now).note).toBe('stale')
  const walled = accountMeter(quota({ exhaustedUntil: '2026-11-08T12:00:01.000Z' }), now)
  expect(walled.tone).toBe('bad')
  expect(walled.note).toStartWith('at its limit until')
  expect(accountMeter(quota({ exhaustedUntil: '2026-11-08T11:00:00.000Z' }), now).note).toBeNull()
})

test('resetWords: no window is "none"; within a day only the time, later the weekday too', () => {
  expect(resetWords(null, now)).toBe('none')
  expect(resetWords('2026-11-08T13:00:00.000Z', now)).toMatch(/^\d\d:\d\d$/)
  expect(resetWords('2026-11-11T16:00:00.000Z', now)).toMatch(/^[A-Z][a-z]+day \d\d:\d\d$/)
})

test('usedPct and isExhausted', () => {
  expect(usedPct(null)).toBeNull()
  expect(usedPct(140)).toBe(100)
  expect(isExhausted({ exhaustedUntil: '2026-11-08T12:00:01.000Z' }, now)).toBe(true)
  expect(isExhausted({ exhaustedUntil: null }, now)).toBe(false)
})
