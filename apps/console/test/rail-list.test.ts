import type { ThreadListItemView } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { RAIL_CHATS, type RailInput, railList } from '../src/lib/rail-list.ts'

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
  openedAt: null,
  hisAt: null,
  standing: false,
  seat: { now: null, next: { tier: 'opus', effort: 'medium', name: 'Opus, medium', default: true }, switch: null },
  ...over,
})

const product = (key: string, over: Partial<RailInput['products'][number]> = {}) => ({
  key,
  name: key,
  pinned: false,
  broken: false,
  atWork: 0,
  ...over,
})

const input = (over: Partial<RailInput>): RailInput => ({
  threads: [],
  on: [],
  products: [product('argo'), product('basalt'), product('iris')],
  current: null,
  ...over,
})

describe('the rail list', () => {
  test('a product is listed for an agent at work, an open chat or a pin, alphabetical', () => {
    const view = railList(
      input({
        threads: [chat(1, 'iris', { state: 'quiet' })],
        products: [
          product('argo', { atWork: 2 }),
          product('basalt', { pinned: true }),
          product('iris'),
          product('zed'),
        ],
      }),
    )
    expect(view.products.map((one) => [one.head.name, one.head.work])).toEqual([
      ['argo', 2],
      ['basalt', 0],
      ['iris', 0],
    ])
    // a quiet chat has no row
    expect(view.products.flatMap((one) => one.chats)).toEqual([])
  })

  test('broken is red before new is blue, and an ended chat brings no product', () => {
    const view = railList(
      input({
        threads: [
          chat(1, 'argo', { new: true }),
          chat(2, 'basalt', { new: true }),
          chat(3, 'iris', { state: 'ended' }),
        ],
        products: [product('argo', { broken: true }), product('basalt'), product('iris')],
      }),
    )
    expect(view.products.map((one) => one.head.sign)).toEqual(['broken', 'new'])
  })

  test('the chat on screen keeps its row once it has ended and was read', () => {
    const view = railList(input({ threads: [chat(3, 'iris', { state: 'ended' })], current: 3 }))
    expect(view.products.map((one) => one.chats.map((row) => row.thread))).toEqual([[3]])
  })

  test('the standing chat is first of Just talk, and fifteen chats fit the whole rail', () => {
    const many = Array.from({ length: RAIL_CHATS + 3 }, (_, i) => chat(i + 10, 'argo', { pinned: true }))
    const view = railList(
      input({ threads: [chat(1, null, { standing: true }), ...many], current: many.at(-1)?.thread ?? null }),
    )
    expect(view.talk.map((one) => one.thread)).toEqual([1])
    expect(view.products[0]?.chats).toHaveLength(RAIL_CHATS + 1)
    expect(view.products[0]?.more).toBe(2)
  })
})
