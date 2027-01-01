import type { ThreadListItemView, ThreadsView } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { chatGroups, chatProducts, chatsHead, rowPlan, talkGroups } from '../src/lib/chats-page.ts'

const chat = (thread: number, over: Partial<ThreadListItemView> = {}): ThreadListItemView => ({
  thread,
  title: `Chat ${thread}`,
  product: 'argo',
  products: ['argo'],
  newProduct: null,
  madeAt: '2026-12-01T10:00:00.000Z',
  endedAt: null,
  state: 'quiet',
  sentence: 'Nothing said yet',
  since: `2026-12-${String(thread).padStart(2, '0')}T10:00:00.000Z`,
  built: 0,
  total: 0,
  plans: [],
  workCounts: { asks: 0, atWork: 0, waits: 0, done: 0 },
  new: false,
  pinned: false,
  held: false,
  putAway: false,
  endWhy: null,
  openedAt: null,
  hisAt: null,
  standing: false,
  seat: { now: null, next: { tier: 'opus', effort: 'medium', name: 'Opus, medium', default: true }, switch: null },
  ...over,
})

const on: ThreadsView['on'] = [{ product: 'argo', name: 'Argo', group: 'Apps', repos: ['argo'] }]

const all = { tab: 'all' as const, product: '', words: '', found: new Set<number>() }

describe('all chats', () => {
  const threads = [
    chat(1, { state: 'quiet', product: null, products: [] }),
    chat(2, { state: 'stuck' }),
    chat(3, { state: 'asks' }),
    chat(4, { state: 'works' }),
    chat(5, { state: 'waits' }),
    chat(6, { state: 'back' }),
    chat(7, { state: 'ended', endedAt: '2026-12-07T10:00:00.000Z', product: null, sentence: 'Closed by you' }),
  ]
  const ids = (wanted: Partial<typeof all> | Record<string, unknown>) =>
    chatGroups({ threads, on }, { ...all, ...wanted }).map(({ label, chats }) => [
      label,
      chats.map((one) => one.thread),
    ])

  test('groups by where each stands, the newest first', () => {
    expect(ids({})).toEqual([
      ['Asks you', [3, 2]],
      ['At work', [4]],
      ['Waits', [5]],
      ['Quiet', [6, 1]],
      ['Ended', [7]],
    ])
  })

  test("a phone takes the rail's groups: Just talk, the products, the ended ones last", () => {
    const more = [...threads, chat(8, { product: null, products: [] })]
    expect(
      chatGroups({ threads: more, on }, { ...all, places: true }).map(({ label, chats }) => [
        label,
        chats.map((one) => one.thread),
      ]),
    ).toEqual([
      ['Just talk', [8, 1]],
      ['Argo', [6, 5, 4, 3, 2]],
      ['Ended', [7]],
    ])
  })

  test('narrows by tab, product, words of the row and chats the server found', () => {
    expect(ids({ tab: 'ended' })).toEqual([['Ended', [7]]])
    expect(ids({ tab: 'open' }).map(([label]) => label)).not.toContain('Ended')
    expect(ids({ product: 'Several products' })).toEqual([['Ended', [7]]])
    expect(ids({ words: 'closed by' })).toEqual([['Ended', [7]]])
    expect(ids({ words: 'passkey', found: new Set([5]) })).toEqual([['Waits', [5]]])
    expect(chatProducts({ threads, on })).toEqual(['Argo', 'Just talk', 'Several products'])
  })

  test('the talks stand by the day they were last active, the old only one and pinned ones first', () => {
    const at = (time: string) => ({ since: time, products: [], product: null })
    const talks = [
      chat(1, { ...at('2026-10-01T10:00:00.000Z'), standing: true }),
      chat(2, at('2026-12-31T08:00:00.000Z')),
      chat(3, at('2026-12-30T08:00:00.000Z')),
      chat(4, at('2026-12-27T08:00:00.000Z')),
      chat(5, at('2026-12-02T08:00:00.000Z')),
      chat(6, at('2025-11-02T08:00:00.000Z')),
      chat(7, { ...at('2026-12-31T07:00:00.000Z'), products: ['argo'] }),
    ]
    const wanted = { words: '', found: new Set<number>(), now: new Date('2026-12-31T12:00:00.000Z') }
    expect(talkGroups(talks, wanted).map(({ label, chats }) => [label, chats.map((one) => one.thread)])).toEqual([
      ['Pinned', [1]],
      ['Today', [2]],
      ['Yesterday', [3]],
      ['Last 7 days', [4]],
      ['December', [5]],
      ['November 2025', [6]],
    ])
    expect(talkGroups(talks, { ...wanted, words: 'zzzz', found: new Set([5]) }).map((g) => g.label)).toEqual([
      'December',
    ])
  })

  test('the head says who asks and who works, then the rest', () => {
    expect(chatsHead(threads)).toEqual({
      sentence: 'Two chats ask you, one is at work',
      facts: 'One waits, two are quiet, one ended.',
    })
    expect(chatsHead([chat(1, { state: 'works' }), chat(2, { state: 'works' })]).sentence).toBe('Two chats are at work')
    expect(chatsHead([chat(1)]).sentence).toBe('No chat asks you or is at work')
  })

  test('a row draws one plan, the one at work, and counts the others', () => {
    const plan = (ref: string, built: number, total: number, atWork = false) => ({
      plan: ref,
      name: ref,
      built,
      total,
      steps: atWork ? [{ key: ref, kind: 'at_work' as const, issue: null }] : [],
      atOnce: 0,
      end: null,
    })
    const done = plan('a/one', 6, 6)
    const building = plan('a/two', 5, 14, true)
    const later = plan('a/three', 0, 3)
    expect(rowPlan([done, building, later])).toEqual({ shown: building, before: 6, more: 1 })
    expect(rowPlan([done])).toEqual({ shown: done, before: 0, more: 0 })
    expect(rowPlan([])).toBeNull()
  })
})
