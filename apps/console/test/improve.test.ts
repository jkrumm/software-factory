import { expect, test } from 'bun:test'
import { KPI_CATALOG, KPI_KEYS, type Finder, type Kpi } from '@software-factory/contract'
import {
  changeTone,
  changeWords,
  chartTarget,
  drawsHistory,
  finderWords,
  judgmentsLineWords,
  missWords,
  overTheLine,
  shareWords,
  finderRow,
  comparisonWords,
  besideWords,
  distanceWords,
  formatKpi,
  historyLabels,
  historyXLabels,
  kpiChange,
  partWords,
  KPI_HINT,
  kpiFooter,
  frictionRanking,
  groupKpis,
  KPI_ORDER,
  lineTone,
  MEANING,
  partRows,
  sampleWords,
  subWords,
  targetStatus,
  targetTally,
  targetWords,
  windowOf,
  windowWords,
} from '../src/lib/improve.ts'
import { LANGUAGE } from '../src/lib/language.gen.ts'

const point = (value: number | null, n = 4) => ({ value, n })
const history = (...values: (number | null)[]) => values.map((v) => point(v))

const kpi = (over: Partial<Kpi>): Kpi => ({
  key: 'owner_acts',
  label: 'x',
  value: 0.25,
  unit: 'per_issue',
  n: 4,
  count: 1,
  target: { kind: 'between', min: 0.05, max: 0.07 },
  direction: 'lower',
  targetSource: '',
  measured: true,
  reason: null,
  definition: '',
  parts: [],
  beside: [],
  history: history(0.3, 0.28, 0.4, 0.22, 0.2, 0.25),
  ...over,
})

test('drawsHistory: a target gives one reading a place, no target needs a trend of three, nothing measured draws nothing', () => {
  const none = { kind: 'unset', min: null, max: null } as const
  expect(drawsHistory(kpi({ history: history(null, null, null, null, null, 0.2) }))).toBe(true)
  expect(drawsHistory(kpi({ history: history(null, null, null, null, null, null) }))).toBe(false)
  expect(drawsHistory(kpi({ target: none, history: history(null, null, null, null, 0.1, 0.2) }))).toBe(false)
  expect(drawsHistory(kpi({ target: none, history: history(null, null, null, 0.1, 0.2, 0.3) }))).toBe(true)
  expect(drawsHistory(kpi({ measured: false }))).toBe(false)
})

test('windowOf takes 7, 30 or 90 and falls back to 7', () => {
  expect(windowOf('30')).toBe(30)
  expect(windowOf('90')).toBe(90)
  expect(windowOf('7')).toBe(7)
  expect(windowOf('12')).toBe(7)
  expect(windowOf(undefined)).toBe(7)
})

test('formatKpi by unit, and why a value is missing', () => {
  expect(formatKpi(kpi({}))).toBe('0.25')
  expect(formatKpi(kpi({ unit: 'share', value: 0.912 }))).toBe('91%')
  expect(formatKpi(kpi({ unit: 'usd', value: 0.74 }))).toBe('$0.74')
  expect(formatKpi(kpi({ unit: 'points', value: 3.26 }))).toBe('3.3')
  expect(formatKpi(kpi({ unit: 'ms', value: 37 * 60_000 }))).toBe('37 min')
  expect(formatKpi(kpi({ unit: 'ms', value: 8.8 * 3_600_000 }))).toBe('8.8 h')
  expect(formatKpi(kpi({ unit: 'ms', value: 2.1 * 86_400_000 }))).toBe('2.1 d')
  expect(formatKpi(kpi({ value: null }))).toBe('Not measured')
  expect(formatKpi(kpi({ value: null, measured: false }))).toBe('Not measured')
})

test('a card says which way is good the way the catalog does', () => {
  for (const key of KPI_KEYS) {
    const sentence = MEANING[key]
    const higher = /Higher (is better|means)/.test(sentence)
    expect(higher, key).toBe(KPI_CATALOG[key].direction === 'higher')
  }
})

test('targetWords and targetStatus are literal', () => {
  expect(targetWords(kpi({}))).toBe('0.05 to 0.07')
  expect(targetWords(kpi({ target: { kind: 'at_most', min: null, max: 0.25 } }))).toBe('at most 0.25')
  expect(targetWords(kpi({ unit: 'share', target: { kind: 'at_least', min: 0.9, max: null } }))).toBe('at least 90%')
  expect(targetWords(kpi({ unit: 'share', target: { kind: 'at_most', min: null, max: 0.084 } }))).toBe('at most 8.4%')
  expect(targetWords(kpi({ target: { kind: 'trend', min: null, max: null } }))).toBe('None yet')
  expect(targetWords(kpi({ target: { kind: 'unset', min: null, max: null } }))).toBe('No target')

  expect(targetStatus(kpi({ value: 0.06 }))).toBe('met')
  expect(targetStatus(kpi({ value: 0.01 }))).toBe('missed')
  expect(targetStatus(kpi({ value: 0.3 }))).toBe('missed')
  expect(targetStatus(kpi({ value: 0.25, target: { kind: 'at_most', min: null, max: 0.25 } }))).toBe('met')
  expect(targetStatus(kpi({ value: 0.8, target: { kind: 'at_least', min: 0.9, max: null } }))).toBe('missed')
  expect(targetStatus(kpi({ target: { kind: 'trend', min: null, max: null } }))).toBe('trend')
  expect(targetStatus(kpi({ target: { kind: 'unset', min: null, max: null } }))).toBe('no_target')
  expect(targetStatus(kpi({ value: null }))).toBe('no_data')
  expect(targetStatus(kpi({ value: null, measured: false }))).toBe('not_measured')
})

test('sampleWords and windowWords', () => {
  expect(sampleWords({ key: 'owner_acts', n: 13 })).toBe('13 shipped Issues')
  expect(sampleWords({ key: 'queue_wait_p90', n: 0 })).toBe('0 samples')
  expect(sampleWords({ key: 'fix_follow_72h', n: 1 })).toBe('1 ship')
  expect(windowWords({ from: '2026-11-01T00:00:00Z', to: '2026-11-08T10:00:00Z' })).toBe('2026-11-01 to 2026-11-08')
})

test('finderWords: a muted finder says when it is asked again, a probation finder how it files', () => {
  const finder: Finder = {
    loop: 'hygiene',
    finder: 'cochange',
    status: 'muted',
    issues: 5,
    decided: 4,
    noise: 3,
    share: 0.75,
    open: 0,
    mutedUntil: '2026-11-15T10:00:00.000Z',
    held: [],
    figure: 'items the probe still finds',
    readAfterDays: 3,
    measured: 0,
    moved: 0,
    flat: 0,
    worse: 0,
    unmeasured: 0,
    dollars: null,
  }
  expect(finderWords(finder)).toBe('3 of 4 dropped, cancelled or flat, asked again 2026-11-15')
  expect(finderWords({ ...finder, status: 'probation' })).toBe(
    '3 of 4 dropped, cancelled or flat, one Issue at a time until one closes done',
  )
  expect(finderWords({ ...finder, status: 'probation', decided: 0, noise: 0 })).toBe(
    'no Issue closed yet, one Issue at a time until one closes done',
  )
  expect(
    finderWords({
      ...finder,
      status: 'open',
      held: [{ repo: 'factory', subject: 'cochange:a|b', until: '2026-11-20T10:00:00.000Z' }],
    }),
  ).toBe('cochange:a|b in factory held until 2026-11-20')
})

const AT_LEAST: Kpi['target'] = { kind: 'at_least', min: 0.9, max: null }
const AT_MOST: Kpi['target'] = { kind: 'at_most', min: null, max: 0.25 }

test('distanceWords: the verdict in words, the reason when there is none', () => {
  expect(distanceWords(kpi({ value: 0.26 }))).toBe('0.19 above the target of 0.05 to 0.07')
  expect(distanceWords(kpi({ value: 0.01 }))).toBe('0.04 below the target of 0.05 to 0.07')
  expect(distanceWords(kpi({ value: 0.06 }))).toBe('Met: 0.05 to 0.07')
  expect(distanceWords(kpi({ unit: 'share', value: 0.8, target: AT_LEAST }))).toBe(
    '10 pts below the target of at least 90%',
  )
  expect(distanceWords(kpi({ unit: 'share', value: 0.95, target: AT_LEAST }))).toBe('Met: at least 90%')
  expect(distanceWords(kpi({ value: 0.4, target: AT_MOST }))).toBe('0.15 above the target of at most 0.25')
  expect(
    distanceWords(kpi({ unit: 'ms', value: 5 * 3_600_000, target: { kind: 'at_most', min: null, max: 3_600_000 } })),
  ).toBe('4.0 h above the target of at most 1.0 h')
  expect(distanceWords(kpi({ target: { kind: 'trend', min: null, max: null } }))).toBeNull()
  expect(distanceWords(kpi({ target: { kind: 'unset', min: null, max: null } }))).toBeNull()
  expect(distanceWords(kpi({ value: null }))).toBe('Not measured')
  expect(distanceWords({ ...kpi({ value: null, measured: false }), reason: 'Only 2 counted' })).toBe('Only 2 counted')
  expect(distanceWords(kpi({ value: null, measured: false }))).toBe('Not measured')
})

test('changeWords: a signed size in the unit, never NaN, a missing side says so', () => {
  expect(changeWords('per_issue', 0.25, 0.22)).toEqual({ text: '+0.03', direction: 1, difference: expect.any(Number) })
  expect(changeWords('per_issue', 0.2, 0.25).text).toBe('-0.05')
  expect(changeWords('share', 0.95, 0.9).text).toBe('+5 pts')
  expect(changeWords('ms', 10 * 60_000, 25 * 60_000).text).toBe('-15 min')
  expect(changeWords('usd', 1.5, 1).text).toBe('+$0.50')
  expect(changeWords('per_issue', 0.25, 0.25)).toMatchObject({ text: 'No change', direction: 0 })
  expect(changeWords('per_issue', 0.2500001, 0.25).text).toBe('No change')
  expect(changeWords('per_issue', 0.25, null)).toEqual({ text: 'no earlier data', direction: 0, difference: null })
  expect(changeWords('per_issue', null, 0.25).text).toBe('no earlier data')
})

test('changeTone follows the target, not the sign', () => {
  expect(changeTone(AT_LEAST, 0.8, 0.85)).toBe('good')
  expect(changeTone(AT_LEAST, 0.85, 0.8)).toBe('bad')
  expect(changeTone(AT_MOST, 0.3, 0.2)).toBe('good')
  expect(changeTone(AT_MOST, 0.2, 0.3)).toBe('bad')
  // inside the target, a wobble below the bound is not a change of verdict
  expect(changeTone(AT_MOST, 0.1, 0.2)).toBe('neutral')
  const range = { kind: 'between', min: 0.05, max: 0.07 } as const
  expect(changeTone(range, 0.3, 0.2)).toBe('good')
  expect(changeTone(range, 0.01, 0.04)).toBe('good')
  expect(changeTone(range, 0.06, 0.2)).toBe('bad')
  expect(changeTone(range, 0.06, 0.065)).toBe('neutral')
  expect(changeTone({ kind: 'trend', min: null, max: null }, 1, 2)).toBe('neutral')
  expect(changeTone({ kind: 'unset', min: null, max: null }, 2, 1)).toBe('neutral')
})

test('kpiChange compares with the window before and judges it by the target', () => {
  expect(kpiChange(kpi({ value: 0.25 }))).toMatchObject({ text: '+0.05', direction: 1, tone: 'bad' })
  expect(kpiChange(kpi({ value: 0.2, history: history(0.1, 0.1, 0.1, 0.1, 0.3, 0.2) }))).toMatchObject({
    text: '-0.10',
    tone: 'good',
  })
  expect(kpiChange(kpi({ history: history(null, null, null, null, null, 0.25) }))).toMatchObject({
    text: 'no earlier data',
    tone: 'neutral',
  })
  expect(kpiChange(kpi({ history: [] }))).toMatchObject({ text: 'no earlier data', tone: 'neutral' })
  expect(kpiChange(kpi({ value: null, history: history(1, 1, 1, 1, 1, null) })).text).toBe('no earlier data')
})

test('the chart draws the target as the kind says, and the line tone is the verdict', () => {
  expect(chartTarget({ kind: 'between', min: 0.05, max: 0.07 })).toEqual({ min: 0.05, max: 0.07 })
  expect(chartTarget(AT_LEAST)).toBe(0.9)
  expect(chartTarget(AT_MOST)).toBe(0.25)
  expect(chartTarget({ kind: 'trend', min: null, max: null })).toBeUndefined()
  expect(chartTarget({ kind: 'unset', min: null, max: null })).toBeUndefined()
  expect(chartTarget({ kind: 'at_most', min: null, max: null })).toBeUndefined()
  expect(lineTone(kpi({ value: 0.06 }))).toBe('good')
  expect(lineTone(kpi({ value: 0.3 }))).toBe('bad')
  expect(lineTone(kpi({ target: { kind: 'trend', min: null, max: null } }))).toBe('neutral')
  expect(lineTone(kpi({ value: null }))).toBe('neutral')
  expect(lineTone(kpi({ measured: false }))).toBe('neutral')
})

test('history labels, x labels, subtitle and footer', () => {
  const windows = [
    { from: '2026-10-05T00:00:00.000Z', to: '2026-10-12T00:00:00.000Z' },
    { from: '2026-10-12T00:00:00.000Z', to: '2026-10-19T00:00:00.000Z' },
    { from: '2026-10-19T00:00:00.000Z', to: '2026-10-26T00:00:00.000Z' },
    { from: '2026-10-26T00:00:00.000Z', to: '2026-11-02T00:00:00.000Z' },
    { from: '2026-11-02T00:00:00.000Z', to: '2026-11-09T00:00:00.000Z' },
  ]
  const labels = historyLabels(kpi({ key: 'owner_acts', history: [point(1, 1), point(null, 0)] }), windows)
  expect(labels).toEqual(['Oct 5 to Oct 12, 1 shipped Issue', 'Oct 12 to Oct 19, 0 shipped Issues'])
  expect(historyXLabels(7, windows)).toEqual(['Oct 5', '7-day windows', 'Nov 9'])
  expect(historyXLabels(7, [])).toEqual(['', '7-day windows', ''])
  expect(comparisonWords(30)).toBe('Last 30 days against the 30 before')
  // a rate says its absolute count first, beside the Issues it stands on
  expect(kpiFooter(kpi({ n: 4 }))).toEqual([
    { label: 'Target', value: '0.05 to 0.07' },
    { label: 'Counted', value: '1 over 4 shipped Issues' },
  ])
  expect(kpiFooter(kpi({ measured: false, n: 2, count: null }))[1]).toEqual({
    label: 'Counted',
    value: '2 shipped Issues',
  })
  expect(kpiFooter(kpi({ key: 'cycle_p50', unit: 'ms', n: 5, count: null }))[1]).toEqual({
    label: 'Counted',
    value: '5 samples',
  })
})

test('every KPI carries a defined InfoHint word', () => {
  expect(Object.keys(KPI_HINT).toSorted()).toEqual([...KPI_KEYS].toSorted())
  for (const word of Object.values(KPI_HINT)) expect(LANGUAGE[word].length).toBeGreaterThan(10)
})

test('the footer hints the watches of the first verification passes, and no other sample', () => {
  const footer = (key: Kpi['key']) =>
    kpiFooter({ key, n: 3, count: 2, measured: true, target: { kind: 'trend', min: null, max: null }, unit: 'share' })
  expect(footer('first_verification_passes')[1]).toMatchObject({ value: '3 watches', hint: 'watch' })
  expect(footer('errands_reached')[1].hint).toBeUndefined()
})

test('a KPI with no target yet says why on its card, one with a target how far it is', () => {
  const none = { kind: 'trend', min: null, max: null } as const
  expect(subWords(kpi({ target: none, targetSource: 'No target yet: three full weeks first' }))).toBe(
    'No target yet: three full weeks first',
  )
  expect(subWords(kpi({ value: 0.06 }))).toBe('Met: 0.05 to 0.07')
  expect(subWords(kpi({ measured: false, reason: 'Nothing was counted in the window' }))).toBe(
    'Nothing was counted in the window',
  )
})

test('targetTally counts the met targets of those judged; trends, unset targets and gaps are not judged', () => {
  const met = kpi({ value: 0.06 })
  const missed = kpi({ value: 0.25 })
  const trend = kpi({ target: { kind: 'trend', min: null, max: null } })
  const gap = kpi({ value: null })
  const unmeasured = kpi({ measured: false })
  expect(targetTally([met, missed, met, trend, gap, unmeasured])).toEqual({ met: 2, judged: 3 })
  expect(targetTally([trend, gap])).toEqual({ met: 0, judged: 0 })
})

test('the parts of a breakdown KPI are listed in its own unit', () => {
  const queued = kpi({
    key: 'queue_wait_p90',
    unit: 'ms',
    parts: [
      { key: 'chain', label: 'Held by an after edge', value: 5 * 3_600_000, unit: 'ms' },
      { key: 'capacity', label: 'Capacity', value: 90_000, unit: 'ms' },
    ],
  })
  expect(partWords(queued)).toEqual(['Held by an after edge: 5.0 h', 'Capacity: 2 min'])
  expect(partWords(kpi({}))).toEqual([])
  expect(
    besideWords(kpi({ beside: [{ key: 'asks', label: 'Asks per Issue', value: 0.04, unit: 'per_issue' }] })),
  ).toEqual(['Asks per Issue: 0.04'])
})

test('every KPI has one plain sentence that says which way is good, and the card order lists each card KPI once', () => {
  for (const [key, sentence] of Object.entries(MEANING)) {
    expect(sentence.length, key).toBeGreaterThan(30)
    expect(sentence.endsWith('.'), key).toBe(true)
    expect(sentence.split('. ').length, key).toBeLessThanOrEqual(3)
  }
  expect(new Set(KPI_ORDER).size).toBe(KPI_ORDER.length)
  expect([...KPI_ORDER].toSorted()).toEqual([...KPI_KEYS].toSorted())
})

test('groupKpis puts what is off target first, then what has no figure, what is met, and what no target judges', () => {
  const none = { kind: 'unset', min: null, max: null } as const
  const groups = groupKpis([
    kpi({ key: 'errands_reached', value: 0.06 }),
    kpi({ key: 'owner_acts', value: 0.9 }),
    kpi({ key: 'fix_follow_72h', value: null, measured: false, target: none }),
    kpi({ key: 'cycle_p50', value: 5, target: none }),
    kpi({ key: 'queue_wait_p90', value: null, measured: true, target: { kind: 'at_most', min: null, max: 0.25 } }),
  ])
  expect(groups.off.map((k) => k.key)).toEqual(['owner_acts'])
  expect(groups.met.map((k) => k.key)).toEqual(['errands_reached'])
  expect(groups.unmeasured.map((k) => k.key)).toEqual(['fix_follow_72h', 'queue_wait_p90'])
  expect(groups.trend.map((k) => k.key)).toEqual(['cycle_p50'])
})

test('formatKpi reads a count as a whole number, or one decimal for a rate', () => {
  expect(formatKpi(kpi({ unit: 'count', value: 3 }))).toBe('3')
  expect(formatKpi(kpi({ unit: 'count', value: 1.3333 }))).toBe('1.3')
})

test('partRows: largest first, each with its share; nothing when the parts add up to none', () => {
  const parts = [
    { key: 'chain', label: 'An after edge', value: 1 * 3_600_000, unit: 'ms' as const },
    { key: 'capacity', label: 'Capacity', value: 3 * 3_600_000, unit: 'ms' as const },
  ]
  // a part in another unit and the second split by source are not slices of the headline
  const aside = [
    { key: 'needed_him', label: 'Needed him', value: 0.5, unit: 'share' as const },
    { key: 'source:lead', label: 'A lead', value: 4 * 3_600_000, unit: 'ms' as const },
  ]
  expect(partRows({ unit: 'ms', parts: [...parts, ...aside] })).toEqual([
    { key: 'capacity', label: 'Capacity', value: '3.0 h', share: 0.75 },
    { key: 'chain', label: 'An after edge', value: '1.0 h', share: 0.25 },
  ])
  expect(partRows({ unit: 'ms', parts: [] })).toEqual([])
})

test('frictionRanking: most first, the totals left out, the top five apart, the change against the window before', () => {
  const row = (key: string, count: number, previous: number | null) => ({ key, label: key, count, previous })
  const ranking = frictionRanking([
    row('refusal:total', 40, 10),
    row('a', 9, 4),
    row('b', 12, 12),
    row('c', 3, 8),
    row('d', 5, 0),
    row('e', 1, null),
    row('f', 2, 2),
    row('g', 0, 3),
  ])
  expect(ranking.top.map((r) => r.key)).toEqual(['b', 'a', 'd', 'c', 'f'])
  expect(ranking.tail.map((r) => r.key)).toEqual(['e'])
  expect(ranking.quiet).toBe(1)
  expect(ranking.compared).toBe(true)
  expect(frictionRanking([row('a', 2, null), row('b', 1, null)]).compared).toBe(false)
  const by = Object.fromEntries([...ranking.top, ...ranking.tail].map((r) => [r.key, r]))
  expect(by.a).toMatchObject({ change: '+5 (4 before)', tone: 'bad', direction: 1, share: 0.75 })
  expect(by.b).toMatchObject({ change: 'same', tone: 'neutral', share: 1 })
  expect(by.c).toMatchObject({ change: '-5 (8 before)', tone: 'good', direction: -1 })
  expect(by.d).toMatchObject({ change: 'new', tone: 'bad' })
  expect(by.e).toMatchObject({ change: 'no earlier window', tone: 'neutral' })
})

test('finderRow: moved is counted over the measured ones, dollars are a dash while unpriced', () => {
  const finder: Finder = {
    loop: 'hygiene',
    finder: 'links',
    status: 'open',
    issues: 9,
    decided: 8,
    noise: 1,
    share: 0.125,
    open: 1,
    mutedUntil: null,
    held: [],
    figure: 'items the probe still finds',
    readAfterDays: 3,
    measured: 14,
    moved: 12,
    flat: 1,
    worse: 1,
    unmeasured: 3,
    dollars: 12.5,
  }
  expect(finderRow(finder)).toEqual({ status: 'open', readAfter: '3 d', moved: '12 of 14', dollars: '$12.50' })
  expect(finderRow({ ...finder, measured: 0, moved: 0, flat: 0, worse: 0, dollars: null })).toMatchObject({
    moved: '–',
    dollars: '–',
  })
})

test('the judge ledger reads as a share, a line and the misses', () => {
  const line = { findingShare: 0.2, findingMinAnswers: 10 }
  expect(shareWords(null)).toBe('–')
  expect(shareWords(0.304)).toBe('30%')
  expect(overTheLine({ stood: 7, didNotStand: 3, share: 0.3 }, line)).toBe(true)
  // 0.2 is not over the line, and seven decided answers are too few
  expect(overTheLine({ stood: 8, didNotStand: 2, share: 0.2 }, line)).toBe(false)
  expect(overTheLine({ stood: 4, didNotStand: 3, share: 3 / 7 }, line)).toBe(false)
  expect(judgmentsLineWords(line)).toBe(
    'A judge whose answers did not stand over 20% of at least 10 decided ones is filed as a finding.',
  )
  expect(missWords({ subject: 'Which logger?', answer: 'Use pino', outcome: 'overruled' })).toBe(
    'Which logger?: Use pino (overruled)',
  )
  expect(missWords({ subject: 'Sign in', answer: '', outcome: 'raised_again' })).toBe('Sign in: answered (came back)')
})
