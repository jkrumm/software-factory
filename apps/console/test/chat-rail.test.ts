import type { ThreadListItemView, ThreadsView } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { chatTime, dotOf, goOnWith, railGroups } from '../src/lib/chat-rail.ts'
import { chatOfPath, irisRecordUrl, isIPhone } from '../src/lib/iris.ts'

const chat = (thread: number, product: string | null, over: Partial<ThreadListItemView> = {}): ThreadListItemView => ({
  thread,
  title: `Chat ${thread}`,
  product,
  products: product === null ? [] : [product],
  newProduct: null,
  madeAt: '2026-12-01T10:00:00.000Z',
  endedAt: null,
  state: 'quiet',
  sentence: 'No answer yet',
  since: '2026-12-01T10:00:00.000Z',
  built: 0,
  total: 0,
  plans: [],
  workCounts: { asks: 0, atWork: 0, waits: 0, done: 0 },
  new: false,
  pinned: false,
  endWhy: null,
  shown: true,
  standing: false,
  seat: { now: null, next: { tier: 'opus', effort: 'medium', name: 'Opus, medium', default: true }, switch: null },
  ...over,
})

describe('the rail', () => {
  const view: Pick<ThreadsView, 'threads' | 'on'> = {
    on: [{ product: 'argo', name: 'Argo', group: 'Apps', repos: ['argo'] }],
    threads: [
      chat(4, 'argo'),
      chat(3, 'argo', { shown: false }),
      chat(2, 'argo', { shown: false, state: 'ended' }),
      chat(5, 'draw', { shown: false }),
      chat(6, 'iris', { shown: false, state: 'ended' }),
      chat(1, null),
      chat(7, null, { standing: true }),
    ],
  }

  test('keeps the order of the read, several products last, and puts the open rest behind a number', () => {
    expect(railGroups(view)).toEqual([
      { key: 'argo', product: 'argo', name: 'Argo', fresh: false, shown: [4], quiet: [3] },
      { key: 'draw', product: 'draw', name: 'draw', fresh: false, shown: [], quiet: [5] },
      { key: '', product: null, name: 'Several products', fresh: false, shown: [1], quiet: [] },
    ])
  })

  test('a new name stands as one product, apart from several', () => {
    const threads = [chat(9, null, { newProduct: 'Garden' }), chat(8, null, { newProduct: 'garden' }), chat(1, null)]
    expect(railGroups({ on: [], threads })).toEqual([
      { key: 'new:garden', product: null, name: 'Garden', fresh: true, shown: [9, 8], quiet: [] },
      { key: '', product: null, name: 'Several products', fresh: false, shown: [1], quiet: [] },
    ])
  })

  test('a dot is blue for what is his, green while an agent works', () => {
    expect(dotOf({ new: true, state: 'works' })).toBe('new')
    expect(dotOf({ new: false, state: 'asks' })).toBe('new')
    expect(dotOf({ new: false, state: 'works' })).toBe('work')
    expect(dotOf({ new: false, state: 'waits' })).toBeNull()
  })

  test('says now while an agent works, else the time, Yesterday or the day', () => {
    const now = new Date(2026, 11, 27, 12, 0)
    const at = (day: number, hour: number) => ({
      state: 'quiet' as const,
      since: new Date(2026, 11, day, hour).toISOString(),
    })
    expect(chatTime({ ...at(20, 9), state: 'works' }, now)).toBe('now')
    expect(chatTime(at(27, 9), now)).toContain('9')
    expect(chatTime(at(26, 23), now)).toBe('Yesterday')
    expect(chatTime(at(20, 9), now)).toContain('20')
  })
})

describe('the handover to Iris', () => {
  test('is for an iPhone alone and names the open chat', () => {
    expect(isIPhone('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)')).toBeTrue()
    expect(isIPhone('Mozilla/5.0 (Linux; Android 15; Lenovo TB330FU)')).toBeFalse()
    expect(irisRecordUrl(chatOfPath('/chats/12'))).toBe('iris://record?to=factory&chat=12')
    expect(irisRecordUrl(chatOfPath('/chats'))).toBe('iris://record?to=factory')
    // the standing chat is also at a name
    expect(irisRecordUrl(chatOfPath('/chats/talk', 7))).toBe('iris://record?to=factory&chat=7')
    // a room beside a chat leaves that chat open
    expect([
      chatOfPath('/chats/12/queue'),
      chatOfPath('/chats/12/machines/macbook'),
      chatOfPath('/chats/talk/flow', 7),
    ]).toEqual([12, 12, 7])
  })
})

describe('the chats to go on with', () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`

  test('takes three: those that ask, are stuck or work first, the newest of a kind first', () => {
    const threads = [
      chat(1, 'argo', { state: 'quiet', since: at(9) }),
      chat(2, 'argo', { state: 'works', since: at(2) }),
      chat(3, 'argo', { state: 'asks', since: at(1) }),
      chat(4, 'argo', { state: 'works', since: at(3) }),
      chat(5, 'argo', { state: 'ended', since: at(9) }),
      chat(6, null, { state: 'asks', standing: true, since: at(9) }),
    ]
    expect(goOnWith(threads).map((one) => one.thread)).toEqual([3, 4, 2])
  })
})
