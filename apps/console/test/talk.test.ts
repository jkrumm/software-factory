import { describe, expect, test } from 'bun:test'
import type { ThreadView } from '@software-factory/contract'
import { agentWords, heldWords, mergeThread } from '../src/lib/talk.ts'

describe('why a message waits', () => {
  test("the server's time is shown as written, today's and another day's", () => {
    expect(heldWords('no account until 14:30')).toBe('Goes on at 14:30')
    expect(heldWords('no account until 2026-12-28 09:00')).toBe('Goes on at 2026-12-28 09:00')
    expect(heldWords('no account')).toBe('No account is free. It goes on once one is.')
  })
})

describe('the line over the box', () => {
  const open = { takenAt: null, heldWhy: null }
  test('says nothing where the message itself says why nothing picks it up', () => {
    expect(agentWords({ agent: null, open, heardAt: null, now: 0 })).toBe('Starting an agent')
    expect(agentWords({ agent: null, open: { ...open, heldWhy: 'stuck: no login' }, heardAt: null, now: 0 })).toBeNull()
    expect(agentWords({ agent: null, open: null, heardAt: null, now: 0 })).toBeNull()
  })
})

describe('a newer page put into the held chat', () => {
  const view = (ns: number[], more: boolean) =>
    ({ messages: ns.map((n) => ({ n })), own: [], more }) as unknown as ThreadView
  const numbers = (chat: ThreadView) => chat.messages.map((m) => m.n)

  test('keeps the older ones it overlaps', () => {
    expect(numbers(mergeThread(view([1, 2, 3], false), view([3, 4], true)))).toEqual([1, 2, 3, 4])
  })

  test('takes the page alone when more came than it holds, so no gap stays', () => {
    const merged = mergeThread(view([1, 2], false), view([60, 61], true))
    expect([numbers(merged), merged.more]).toEqual([[60, 61], true])
  })
})
