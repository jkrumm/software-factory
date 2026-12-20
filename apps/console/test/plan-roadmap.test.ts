import { expect, test } from 'bun:test'
import type { PlanRoadmapEntry, PlanRoadmapModel } from '@software-factory/contract'
import {
  AXIS_DAYS,
  axisOf,
  busiestClose,
  builtLabel,
  builtPercent,
  clusterMarks,
  doneLine,
  endWords,
  estimateBar,
  foldedLine,
  groupByProduct,
  markWords,
  marksOnAxis,
  percentOf,
  phaseWords,
  shippedDays,
  shippedValues,
  shownPlans,
  stateTone,
} from '../src/lib/plan-roadmap.ts'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const axis = axisOf(NOW)

const entry = (over: Partial<PlanRoadmapEntry> = {}): PlanRoadmapEntry => ({
  plan: 'app/launch',
  product: 'app',
  title: 'Launch',
  name: 'Launch',
  about: [],
  unknownAbout: [],
  outcome: null,
  phase: 'building',
  built: 2,
  buildTotal: 4,
  proofDate: null,
  measures: [],
  shelved: false,
  state: 'building',
  rows: { done: 2, inWork: 1, waiting: 1, held: 0, total: 4 },
  chunks: [],
  closed: Array.from({ length: 14 }, (_, back) => ({
    day: new Date(Date.parse('2026-11-26T00:00:00Z') + back * 86_400_000).toISOString().slice(0, 10),
    rows: back === 13 ? 3 : 0,
  })),
  estimateDays: null,
  pending: null,
  marks: [],
  ...over,
})

test('the axis runs 9 days back to 13 days ahead, 23 day columns, and today stands inside it', () => {
  expect((axis.end - axis.start) / 86_400_000).toBe(AXIS_DAYS)
  expect(AXIS_DAYS).toBe(23)
  expect(percentOf(axis, axis.start)).toBe(0)
  expect(percentOf(axis, axis.end)).toBe(100)
  expect(percentOf(axis, NOW)).toBeCloseTo(((9 + 0.5) / 23) * 100, 5)
})

test('the shipped days are the ten up to today, today last', () => {
  const days = shippedDays(entry(), axis)
  expect(days).toHaveLength(10)
  expect(days.at(-1)).toEqual({ day: '2026-12-09', rows: 3 })
  expect(days[0]?.day).toBe('2026-11-30')
})

test('a lone close is drawn at least 15 percent of the busiest day, a zero stays zero', () => {
  expect(shippedValues([{ rows: 0 }, { rows: 1 }, { rows: 8 }], 8)).toEqual([0, 1.2, 8])
  const model = {
    at: '',
    doneRecently: 0,
    entries: [entry(), entry({ closed: [{ day: '2026-12-09', rows: 6 }] })],
    folded: { count: 0, items: [], next: null, plans: [] },
  }
  expect(busiestClose(model, axis)).toBe(6)
  // a busy day before the axis starts sets no scale
  const early = {
    ...model,
    entries: [
      entry({
        closed: [
          { day: '2026-11-26', rows: 9 },
          { day: '2026-12-09', rows: 1 },
        ],
      }),
    ],
  }
  expect(busiestClose(early, axis)).toBe(1)
})

test('the estimate starts now and is cut at the last day', () => {
  expect(estimateBar(entry(), axis)).toBeNull()
  const near = estimateBar(entry({ estimateDays: 3 }), axis)
  expect(near?.cut).toBe(false)
  expect(near?.span).toBeCloseTo((3 / 23) * 100, 5)
  const far = estimateBar(entry({ estimateDays: 40 }), axis)
  expect(far?.cut).toBe(true)
  expect((far?.from ?? 0) + (far?.span ?? 0)).toBeCloseTo(100, 5)
})

test('marks inside the axis are drawn, those without a date or beyond it are counted', () => {
  const mark = (at: string | null, kind: 'owner' | 'date' = 'owner') => ({
    kind,
    row: 'a-b-c',
    title: 'Ship it',
    at,
    days: null,
    ref: null,
    default: null,
  })
  const { shown, off } = marksOnAxis(
    entry({
      marks: [
        mark('2026-12-14T09:00:00Z'),
        mark(null),
        mark('2027-02-01T00:00:00Z', 'date'),
        mark('2026-12-01T00:00:00Z', 'date'),
      ],
    }),
    axis,
  )
  expect(shown.map((one) => one.mark.at)).toEqual(['2026-12-14T09:00:00Z', '2026-12-01T00:00:00Z'])
  expect(off).toHaveLength(2)
})

test('marks of one kind that would overlap are one with their number', () => {
  const one = (at: number, kind: 'owner' | 'date', words: string) => ({
    mark: { kind, row: words, title: words, at: null, days: null, ref: null, default: null },
    at,
    words,
  })
  const clusters = clusterMarks([
    one(52, 'date', 'b'),
    one(50, 'date', 'a'),
    one(53, 'owner', 'c'),
    one(80, 'date', 'd'),
  ])
  expect(clusters.map((c) => [c.kind, c.at, c.count, c.words])).toEqual([
    ['date', 50, 2, 'a; b'],
    ['owner', 53, 1, 'c'],
    ['date', 80, 1, 'd'],
  ])
})

test('a mark names its row, what it is and its date', () => {
  const base = { row: 'a-b-c', title: 'Publish', days: null, ref: null, default: 'yes' }
  expect(markWords({ ...base, kind: 'owner', at: '2026-12-14T09:00:00Z' })).toContain('Publish: waits on you until')
  expect(markWords({ ...base, kind: 'owner', at: '2026-12-14T09:00:00Z' })).toContain('default "yes"')
  expect(markWords({ ...base, kind: 'date', at: null, days: 7 })).toBe('Publish: 7 days after its blocker closes')
})

test('products group in the order of their first plan, and only paused and waits on you are warn', () => {
  const groups = groupByProduct([
    entry({ plan: 'a/x', product: 'a' }),
    entry({ plan: 'b/y', product: 'b' }),
    entry({ plan: 'a/z', product: 'a' }),
  ])
  expect(groups.map((g) => [g.product, g.entries.length])).toEqual([
    ['a', 2],
    ['b', 1],
  ])
  expect(['building', 'next', 'runs_dry', 'waiting_for_date', 'done'].map((s) => stateTone(s as never))).toEqual(
    Array(5).fill('neutral'),
  )
  expect(stateTone('paused')).toBe('warn')
  expect(stateTone('waits_on_you')).toBe('warn')
})

test('the folded line names the count and the next read, or is absent', () => {
  const none: PlanRoadmapModel['folded'] = { count: 0, items: [], next: null, plans: [] }
  expect(foldedLine(none)).toBeNull()
  expect(foldedLine({ count: 2, items: [], next: '2026-12-14T09:00:00Z', plans: ['a/x', 'b/y'] })).toMatch(
    /^2 plans wait for a date, the next read is on /,
  )
  expect(foldedLine({ count: 1, items: [], next: null, plans: ['a/x'] })).toBe('1 plan waits for a date')
})

test('a phase reads as a word, and a proving plan with a proof date says until when', () => {
  expect(phaseWords(entry())).toBe('Building')
  expect(phaseWords(entry({ phase: 'paused' }))).toBe('Paused by you')
  expect(phaseWords(entry({ phase: 'proving' }))).toBe('Proving')
  expect(phaseWords(entry({ phase: 'proving', proofDate: '2026-12-26T00:00:00Z' }))).toMatch(/^Proving until .*26/)
})

test('built counts the build rows only', () => {
  const plan = entry({ built: 5, buildTotal: 8, rows: { done: 6, inWork: 0, waiting: 1, held: 0, total: 9 } })
  expect(builtLabel(plan)).toBe('5/8')
  expect(builtPercent(plan)).toBe(63)
  expect(builtPercent(entry({ built: 0, buildTotal: 0 }))).toBe(0)
})

test('a plan ends on its proof date while proving, else when its estimate runs out, else with a dash', () => {
  const proof = endWords(entry({ phase: 'proving', proofDate: '2026-12-26T00:00:00Z' }), NOW)
  expect(proof).toBe(
    phaseWords(entry({ phase: 'proving', proofDate: '2026-12-26T00:00:00Z' })).replace('Proving until ', ''),
  )
  const later = endWords(entry({ estimateDays: 3 }), NOW)
  expect(later).toBe(endWords(entry({ phase: 'proving', proofDate: '2026-12-12T12:00:00Z' }), NOW))
  expect(endWords(entry({ estimateDays: 0 }), NOW)).toBe('–')
  expect(endWords(entry({ estimateDays: null }), NOW)).toBe('–')
  // a proving plan with no proof date falls back to its estimate
  expect(endWords(entry({ phase: 'proving', estimateDays: 3 }), NOW)).toBe(endWords(entry({ estimateDays: 3 }), NOW))
  expect(endWords(entry({ phase: 'proving', estimateDays: null }), NOW)).toBe('–')
})

test('the done line is absent for none and counts the plans of the last 14 days', () => {
  expect(doneLine(0)).toBeNull()
  expect(doneLine(1)).toBe('1 plan done in the last 14 days')
  expect(doneLine(3)).toBe('3 plans done in the last 14 days')
})

// the read lists open plans only; the filter is a guard, so a done entry that slips in is not drawn
test('the card lists the plans whose phase is not done', () => {
  const model = {
    at: '',
    doneRecently: 0,
    entries: [entry(), entry({ plan: 'app/old', phase: 'done' }), entry({ plan: 'app/hold', phase: 'paused' })],
    folded: { count: 0, items: [], next: null, plans: [] },
  }
  expect(shownPlans(model).map((one) => one.plan)).toEqual(['app/launch', 'app/hold'])
})
