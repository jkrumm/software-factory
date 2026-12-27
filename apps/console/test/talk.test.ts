import { describe, expect, test } from 'bun:test'
import type { ThreadView } from '@software-factory/contract'
import {
  actKey,
  agentWords,
  heldWords,
  issueWords,
  landedWords,
  mergeThread,
  planStand,
  planWords,
  underOf,
} from '../src/lib/talk.ts'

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
    ({ messages: ns.map((n) => ({ n, acts: [] })), own: [], more }) as unknown as ThreadView
  const numbers = (chat: ThreadView) => chat.messages.map((m) => m.n)

  test('keeps the older ones it overlaps', () => {
    expect(numbers(mergeThread(view([1, 2, 3], false), view([3, 4], true)))).toEqual([1, 2, 3, 4])
  })

  test('takes the page alone when more came than it holds, so no gap stays', () => {
    const merged = mergeThread(view([1, 2], false), view([60, 61], true))
    expect([numbers(merged), merged.more]).toEqual([[60, 61], true])
  })
})

describe('the cards under a turn', () => {
  const card = { name: 'Phone', outcome: null, now: null, built: 1, total: 12, atWork: 2 }
  const act = (over: Record<string, unknown>) =>
    ({
      act: 'plan.landed',
      target: 'argo/phone@abc',
      title: null,
      state: 'active',
      wait: null,
      stops: false,
      detail: { plan: 'argo/phone', added: 12, changed: 0, dropped: 0 },
      at: '2026-12-27T10:00:00.000Z',
      ...over,
    }) as ThreadView['own'][number]
  const message = (acts: ThreadView['own'][number][]) => ({ n: 1, acts }) as unknown as ThreadView['messages'][number]

  test('a plan is one card where it first landed, and a later landing is a line under it', () => {
    const first = act({ plan: card })
    const again = act({
      plan: card,
      target: 'argo/phone@def',
      at: '2026-12-27T11:00:00.000Z',
      detail: { plan: 'argo/phone', added: 2, changed: 0, dropped: 1 },
    })
    const under = underOf([message([first])], [again])
    expect(under.get(actKey(first))).toMatchObject({ kind: 'plan', later: ['2 steps added, 1 dropped'] })
    expect(under.get(actKey(again))).toBeNull()
  })

  test('a landing nothing reads stays a line, a filed Issue is a card', () => {
    const unread = act({})
    const filed = act({ act: 'issue.new', target: 'issue_7', state: 'working', detail: {} })
    const under = underOf([message([unread, filed])], [])
    expect(under.get(actKey(unread))?.kind).toBe('line')
    expect(under.get(actKey(filed))).toMatchObject({ kind: 'issue', number: '7' })
    expect(landedWords({})).toBe('Landed again')
  })

  test('says what runs, what a stop leaves running and when all is built', () => {
    expect(planWords(card, planStand(card, 'active'))).toEqual({
      state: 'Started',
      stands: 'It runs already: 2 of 12 steps at work',
    })
    expect(planWords(card, planStand(card, 'paused'))).toEqual({
      state: 'Stopped',
      stands: 'Agents at work finish what they have: 2 steps',
    })
    const all = { ...card, built: 12 }
    expect(planWords(all, planStand(all, 'active'))).toEqual({ state: 'Finished', stands: null })
  })

  test('an Issue says where it stands, and a hold reaches the card on an older page', () => {
    expect([issueWords('waiting', 'paused'), issueWords('watching', null)]).toEqual(['Stopped', 'Checking'])
    const filed = (state: string, stops: boolean) =>
      act({ act: 'issue.new', target: 'issue_7', detail: {}, state, stops })
    const at = (n: number, acts: ThreadView['own'], own: ThreadView['own'] = []) =>
      ({ messages: [{ n, acts }], own, more: false }) as unknown as ThreadView
    const merged = mergeThread(at(1, [filed('working', true)]), at(2, [], [filed('waiting', false)]))
    expect(merged.messages.flatMap((m) => m.acts.map((one) => one.stops))).toEqual([false])
  })

  test('every card of a plan says where the newest read says it stands', () => {
    const view = (n: number, built: number) =>
      ({
        messages: [{ n, acts: [act({ plan: { ...card, built }, at: `2026-12-27T1${n}:00:00.000Z` })] }],
        own: [],
        more: false,
      }) as unknown as ThreadView
    const merged = mergeThread(view(1, 1), view(2, 5))
    expect(merged.messages.flatMap((m) => m.acts.map((one) => one.plan?.built))).toEqual([5, 5])
  })
})
