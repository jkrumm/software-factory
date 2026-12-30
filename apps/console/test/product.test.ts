import { expect, test } from 'bun:test'
import { productSentence, type ProductHeadFacts, type ProductShip, type RepoLive } from '@software-factory/contract'
import {
  behindWords,
  cameOutShown,
  headFacts,
  stoppedFacts,
  nearestProducts,
  productAt,
  productChats,
  productDocuments,
  productPoints,
  stoppedOf,
  switchActs,
  goOnFor,
  chatTargetOf,
} from '../src/lib/product.ts'

const facts: ProductHeadFacts = {
  broken: false,
  stopped: { all: false, whole: false },
  atWork: 0,
  queued: 0,
  limit: null,
  own: null,
  mergeMinutes: null,
  lastShip: null,
}
const say = (patch: Partial<ProductHeadFacts>) => productSentence({ ...facts, ...patch }, (at) => at.slice(0, 10))

test('the sentence says the fault first, then what moves and what holds it, then since when it is quiet', () => {
  expect(say({ broken: true, atWork: 3 })).toBe('Something is broken here now.')
  expect(say({ atWork: null })).toBe('What moves here was not read.')
  expect(say({ atWork: 3, limit: 'the merge line of alpha', mergeMinutes: 18 })).toBe(
    '3 agents at work. The merge line of alpha holds it back, about 18 minutes each.',
  )
  expect(say({ atWork: 1, stopped: { all: true, whole: false } })).toBe('1 agent at work. Work is stopped here.')
  expect(say({ queued: 2, own: 'a date' })).toBe('Nothing at work. 2 changes queued, mostly because of: a date.')
  expect(say({ lastShip: '2026-11-10T12:00:00Z' })).toBe('Quiet since 2026-11-10.')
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
  expect(behindWords(live)).toBe('406 changes behind it.')
  expect(behindWords({ ...live, behind: 1, bumps: 2 })).toBe('1 change behind it, and 2 library updates.')
  expect(behindWords({ ...live, behind: 0 })).toBe('Nothing waits behind it.')
  expect(behindWords({ ...live, known: false, behind: null, problem: 'the ref does not answer' })).toBe(
    'Not known: the ref does not answer.',
  )
})

test('the line under the sentence says what shipped and what is queued, and a part not read says so', () => {
  const counts = { atWork: 1, proving: 0, queued: 3, canStart: 1, cannotYet: 2, shipped: 31, shippedWeek: 55 }
  expect(headFacts(counts)).toEqual(['31 shipped in 24 hours', '3 queued: 1 can start, 2 cannot yet'])
  expect(headFacts({ ...counts, queued: 0, shipped: 0 })).toEqual(['0 shipped in 24 hours', 'Nothing is queued'])
  expect(headFacts({ ...counts, queued: null, shipped: null })).toEqual([
    'What shipped was not read',
    'What is queued was not read',
  ])
})

test('pictures come first, and without one the newest stand as rows', () => {
  const line = (issue: string, picture: boolean) => ({ issue, picture }) as ProductShip
  const shown = cameOutShown([line('issue_1', false), line('issue_2', true)])
  expect([shown.pictures.map((one) => one.issue), shown.rows]).toEqual([['issue_2'], []])
  expect(cameOutShown([line('issue_1', false)]).rows.map((one) => one.issue)).toEqual(['issue_1'])
})

test('an hour of the day ends where the next begins, the running one at the read', () => {
  const points = productPoints({
    from: '2026-11-16T10:00:00Z',
    at: '2026-11-16T11:30:00Z',
    hours: { shipped: [2, 1], atWork: [1, 0.5], queued: [0, 4] },
  })
  expect(points.map((point) => [point.to.toISOString(), point.shipped, point.queued])).toEqual([
    ['2026-11-16T11:00:00.000Z', 2, 0],
    ['2026-11-16T11:30:00.000Z', 1, 4],
  ])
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
  // a document filed under two plans stands once, and the newest four are the ones shown
  const documents = (...days: number[]) => ({
    documents: days.map((day) => ({ id: String(day), at: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z` })),
  })
  const shown = productDocuments({
    current: [documents(25, 10, 9, 8, 7), documents(20, 10)],
    past: { count: 11 },
  } as never)
  expect([shown.documents.map((one) => one.id), shown.total]).toEqual([['25', '20', '10', '9'], 17])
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

test("a renamed product's chats stand under its key", () => {
  const on = [{ product: 'planning-poker', name: 'free-planning-poker', repos: ['free-planning-poker'] }] as Parameters<
    typeof chatTargetOf
  >[0]
  expect(chatTargetOf(on, 'planning-poker')).toEqual({ slug: 'planning-poker', on: true })
  expect(chatTargetOf(on, 'iris')).toEqual({ slug: 'iris', on: false })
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

test('an index not read is never "nothing is stopped"', () => {
  expect(stoppedFacts(['argo'], { projects: undefined, isError: false })).toEqual(['Reading whether work is stopped'])
  expect(stoppedFacts(['argo'], { projects: undefined, isError: true })).toEqual([
    'Stop state not read. Reload the page to try again.',
  ])
  expect(stoppedFacts(['argo'], { projects: [], isError: false })).toEqual([])
})
