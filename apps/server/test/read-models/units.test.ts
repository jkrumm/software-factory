import { expect, test } from 'bun:test'
import type { DoThis, StoredSignal } from '@software-factory/contract'
import type { ScopedSetting } from '../../src/read/set-by-you.ts'
import { nextOf, windowsOf } from '../../src/read/needs-next.ts'
import type { LaterPlanFacts } from '../../src/read/later-plans.ts'
import { horizonSection } from '../../src/read/packet-queue-manager.ts'
import { isWorkRepo, needsModel, REDACTED_SUMMARY, REDACTED_TITLE, type ScopedNeed } from '../../src/read/needs.ts'
import { REDACTED_DO_THIS } from '../../src/read/do-this.ts'
import { redactSignals } from '../../src/read/signals.ts'
import { per, percentile, windowOf } from '../../src/read/stats.ts'
import { plain } from '../../src/read/words.ts'

/** The pure parts of the read models: percentiles, the window of days, plain words, the work-repo redaction. */

test('percentile: linear between ranks, null for none, one value is every percentile', () => {
  expect(percentile([], 0.5)).toBeNull()
  expect(percentile([7], 0.9)).toBe(7)
  expect(percentile([4, 1, 3, 2], 0.5)).toBe(2.5)
  expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3)
  expect(percentile([1, 2, 3, 4, 5], 0.9)).toBeCloseTo(4.6)
  expect(percentile([1, 2, 3], 2)).toBe(3)
  expect(percentile([1, 2, 3], -1)).toBe(1)
})

test('windowOf ends at now and reaches back whole days; per is null for nothing to divide by', () => {
  const now = new Date('2026-11-07T12:00:00Z')
  const w = windowOf(now, 7)
  expect(w.to).toBe(now)
  expect(w.from.toISOString()).toBe('2026-10-31T12:00:00.000Z')
  expect(per(3, 0)).toBeNull()
  expect(per(3, 4)).toBe(0.75)
})

test('plain words: ids become nouns, whitespace folds, a long text is cut at a word', () => {
  expect(plain('Fix issue_286 after decision_01j9abc answers\n  and errand_3')).toBe(
    'Fix an Issue after a Decision answers and an Errand',
  )
  expect(plain('no ids here')).toBe('no ids here')
  const long = plain('word '.repeat(100), 40)
  expect(long.length).toBeLessThanOrEqual(40)
  expect(long.endsWith('…')).toBe(true)
})

test('a work repo is one that no project with its own project.yaml owns; an unknown repo is work too', () => {
  const open = [{ name: 'app', repo: '/src/app' }]
  expect(isWorkRepo('app', open)).toBe(false)
  expect(isWorkRepo('/src/app', open)).toBe(false)
  expect(isWorkRepo('/src/app/.claude/worktrees/x', open)).toBe(false)
  expect(isWorkRepo('/src/app-two', open)).toBe(true)
  expect(isWorkRepo('work-app', open)).toBe(true)
  expect(isWorkRepo(null, open)).toBe(false)
})

const DO_THIS: DoThis = {
  steps: ['Open it.'],
  machine: 'console',
  where: 'In the Console',
  command: null,
  ends: null,
}

const need = (id: string, work: boolean, kind: ScopedNeed['kind'] = 'decision'): ScopedNeed => ({
  plan: null,
  product: null,
  productWork: work,
  kind,
  id,
  issue: 'issue_1',
  repo: work ? 'work-app' : 'app',
  title: `title of ${id}`,
  summary: `summary of ${id}`,
  since: '2026-11-07T10:00:00.000Z',
  ageMs: 7_200_000,
  stale: false,
  defaultAt: null,
  judge: null,
  link: { type: 'decision', id },
  artifact: null,
  origin: null,
  source: null,
  command: null,
  host: null,
  sourceLink: null,
  unrouted: null,
  tried: null,
  screenWait: null,
  need: null,
  joined: 0,
  joinedIssues: [],
  wait: null,
  holds: { issues: [], rows: 0, wentAhead: { issues: [], rows: 0 } },
  seat: null,
  doThis: DO_THIS,
  work,
})

test('next of needs: open referrals to planning are its last lines, two and a count, without their words for the read token', () => {
  const asks = ['1', '2', '3'].map((n) => ({
    referral: `referral_${n}`,
    from: 'queue-manager',
    about: `product-${n}`,
    ask: 'plan rows',
    by: '2026-12-16T23:59:59.999Z',
  }))
  const next = (redact: boolean) =>
    nextOf({ items: [], planning: null, asks, redact }).map((line) => [line.kind, line.ref, line.words])
  expect(next(false)).toEqual([
    ['planning', 'referral_1', 'queue-manager asks planning: plan rows (product-1), by 16 Dec'],
    ['planning', 'referral_2', 'queue-manager asks planning: plan rows (product-2), by 16 Dec; 1 more'],
  ])
  expect(next(true).map(([, , words]) => words)).toEqual([
    'queue-manager asks planning, by 16 Dec',
    'queue-manager asks planning, by 16 Dec; 1 more',
  ])
})

test('next of needs: an opened window of a later plan is a planning line, at most two', () => {
  const window = (product: string) => ({
    product,
    health: 'window' as const,
    why: "Next year's window opened: promote it, move the window or leave it",
    start: `factory plan promote ${product}/next-year`,
  })
  const toPlan = [
    { product: 'z', health: 'later' as const, why: 'next: x', start: 'factory plan promote z/x' },
    ...['a', 'b', 'c'].map(window),
  ]
  const lines = nextOf({ items: [], planning: null, windows: windowsOf({ toPlan }) })
  expect(lines.map((line) => [line.kind, line.ref])).toEqual([
    ['planning', 'a'],
    ['planning', 'b'],
  ])
  expect(lines[0]?.words).toBe(
    "a: Next year's window opened: promote it, move the window or leave it, factory plan promote a/next-year",
  )
})

test('next of needs: opened windows never push his last act off the list', () => {
  const asks = ['1', '2'].map((n) => ({
    referral: `referral_${n}`,
    from: 'queue-manager',
    about: 'p',
    ask: 'plan rows',
    by: '2026-12-16T23:59:59.999Z',
  }))
  const windows = ['a', 'b'].map((product) => ({ product, words: product }))
  const planning = { product: 'dry', words: 'dry' }
  const items = [{ ...need('a', false, 'errand'), redacted: false }]
  const lines = nextOf({ items, planning, asks, windows })
  expect(lines.map((line) => line.ref)).toEqual(['a', 'referral_1', 'referral_2', 'dry', 'a'])
})

test('the Queue Manager horizon section names a later plan and no longer lists its product as dry', () => {
  const figure = { days: 0, supply: 0, ready: 0, workBlocked: 0, shipped7d: 0, criticalPathDays: 0, why: 'no plan' }
  const later: LaterPlanFacts = {
    plan: 'weatherorb/return',
    product: 'weatherorb',
    now: { state: 'later', holder: 'you', since: null, until: null, sentence: 'Later, until you take it up.' },
    name: 'Return',
    about: ['weatherorb'],
    outcome: null,
    window: null,
    when: null,
    after: [],
    releasedBy: 'owner',
    rows: 3,
  }
  const text = horizonSection(
    {
      at: '2026-12-06T12:00:00.000Z',
      queueRead: true,
      all: figure,
      products: [
        { product: 'weatherorb', ...figure },
        { product: 'bare', ...figure },
      ],
    },
    [later],
  ).join('\n')
  expect(text).toContain('- later: weatherorb (Return, promote with factory plan promote weatherorb/return)')
  expect(text).toContain('- no plan: bare')
  expect(text).not.toContain('no plan: weatherorb')
})

test('needsModel under the read token: work-repo words are replaced, ids, kinds and times stay, counts are per kind', () => {
  const at = new Date('2026-11-07T12:00:00Z')
  const items = [need('a', true), need('b', false), need('c', true, 'errand')]
  const load = {
    days: 7,
    ownerActs: { per100: null, acts: 0, shipped: 0, neededHim: null },
    errandsReached: { perDay: 0, errands: 0 },
  }
  const counted = items.map(() => ({ product: null, work: false }))
  const listed = {
    at,
    load,
    items,
    defaulted: [],
    setByYou: [],
    planning: null,
    matters: counted,
    resting: new Set<string>(),
  }
  const owner = needsModel(listed, { redact: false })
  expect(owner.items.map((item) => item.title)).toEqual(['title of a', 'title of b', 'title of c'])
  expect(owner.items.every((item) => !item.redacted)).toBe(true)

  const read = needsModel(listed, { redact: true })
  expect(read.items.map((item) => [item.id, item.title, item.redacted])).toEqual([
    ['a', REDACTED_TITLE, true],
    ['b', 'title of b', false],
    ['c', REDACTED_TITLE, true],
  ])
  expect(read.items[0]?.summary).toBe(REDACTED_SUMMARY)
  expect(read.items[0]).toMatchObject({
    id: 'a',
    issue: 'issue_1',
    repo: 'work-app',
    since: '2026-11-07T10:00:00.000Z',
  })
  expect(read.items[0]).not.toHaveProperty('work')
  // the steps, machine, command and dates of a work-repo item are replaced too, the others stay
  expect(read.items.map((item) => item.doThis)).toEqual([REDACTED_DO_THIS, DO_THIS, REDACTED_DO_THIS])
  expect(owner.items.every((item) => item.doThis === DO_THIS)).toBe(true)
  expect(read.counts).toEqual({
    decision: 2,
    review: 0,
    comment: 0,
    gate: 0,
    errand: 1,
    held_signal: 0,
    long_wait: 0,
    yours: 3,
    intake: 0,
  })
})

test('needsModel: intake is counted apart, and under the read token a work switch is left out and a work pause redacted', () => {
  const at = new Date('2026-11-07T12:00:00Z')
  const setting = (id: string, kind: 'switch' | 'pause', work: boolean): ScopedSetting => ({
    kind,
    id,
    repo: work ? 'work-app' : 'app',
    issue: kind === 'pause' ? id : null,
    state: kind === 'switch' ? 'drain' : null,
    title: `title of ${id}`,
    summary: `summary of ${id}`,
    since: '2026-11-07T10:00:00.000Z',
    until: null,
    doThis: DO_THIS,
    work,
  })
  const needs = {
    at,
    load: {
      days: 7,
      ownerActs: { per100: null, acts: 0, shipped: 0, neededHim: null },
      errandsReached: { perDay: 0, errands: 0 },
    },
    items: [need('a', false), need('s', false, 'held_signal'), need('w', false, 'long_wait')],
    setByYou: [
      setting('switch:app', 'switch', false),
      setting('switch:work-app', 'switch', true),
      setting('issue_2', 'pause', true),
    ],
    defaulted: [],
    planning: null,
    matters: [{ product: null, work: false }],
    resting: new Set<string>(),
  }
  const owner = needsModel(needs, { redact: false })
  expect(owner.counts).toMatchObject({ yours: 1, intake: 2 })
  expect(owner.setByYou.map((s) => s.id)).toEqual(['switch:app', 'switch:work-app', 'issue_2'])
  const read = needsModel(needs, { redact: true })
  expect(read.setByYou.map((s) => [s.id, s.title, s.redacted])).toEqual([
    ['switch:app', 'title of switch:app', false],
    ['issue_2', REDACTED_TITLE, true],
  ])
  expect(read.setByYou[0]).not.toHaveProperty('work')
  expect(read.setByYou.map((s) => s.doThis)).toEqual([DO_THIS, REDACTED_DO_THIS])
})

test('redactSignals keeps ids, kinds, times and states and drops every word, the owner’s signals too', () => {
  const signal = (trust: StoredSignal['trust']): StoredSignal => ({
    id: `signal_${trust}`,
    source: 'cli',
    kind: 'request',
    origin: 'you',
    trust,
    repo: 'app',
    title: 'a title',
    text: 'the text',
    link: 'https://example.com/x',
    receivedAt: '2026-11-07T10:00:00.000Z',
    state: 'filed',
    issue: null,
    dismissedReason: null,
    dismissedBy: null,
    screenNote: null,
    redacted: false,
  })
  const out = redactSignals([signal('owner'), signal('agent'), signal('outside'), signal('machine')])
  expect(out.map((s) => [s.trust, s.title, s.text, s.link, s.repo, s.redacted])).toEqual(
    ['owner', 'agent', 'outside', 'machine'].map((trust) => [trust, REDACTED_TITLE, '', null, null, true]),
  )
  expect(out.map((s) => s.id)).toEqual(['signal_owner', 'signal_agent', 'signal_outside', 'signal_machine'])
})
