import type { ThreadListItemView } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { isTalk, SEVERAL_PRODUCTS, talkGroups } from '../src/lib/chats-page.ts'
import { type RailInput, type RailListed, railChats, railList, TALK_CHATS } from '../src/lib/rail-list.ts'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()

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
  held: false,
  putAway: false,
  endWhy: null,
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
  lastAgentEndedAt: null,
  ...over,
})

const none: RailListed = { chats: new Set(), products: new Set() }

const input = (over: Partial<RailInput>): RailInput => ({
  threads: [],
  talks: (over.threads ?? []).filter(isTalk).length,
  on: [],
  products: [product('argo'), product('basalt'), product('iris')],
  current: null,
  now: NOW,
  kept: none,
  ...over,
})

const rows = (view: ReturnType<typeof railList>) => view.products.flatMap((one) => one.chats.map((row) => row.thread))

describe('the rail list', () => {
  test('a chat read an hour ago is in the list, one read 25 hours ago is not, one that waits is', () => {
    const view = railList(
      input({
        threads: [
          chat(1, 'argo', { openedAt: ago(1) }),
          chat(2, 'argo', { openedAt: ago(25) }),
          chat(3, 'argo', { state: 'waits', openedAt: ago(25) }),
          chat(4, 'argo', { hisAt: ago(23) }),
          chat(5, 'argo', { state: 'ended', openedAt: ago(2) }),
        ],
      }),
    )
    expect(rows(view)).toEqual([1, 3, 4, 5])
  })

  test('one that ended by itself stays until he puts it away, also the sixth talk and the one on screen', () => {
    const over = { state: 'ended' as const, endedAt: ago(40) }
    const talks = Array.from({ length: TALK_CHATS + 1 }, (_, i) => chat(20 + i, null, { ...over, held: true }))
    const view = railList(input({ threads: [chat(1, 'argo', { ...over, held: true }), ...talks] }))
    expect(rows(view)).toEqual([1])
    expect(view.talk).toHaveLength(TALK_CHATS + 1)

    // put away: gone at once, though it was just opened, is new, is on screen and was listed
    const away = chat(1, 'argo', { ...over, putAway: true, new: true, openedAt: ago(0) })
    const after = railList(input({ threads: [away], current: 1, kept: { chats: new Set([1]), products: new Set() } }))
    expect(rows(after)).toEqual([])
  })

  test('what was listed stays until he changes the page', () => {
    const threads = [chat(1, 'argo', { openedAt: ago(25) }), chat(2, null, { state: 'ended' })]
    expect(rows(railList(input({ threads })))).toEqual([])
    const view = railList(input({ threads, kept: { chats: new Set([1, 2]), products: new Set(['basalt']) } }))
    expect(rows(view)).toEqual([1])
    expect(view.talk.map((one) => one.thread)).toEqual([2])
    expect(view.products.map((one) => one.head.name)).toEqual(['argo', 'basalt'])
  })

  test('a product stays six hours after its last agent, and is listed for work, a chat or a pin', () => {
    const view = railList(
      input({
        threads: [chat(1, 'iris')],
        products: [
          product('argo', { atWork: 2 }),
          product('basalt', { pinned: true }),
          product('iris'),
          product('late', { lastAgentEndedAt: ago(5) }),
          product('long-gone', { lastAgentEndedAt: ago(7) }),
        ],
      }),
    )
    expect(view.products.map((one) => [one.head.name, one.head.work])).toEqual([
      ['argo', 2],
      ['basalt', 0],
      ['iris', 0],
      ['late', 0],
    ])
    expect(rows(view)).toEqual([])
  })

  test('the products with a listed chat stand before those without, each alphabetical', () => {
    const view = railList(
      input({
        threads: [chat(1, 'iris', { openedAt: ago(1) }), chat(2, 'basalt', { openedAt: ago(1) })],
        products: [
          product('argo', { pinned: true }),
          product('basalt'),
          product('cargo', { pinned: true }),
          product('iris'),
        ],
      }),
    )
    expect(view.products.map((one) => one.head.name)).toEqual(['basalt', 'iris', 'argo', 'cargo'])
  })

  test('broken is red before new is blue', () => {
    const view = railList(
      input({
        threads: [chat(1, 'argo', { new: true }), chat(2, 'basalt', { new: true })],
        products: [product('argo', { broken: true }), product('basalt')],
      }),
    )
    expect(view.products.map((one) => one.head.sign)).toEqual(['broken', 'new'])
  })

  test('Just talk draws five, the rest is "earlier", what wants him and the chat on screen stay', () => {
    const quiet = Array.from({ length: TALK_CHATS + 2 }, (_, i) => chat(i + 10, null, { openedAt: ago(i + 1) }))
    const asks = chat(30, null, { state: 'asks' })
    const old = chat(40, null, { openedAt: ago(48) })
    const view = railList(input({ threads: [...quiet, asks, old], current: 16 }))
    expect(view.talk.map((one) => one.thread)).toEqual([10, 11, 12, 16, 30])
    expect(view.earlier).toBe(4)
  })

  test('the sidebar and the page of Just talk name the same set; a chat over several products is in neither', () => {
    const open = chat(1, null, { openedAt: ago(1) })
    const ended = chat(2, null, { state: 'ended' })
    const several = chat(3, null, { products: ['argo', 'iris'], openedAt: ago(1) })
    const all = [open, ended, several]
    const page = talkGroups(all, { words: '', found: new Set(), now: new Date(NOW) }).flatMap((one) => one.chats)
    // the rail reads the list without the seen ended chats and takes the number of talks from the server
    const view = railList(input({ threads: [open, several], talks: page.length }))
    expect(page.map((one) => one.thread).toSorted()).toEqual([1, 2])
    expect(view.talk.map((one) => one.thread)).toEqual([1])
    expect(view.talk.length + view.earlier).toBe(page.length)
    expect(view.products.filter((one) => one.chats.length > 0).map((one) => [one.head.name, one.chats])).toEqual([
      [SEVERAL_PRODUCTS, [several]],
    ])
  })
})

test('"Goes on" picks from what the rail lists, and from nothing else', () => {
  const threads = [
    ...Array.from({ length: TALK_CHATS + 2 }, (_, i) => chat(i + 1, null, { hisAt: ago(i + 1) })),
    chat(20, 'argo', { openedAt: ago(25) }),
    chat(21, 'argo', { state: 'works' }),
  ]
  const view = railList(input({ threads }))
  expect(railChats({ threads, on: [] }, NOW).map((one) => one.thread)).toEqual(
    [...view.talk, ...view.products.flatMap((one) => one.chats)].map((one) => one.thread),
  )
})
