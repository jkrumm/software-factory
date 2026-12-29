import { expect, test } from 'bun:test'
import type { RepoLive, ShippedLine } from '@software-factory/contract'
import {
  behindWords,
  headSentence,
  nearestProducts,
  productAt,
  productChats,
  productDocuments,
  seenLines,
  stoppedOf,
  switchActs,
  goOnFor,
  type HeadFacts,
} from '../src/lib/product.ts'

const NOW = Date.parse('2026-11-16T12:00:00Z')
const facts: HeadFacts = {
  broken: false,
  stopped: { all: false, whole: false },
  atWork: 0,
  queued: 0,
  limit: null,
  own: null,
  mergeMinutes: null,
  lastShip: null,
}
const say = (patch: Partial<HeadFacts>) => headSentence({ ...facts, ...patch }, NOW)

test('the sentence says the fault first, then what moves and what holds it, then since when it is quiet', () => {
  expect(say({ broken: true, atWork: 3 })).toBe('Something is broken here now.')
  expect(say({ atWork: null })).toBe('What moves here was not read.')
  expect(say({ atWork: 3, limit: 'the merge line of alpha', mergeMinutes: 18 })).toBe(
    '3 agents at work. The merge line of alpha holds it back, about 18 minutes each.',
  )
  expect(say({ atWork: 1, stopped: { all: true, whole: false } })).toBe('1 agent at work. Work is stopped here.')
  expect(say({ queued: 2, own: 'a date' })).toBe('Nothing at work. 2 changes not started, mostly held by: a date.')
  expect(say({ lastShip: '2026-11-10T12:00:00Z' })).toBe('Quiet since 10 Nov.')
  expect(say({ lastShip: '2026-11-13T12:00:00Z' })).toBe('Quiet since Friday.')
  expect(say({})).toBe('Quiet for more than a month.')
  expect(say({ lastShip: undefined })).toBe('Quiet now.')
})

const live: RepoLive = {
  repo: 'alpha',
  known: true,
  ref: null,
  commit: null,
  change: null,
  since: null,
  behind: 406,
  bumps: 0,
  checkedAt: null,
  problem: null,
}

test('what stands behind the live change, and a read that does not know says why', () => {
  expect(behindWords(live)).toBe('406 changes stand behind it.')
  expect(behindWords({ ...live, behind: 1, bumps: 2 })).toBe('1 change stands behind it, and 2 library updates.')
  expect(behindWords({ ...live, behind: 0 })).toBe('Nothing waits behind it.')
  expect(behindWords({ ...live, known: false, behind: null, problem: 'the ref does not answer' })).toBe(
    'Not known: the ref does not answer.',
  )
})

test('the seen changes leave out what nobody can see, pictures first', () => {
  const line = (issue: string, seenBy: ShippedLine['seenBy'], picture: boolean, at: string) =>
    ({ issue, seenBy, picture, at }) as ShippedLine
  const lines = [
    line('issue_1', 'him', false, '2026-11-15T12:00:00Z'),
    line('issue_2', 'agents', true, '2026-11-15T12:00:00Z'),
    line('issue_3', 'others', true, '2026-11-14T12:00:00Z'),
    line('issue_4', null, true, '2026-11-15T12:00:00Z'),
  ]
  expect(seenLines(lines).map((one) => one.issue)).toEqual(['issue_3', 'issue_1'])
})

test('a stopped repo offers Go on, a running one Stop, and the factory switch neither', () => {
  const queue = (state: 'run' | 'drain', whole = false) => ({
    state,
    whole,
    prio: 0,
    setAt: null,
    setBy: null,
    reason: null,
    until: null,
  })
  const some = stoppedOf(
    ['a', 'b'],
    new Map([
      ['a', queue('drain')],
      ['b', queue('run')],
    ]),
  )
  expect(switchActs('P', some).map((act) => act.command)).toEqual([
    'factory queue set drain --project b --paused',
    'factory queue set run --project a',
  ])
  expect(switchActs('P', stoppedOf(['a'], new Map([['a', queue('drain', true)]])))).toEqual([])
})

test("a product's chats and documents", () => {
  const chat = (thread: number, product: string, state: 'quiet' | 'ended', standing = false) =>
    ({ thread, product, state, standing }) as never
  const mine = productChats(
    [chat(1, 'p', 'quiet'), chat(2, 'p', 'ended'), chat(3, 'q', 'quiet'), chat(4, 'p', 'quiet', true)],
    'p',
  )
  expect([mine.open.length, mine.ended.length]).toEqual([1, 1])
  const documents = (n: number) => ({ documents: Array.from({ length: n }, (_, i) => ({ id: String(i) })) })
  const shown = productDocuments({ current: [documents(6), documents(6)], past: { count: 11 } } as never)
  expect([shown.groups.map((one) => one.documents.length), shown.total]).toEqual([[6, 2], 23])
})

test('a product is found by its key or its name in any case, and the nearest keys are named when none is', () => {
  const products = [{ product: 'Argo' }, { product: 'Planning Poker' }, { product: 'Iris' }]
  expect(productAt(products, 'argo')?.product).toBe('Argo')
  expect(productAt(products, 'Argo')?.product).toBe('Argo')
  expect(productAt(products, 'planning-poker')?.product).toBe('Planning Poker')
  expect(productAt(products, 'Planning Poker')?.product).toBe('Planning Poker')
  expect(productAt(products, 'arg')).toBeUndefined()
  expect(nearestProducts(products, 'argu', 2).map((one) => one.product)).toEqual(['Argo', 'Iris'])
})

test("Undo of a repo's switch goes into its product's chat, and nowhere when none takes it", () => {
  const on = [{ product: 'pp', name: 'Planning Poker', repos: ['poker'] }] as Parameters<typeof goOnFor>[1]
  expect(goOnFor('poker', on)).toEqual({
    product: 'pp',
    text: 'Go on with Planning Poker: run the queue of poker again.',
  })
  expect(goOnFor('iris', on)).toBeNull()
  expect(goOnFor(null, on)).toBeNull()
})
