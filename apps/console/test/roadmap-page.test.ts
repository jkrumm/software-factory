import { expect, test } from 'bun:test'
import { OPEN_ROWS_SHOWN, planLines } from '../src/lib/roadmap-page.ts'

const row = (key: string, over: Record<string, unknown> = {}) =>
  ({ key, title: key, state: 'waiting', issue: null, reason: null, after: [], ...over }) as never

test('an opened product lists its open rows, in flight first, with what each waits on', () => {
  const { shown, more } = planLines('argo', [
    row('cut', { reason: 'after argo:split, vps:edge', after: ['split'] }),
    row('old', { state: 'done' }),
    row('read', { reason: 'after_days 7: closed 2026-12-05T14:00:00Z, until 2026-12-12T14:00:00Z', after: ['old'] }),
    row('split', { state: 'open', issue: 'issue_5' }),
    row('chart', { state: 'open', issue: 'issue_6', after: ['split', 'old'] }),
    row('next', { state: 'filable' }),
  ])
  expect(more).toBe(0)
  expect(shown.map((line) => line.key)).toEqual(['split', 'chart', 'next', 'cut', 'read'])
  expect(shown.map((line) => line.waits)).toEqual([
    'Issue 5',
    'after split',
    '',
    'after split, vps:edge',
    expect.stringMatching(/^until .*12.*, 7 days after old$/),
  ])
  const long = planLines(
    'argo',
    Array.from({ length: OPEN_ROWS_SHOWN + 3 }, (_, at) => row(`r${at}`)),
  )
  expect([long.shown.length, long.more]).toEqual([OPEN_ROWS_SHOWN, 3])
})
