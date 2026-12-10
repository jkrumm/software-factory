import { expect, test } from 'bun:test'
import {
  attemptOf,
  askStatusWords,
  countWords,
  deliveryWords,
  answeredByWords,
  verdictWords,
  watchWords,
  reviewWords,
} from '../src/lib/issue.ts'

const NOW = Date.parse('2026-01-01T10:00:00Z')

test('a note says where it stands', () => {
  expect(deliveryWords(true)).toBe('Delivered to the lead')
  expect(deliveryWords(false)).toBe('Sent, not confirmed yet')
  expect(deliveryWords(null)).toBe('In the next brief')
})

test('a watch says running, or its answer with the window', () => {
  const started = '2026-01-01T09:00:00Z'
  expect(watchWords({ startedAt: started, windowMs: 60_000, answer: null, answeredAt: null }, NOW)).toBe(
    'Being watched for 1 minute after the ship',
  )
  expect(
    watchWords({ startedAt: started, windowMs: 120_000, answer: 'passed', answeredAt: '2026-01-01T09:30:00Z' }, NOW),
  ).toBe('Watched for 2 minutes after the ship: passed 30 min ago')
  expect(reviewWords({ present: true, note: 'covered' })).toBe('Code review covered every commit')
  expect(reviewWords({ present: false, note: 'not required' })).toBe('No code review was needed')
  expect(reviewWords({ present: false, note: 'agw was down' })).toBe('No code review: agw was down')
})

test('verdicts, statuses and answerers have plain words, and an unknown one is not lost', () => {
  expect(verdictWords('looks_good')).toBe('Looks good')
  expect(verdictWords(null)).toBe('No verdict yet')
  expect(verdictWords('something_new')).toBe('something new')
  // a verdict the factory gave is never read as the owner's
  expect(verdictWords('looks_good', 'factory')).toBe('Looks good, by the factory')
  expect(verdictWords('looks_good', 'owner')).toBe('Looks good')
  expect(askStatusWords('withdrawn')).toBe('Withdrawn')
  expect(answeredByWords('owner')).toBe('by you')
  expect(answeredByWords(null)).toBe('')
})

test('an attempt is counted from the session list, and a key outside it has none', () => {
  const sessions = [{ id: 'a' }, { id: 'b' }]
  expect(attemptOf(sessions, 'b')).toBe(2)
  expect(attemptOf(sessions, 'c')).toBeNull()
  expect(attemptOf(sessions, null)).toBeNull()
})

test('a count has its thousands separated', () => {
  expect(countWords(12345)).toBe('12,345')
})
