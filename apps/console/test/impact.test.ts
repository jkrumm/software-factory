import { describe, expect, test } from 'bun:test'
import type { SeenCounts, ShipSplitModel } from '@software-factory/contract'
import { actCommand, headOf, insightCard, quotaNote, shareWords, wentOf } from '../src/lib/impact.ts'

const counts = (more: Partial<SeenCounts>): SeenCounts => ({
  others: 0,
  him: 0,
  library: 0,
  agents: 0,
  nobody: 0,
  notSaid: 0,
  ...more,
})

describe('the sentence on top', () => {
  test('says one change in N of what a person can see', () => {
    expect(headOf(counts({ others: 10, him: 6, library: 4, agents: 80 }), 0, '7d').sentence).toBe(
      'A person can see about one change in five',
    )
  })

  test('says "at least" when a quarter has no word', () => {
    expect(headOf(counts({ others: 20, agents: 40, notSaid: 40 }), 0, '7d').sentence).toBe(
      'A person can see at least one change in five',
    )
  })

  test('counts under 30 changes, and says when nothing shipped', () => {
    expect(headOf(counts({ him: 3, agents: 7 }), 0, '7d').sentence).toBe('A person can see 3 of 10 changes')
    expect(headOf(counts({}), 0, '7d').sentence).toBe('Nothing shipped in this time')
    expect(shareWords(2, 29)).toBe('2 of 29')
    expect(shareWords(2, 40)).toBe('5 %')
  })
})

test('an act is a command whose words stay one shell argument', () => {
  const card = { id: 7, product: 'App', act: "Read the owner's page" }
  expect(actCommand(card, [{ product: 'app', name: 'App' }] as never)).toBe(
    "factory thread new --product app --id insight-7 --text 'Read the owner'\\''s page'",
  )
  expect(actCommand(card, undefined)).toBe("factory thread new --id insight-7 --text 'App: Read the owner'\\''s page'")
})

test('quota shares say when they are old or not read, and nothing while current or on their way', () => {
  const words = () => '14:10'
  const at = '2026-03-01T14:10:00Z'
  expect(quotaNote({ at: null, old: false, failed: false }, words)).toBeNull()
  expect(quotaNote({ at, old: false, failed: false }, words)).toBeNull()
  expect(quotaNote({ at, old: true, failed: false }, words)).toBe('quota shares read 14:10')
  expect(quotaNote({ at, old: false, failed: true }, words)).toBe('quota shares read 14:10')
  expect(quotaNote({ at: null, old: false, failed: true }, words)).toBe('quota shares not read')
})

test('the last four weeks stack the largest five and fold the rest', () => {
  const days = Array.from({ length: 28 }, (_, at) => `2026-03-${String(at + 1).padStart(2, '0')}`)
  const went = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((product, at) => ({
    product,
    project: product,
    plan: null,
    counts: days.map((_, day) => (day === 0 ? 10 - at : 0)),
  }))
  const out = wentOf({ days, went } as unknown as ShipSplitModel, 'product', null)
  expect(out.series.map((one) => one.name)).toEqual(['a', 'b', 'c', 'd', 'e', 'Everything else'])
  expect(out.series.at(-1)?.weeks).toEqual([9, 0, 0, 0])
  expect([out.total, out.rows.length, out.more]).toEqual([49, 7, 0])
})

test('a figure the claim says is not said again, and a done-twice card keeps the changes of its insight', () => {
  const one = {
    id: 1,
    rule: 'redone',
    product: 'App',
    claim: '2 of 10 changes of App had to be done twice, 20% against 5% elsewhere.',
    figure: { value: 0.2, unit: 'share' },
    window: '30 days',
    nextReading: '2026-03-01',
    done: null,
    pairs: [{ product: 'App' }],
  } as unknown as Parameters<typeof insightCard>[0]
  expect(insightCard(one).figure).toBeNull()
  expect(insightCard({ ...one, claim: 'Work on App is done twice.' }).figure).toBe('20 % done twice')
  expect(insightCard(one).pairs?.length).toBe(1)
  expect(insightCard({ ...one, pairs: [] }).pairs).toBeUndefined()
  const due = { ...one, claim: 'A figure of a decision is due.' }
  expect(insightCard({ ...due, figure: { value: 1, unit: 'figures' } }).figure).toBe('1 figure')
  expect(insightCard({ ...due, figure: { value: 2, unit: 'figures' } }).figure).toBe('2 figures')
  expect(insightCard({ ...due, claim: '12 shipped changes.', figure: { value: 2, unit: 'changes' } }).figure).toBe(
    '2 changes',
  )
})
