import { expect, test } from 'bun:test'
import { PRODUCT_HEALTH, type ProductHealthKind, type RoadmapProduct } from '@software-factory/contract'
import {
  busiestDay,
  foldedLine,
  healthTone,
  holdsLines,
  horizonMark,
  OPEN_ROWS_SHOWN,
  openProducts,
  planLines,
  reposLine,
  stripSegments,
  toggledOpen,
  weekBars,
  weekCells,
  weekWords,
  workSearch,
} from '../src/lib/roadmap-page.ts'
import { pulseSearch } from '../src/lib/filters.ts'
import { peekOf, peekPage, peekSearch } from '../src/lib/peek.ts'

const plan = (done: number, strip: Partial<RoadmapProduct['plan']['strip']> = {}) => {
  const full = { done: 0, inWork: 0, ready: 0, waitingFactory: 0, onYou: 0, held: 0, ...strip }
  const open = full.inWork + full.ready + full.waitingFactory + full.onYou + full.held
  return { done, total: done + open, label: `${done}/${done + open}`, strip: full }
}

const product = (over: Partial<RoadmapProduct> = {}): RoadmapProduct => ({
  name: 'argo',
  repos: ['argo'],
  homeProjects: ['argo'],
  plan: plan(1),
  horizon: { days: 1, supply: 1, shipped7d: 1, offScale: false },
  week: [],
  shipped7d: 89,
  planned7d: 31,
  plannedShare: 0.35,
  health: 'onTrack',
  root: null,
  next: null,
  ...over,
})

const target = { home: 2, away: 3, scaleDays: 5 }

test('the strip fills the track in the order rows move, a lone thin part still seen', () => {
  const segments = stripSegments(plan(400, { inWork: 1, ready: 7, waitingFactory: 96, held: 3 }))
  expect(segments.map((s) => s.key)).toEqual(['done', 'inWork', 'ready', 'waitingFactory', 'held'])
  expect(segments.reduce((sum, s) => sum + s.width, 0)).toBeCloseTo(100, 6)
  expect(Math.min(...segments.map((s) => s.width))).toBeGreaterThanOrEqual(2)
  for (const [at, s] of segments.entries()) {
    const before = segments.slice(0, at).reduce((sum, other) => sum + other.width, 0)
    expect(s.x).toBeCloseTo(before, 6)
  }
})

test('done counts the rows that left the plan file, as the label does', () => {
  const [done, ready] = stripSegments({ ...plan(0, { ready: 1 }), done: 3, total: 4, label: '3/4' })
  expect(done?.width).toBeCloseTo(75, 6)
  expect(ready?.width).toBeCloseTo(25, 6)
})

test('the bullet sits on 0 to 5 days; past it the bar is full with a caret', () => {
  const near = horizonMark({ days: 1, supply: 1, shipped7d: 1, offScale: false }, target)
  expect(near).toMatchObject({ bar: 20, target: 40, bands: [20, 40], offScale: false, words: '1 d' })
  const far = horizonMark({ days: 36, supply: 36, shipped7d: 1, offScale: true }, target)
  expect(far).toMatchObject({ bar: 100, offScale: true, words: '36 d' })
  expect(horizonMark({ days: null, supply: 0, shipped7d: 0, offScale: false }, target)).toMatchObject({
    bar: 0,
    words: '—',
  })
})

test('warn goes to exactly the two words that are the owner’s', () => {
  const warned = (Object.keys(PRODUCT_HEALTH) as ProductHealthKind[]).filter((kind) => healthTone(kind) === 'warn')
  expect(warned.map((kind) => PRODUCT_HEALTH[kind].word)).toEqual(['paused by you', 'blocked on you'])
})

test('a folded group is one line, in who and what shipped', () => {
  const folded = { count: 6, names: ['finances', 'iris', 'home', 'x', 'y', 'z'], shipped7d: 105, plannedShare: 0 }
  expect(foldedLine({ ...folded, planned7d: 0 }, true)).toEqual([
    '6 more with no open row: finances, iris, home …',
    '105 shipped in 7 d, all upkeep',
  ])
  expect(foldedLine({ ...folded, planned7d: 21 }, true)[1]).toBe('105 shipped in 7 d, 21 of them planned')
  expect(foldedLine({ count: 1, names: ['vps'], shipped7d: 0, planned7d: 0, plannedShare: null }, false)).toEqual([
    '1 with no open row: vps',
    'nothing shipped in 7 d',
  ])
})

test('the week shares the board’s busiest day, a lone ship still seen', () => {
  const week = [
    { day: '2026-12-01', planned: 20, upkeep: 60 },
    { day: '2026-12-02', planned: 1, upkeep: 0 },
  ]
  expect(weekBars(week, 80)).toEqual([
    { day: '2026-12-01', planned: 25, upkeep: 75 },
    { day: '2026-12-02', planned: 8, upkeep: 0 },
  ])
  expect(busiestDay({ groups: [{ group: 'g', folded: null, products: [product({ week })] }] } as never)).toBe(80)
  expect(weekWords(product())).toBe('89 · 31 planned')
})

test('what holds a product says the wait, then what starts next or why nothing does', () => {
  const root = {
    kind: 'machine',
    ref: 'issue_1',
    title: 'Shell',
    ageMs: 1,
    holdsRows: 2,
    holdsIssues: 0,
    words: 'Shell, holds 2 rows',
  } as const
  expect(holdsLines(product({ root, next: { key: 'argo:shell', title: 'Shell', state: 'ready' } }))).toEqual({
    wait: 'Behind: Shell, holds 2 rows',
    next: 'Next: that same row',
  })
  expect(holdsLines(product({ plan: plan(1, { waitingFactory: 2 }) }))).toEqual({
    wait: null,
    next: 'No row is ready or in work',
  })
})

test('a row opens Work for the projects that hold its plan', () => {
  expect(workSearch(product({ homeProjects: ['a', 'b'] }))).toEqual({ project: 'a,b' })
  expect(workSearch(product({ homeProjects: [] }))).toEqual({ project: 'argo' })
  expect(reposLine(product({ repos: ['argo'] }))).toBeNull()
  expect(reposLine(product({ repos: ['argo', 'a', 'b', 'c'] }))).toBe('a +2')
})

test('the opened rows follow the address: a click adds a product, a second takes it out', () => {
  expect(openProducts(undefined)).toEqual([])
  expect(openProducts(7)).toEqual([])
  const one = toggledOpen(undefined, 'free-planning-poker')
  const two = toggledOpen(one, 'brain')
  expect(openProducts(two)).toEqual(['free-planning-poker', 'brain'])
  expect(toggledOpen(two, 'free-planning-poker')).toBe('brain')
  expect(toggledOpen('brain', 'brain')).toBeUndefined()
  // the route keeps the key, so a reload restores it
  const parsed = pulseSearch['~standard'].validate({ open: two })
  expect(parsed).toMatchObject({ value: { open: two } })
})

test('on a tablet the same row is a peek of its plans, whose full page is Work', () => {
  const peek = { kind: 'plan', id: 'basalt-ui,basalt-server' } as const
  expect(peekOf(peekSearch(peek))).toEqual(peek)
  expect(peekPage(peek)).toMatchObject({ to: '/work', search: { project: peek.id } })
})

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

test('the week grid’s cells sum to each product’s planned count', () => {
  const week = (counts: number[]) => counts.map((planned, at) => ({ day: `2026-12-0${at + 1}`, planned, upkeep: 3 }))
  const products = [
    product({ name: 'argo', week: week([2, 0, 5]), planned7d: 7 }),
    product({ name: 'brain', week: week([0, 1, 0]), planned7d: 1 }),
  ]
  const cells = weekCells({ groups: [{ group: 'g', folded: null, products }] } as never)
  expect(cells).toHaveLength(6)
  for (const one of products) {
    const sum = cells.filter((cell) => cell.product === one.name).reduce((total, cell) => total + cell.planned, 0)
    expect(sum).toBe(one.planned7d)
  }
})
