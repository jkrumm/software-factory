import { expect, test } from 'bun:test'
import { type FlowModel, workCountsOf } from '@software-factory/contract'
import {
  cardsOf,
  countsOf,
  defaultSort,
  listOf,
  listStateOf,
  type Origin,
  openSplits,
  originsOf,
  originWord,
  projectsOf,
  countWords,
  numberOf,
  singleProject,
  sortedCards,
  startSort,
} from '../src/lib/flow.ts'
import { reasonsOf } from '../src/lib/standing.ts'

const SINCE = '2026-11-08T10:00:00.000Z'
const issue = (id: string, repo: string, origin: Origin, extra: Record<string, unknown> = {}) => ({
  id,
  repo,
  title: `Title ${id}`,
  origin,
  kind: 'feature' as const,
  since: SINCE,
  waitReason: null,
  queue: null,
  seat: null,
  ...extra,
})

const data = {
  at: SINCE,
  states: {
    settling: { count: 1, issues: [issue('issue_1', 'argo', 'feedback')] },
    queued: {
      count: 2,
      issues: [
        issue('issue_2', 'argo', 'you', {
          queue: { kind: 'chain', message: 'waits for another change', opensAt: null },
        }),
        issue('issue_3', 'chat', 'you'),
      ],
    },
    working: { count: 0, issues: [] },
    waiting: { count: 1, issues: [issue('issue_4', 'chat', 'github', { waitReason: 'decision' })] },
    watching: { count: 0, issues: [] },
  },
  closedRecently: [
    {
      id: 'issue_5',
      repo: 'harbor',
      title: 'Old',
      origin: 'factory',
      kind: 'incident',
      outcome: 'healed',
      closedAt: SINCE,
    },
  ],
  perProject: [
    { repo: 'chat', open: 2 },
    { repo: 'argo', open: 2 },
  ],
  queueStates: { global: 'run', projects: {} },
  trend: {
    at: Array.from({ length: 8 }, (_, i) => new Date(Date.parse(SINCE) - (7 - i) * 86_400_000).toISOString()),
    states: {
      settling: [0, 0, 0, 0, 0, 0, 1, 1],
      queued: [3, 3, 2, 2, 2, 2, 2, 2],
      working: [1, 2, 2, 3, 3, 2, 1, 2],
      waiting: [0, 0, 1, 1, 1, 1, 1, 1],
      watching: [0, 0, 0, 0, 0, 0, 0, 0],
    },
    shipped: [1, 0, 2, 0, 1, 1, 3],
    shippedBefore: 5,
  },
} as unknown as FlowModel

/** The model as the server sends it: `work` is the three counts of the open Issues. */
const withWork = (model: FlowModel): FlowModel => ({
  ...model,
  work: workCountsOf(
    (['settling', 'queued', 'working', 'waiting', 'watching'] as const).flatMap((state) =>
      model.states[state].issues.map((i) => ({ state, waitReason: i.waitReason, queueKind: i.queue?.kind ?? null })),
    ),
  ),
})

test('origins are words', () => {
  expect(originWord('you')).toBe('You')
  expect(originWord('github')).toBe('GitHub')
  expect(originWord('infrastructure')).toBe('Infrastructure')
  expect(originWord('feedback')).toBe('Feedback')
})

test('the reason line: wait reason, queue message only when present; a closed card carries the outcome as its state', () => {
  const cards = cardsOf(data)
  expect(cards.inWork[0]?.reason).toBe('On you')
  expect(cards.notStarted.map((card) => card.reason).sort()).toEqual([
    'Cannot run here',
    'The accounts',
    'waits for another change',
  ])
  expect(cards.closed[0]).toMatchObject({ reason: null, state: 'healed', since: SINCE })
})

test('filters narrow every state; an unknown value gives none', () => {
  expect(countsOf(cardsOf(data, { project: 'chat' }))).toMatchObject({ notStarted: 1, inWork: 1, closed: 0 })
  expect(countsOf(cardsOf(data, { origin: 'you' }))).toMatchObject({ notStarted: 2, inWork: 0, closed: 0 })
  expect(countsOf(cardsOf(data, { project: 'chat', origin: 'you' }))).toMatchObject({ notStarted: 1, inWork: 0 })
  const none = countsOf(cardsOf(data, { project: 'nope' }))
  expect(Object.values(none).every((n) => n === 0)).toBe(true)
})

test('options come from the data, sorted', () => {
  expect(projectsOf(data)).toEqual(['argo', 'chat', 'harbor'])
  expect(originsOf(data)).toEqual(['you', 'github', 'feedback', 'factory'])
})

test('a state value names a list or is dropped; the names of an old link read as the count that replaced them', () => {
  expect(listStateOf('notStarted')).toBe('notStarted')
  expect(listStateOf('inWork')).toBe('inWork')
  expect(listStateOf('closed')).toBe('closed')
  expect(listStateOf('running')).toBe('inWork')
  // the five words are gone: a link that carries one opens the whole list
  for (const word of ['paused', 'ready', 'held']) expect(listStateOf(word)).toBeUndefined()
  expect(listStateOf('working')).toBe('inWork')
  expect(listStateOf('waiting')).toBe('inWork')
  expect(listStateOf('queued')).toBe('notStarted')
  expect(listStateOf('settling')).toBe('notStarted')
  expect(listStateOf('watching')).toBe('checking')
  expect(listStateOf('nope')).toBeUndefined()
  expect(listStateOf(undefined)).toBeUndefined()
})

test('a state leaves the cards alone and picks what the list shows: one count, or what closed lately', () => {
  expect(countsOf(cardsOf(data, { state: 'inWork' }))).toEqual(countsOf(cardsOf(data)))
  const cards = cardsOf(data)
  expect(listOf(cards, 'inWork').map((c) => c.number)).toEqual([4])
  expect(listOf(cards, 'notStarted').map((c) => c.number)).toEqual([1, 2, 3])
  expect(listOf(cards, 'checking')).toEqual([])
  expect(listOf(cards, 'closed').map((c) => c.number)).toEqual([5])
  // no state: every open Issue, then what closed lately
  expect(listOf(cards).map((c) => c.number)).toEqual([1, 2, 3, 4, 5])
})

test('the list sorts by the pressed column and keeps the order of ties', () => {
  const cards = listOf(cardsOf(data))
  expect(sortedCards(cards, startSort('number')).map((c) => c.number)).toEqual([5, 4, 3, 2, 1])
  expect(sortedCards(cards, { key: 'project', direction: 'asc' }).map((c) => c.repo)).toEqual([
    'argo',
    'argo',
    'chat',
    'chat',
    'harbor',
  ])
  // every card has the same `since`: a sort by it leaves the order alone, either way
  expect(sortedCards(cards, { key: 'since', direction: 'desc' }).map((c) => c.number)).toEqual([1, 2, 3, 4, 5])
  expect(sortedCards(cards, { key: 'title', direction: 'desc' }).map((c) => c.number)).toEqual([4, 3, 2, 1, 5])
  expect(defaultSort('inWork')).toEqual({ key: 'since', direction: 'asc' })
  expect(defaultSort('closed')).toEqual({ key: 'since', direction: 'desc' })
})

test('the list belongs to one project only when its rows do', () => {
  expect(singleProject(listOf(cardsOf(data, { project: 'chat' })))).toBe('chat')
  expect(singleProject(listOf(cardsOf(data)))).toBeNull()
  expect(singleProject([])).toBeNull()
})

test('the sidebar counts open Issues by the three counts, never a closed one', () => {
  // harbor has only a closed Issue: no entry, so its row shows no figure; argo's settling Issue is not started, as is its chained one
  const argo = openSplits(data, 'repo').argo
  expect(argo).toMatchObject({ running: 0, inWork: 0, notStarted: 2, checking: 0 })
  expect(argo?.reasons).toMatchObject({ 'on another Issue': 1, 'cannot run here': 1 })
  expect(openSplits(data, 'repo').chat).toMatchObject({ inWork: 1, notStarted: 1 })
  expect(openSplits(data, 'repo').harbor).toBeUndefined()
  expect(openSplits(data, 'origin').github).toMatchObject({ inWork: 1 })
})

test('Checking is its own word; the sidebar and the cards count alike', () => {
  const states = {
    ...data.states,
    working: { count: 2, issues: [issue('issue_6', 'argo', 'you'), issue('issue_7', 'harbor', 'you')] },
    watching: { count: 1, issues: [issue('issue_8', 'argo', 'you')] },
  }
  const model = withWork({ ...data, states })
  expect(model.work).toMatchObject({ running: 2, inWork: 3, notStarted: 3, checking: 1 })
  expect(openSplits(model, 'repo').argo).toMatchObject({ running: 1, inWork: 1, notStarted: 2, checking: 1 })
  // running is In work's own share, never one of its reasons
  expect(reasonsOf(model).inWork).toEqual([{ word: 'on you', count: 1 }])
  const splits = Object.values(openSplits(model, 'repo'))
  expect(splits.reduce((n, split) => n + split.running, 0)).toBe(model.work.running)
  expect(splits.reduce((n, split) => n + split.checking, 0)).toBe(model.work.checking)
})

test('a card has its number, kind and state (the state, or the outcome when closed)', () => {
  const cards = cardsOf(data)
  expect(numberOf('issue_12')).toBe(12)
  expect(cards.inWork[0]).toMatchObject({ number: 4, kind: 'feature', state: 'inWork' })
  expect(cards.notStarted.find((card) => card.number === 3)).toMatchObject({ state: 'notStarted' })
  expect(cards.notStarted.find((card) => card.number === 2)).toMatchObject({ state: 'notStarted' })
  expect(cards.closed[0]).toMatchObject({ number: 5, kind: 'incident', state: 'healed' })
})

test('counts in words, biggest first, null named', () => {
  expect(countWords(['decision', 'review', 'decision', null], 'unknown')).toBe('2 decision, 1 review, 1 unknown')
  expect(countWords(['claim_stall'], 'x')).toBe('1 claim stall')
  expect(countWords([], 'x')).toBe('')
})
