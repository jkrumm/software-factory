import { expect, test } from 'bun:test'
import { errorWords, issueNumber, setWords, spanWords } from '../src/lib/needs.ts'

const MIN = 60_000

test('spanWords names the wait in plain words', () => {
  expect(spanWords(10_000)).toBe('under a minute')
  expect(spanWords(MIN)).toBe('1 minute')
  expect(spanWords(5 * MIN)).toBe('5 minutes')
  expect(spanWords(2 * 60 * MIN + 30 * MIN)).toBe('2 hours')
  expect(spanWords(60 * MIN)).toBe('1 hour')
  expect(spanWords(3 * 24 * 60 * MIN)).toBe('3 days')
})

test('errorWords: 409 is answered elsewhere, no status is unreachable, the rest says what the API said', () => {
  expect(errorWords(409, 'already_answered')).toBe('Already answered elsewhere')
  expect(errorWords(null, null)).toBe('Could not reach the factory. Send it again in a moment.')
  expect(errorWords(422, 'a verdict needs: note')).toBe('a verdict needs: note')
  expect(errorWords(500, null)).toBe('The factory refused this. Change your answer and send it again.')
})

test('issueNumber turns an Issue ref into the page parameter', () => {
  expect(issueNumber('issue_286')).toBe('286')
})

test('what he set says since when, or when it ends', () => {
  const since = '2026-11-07T10:00:00.000Z'
  const now = Date.parse('2026-11-07T12:00:00.000Z')
  expect(setWords({ kind: 'pause', since, until: null }, now)).toBe('Paused 2 hours ago')
  expect(setWords({ kind: 'switch', since, until: null }, now)).toBe('Drain set 2 hours ago')
  const until = new Date(now + 9 * 24 * 3_600_000).toISOString()
  expect(setWords({ kind: 'setting', since: null, until }, now)).toBe('Ends in 9 days')
})
