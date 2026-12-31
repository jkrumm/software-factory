import type { ChangeView, ChangeWord, LimitHourView, LimitKind, LimitParts } from '@software-factory/contract'
import { CHANGE_WORDS } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { bandOf, heldBack, stretchAt, stretches } from '../src/lib/band.ts'
import {
  changeById,
  changeId,
  judgedKinds,
  pointsOf,
  POINTS_MAX,
  stateWords,
  undoOf,
  VERDICT_WORDS,
  windowAround,
} from '../src/lib/changes.ts'
import { aroundClock, type Clock, hourWords, pointWords } from '../src/lib/now.ts'

const HOUR = 3_600_000
const START = Date.parse('2026-12-25T00:00:00Z')
const iso = (hour: number) => new Date(START + hour * HOUR).toISOString()
/** A reading long after every hour of a test has ended. */
const LATER = START + 1000 * HOUR
const COUNTED = { from: iso(0), to: undefined }

const hour = (at: number, kind: LimitKind | null, over: Partial<LimitHourView> = {}): LimitHourView => ({
  hour: iso(at),
  judged: kind !== null,
  kind,
  figure: null,
  unit: null,
  threshold: null,
  since: null,
  share: null,
  second: null,
  parts: null,
  ruleVersion: kind === null ? null : 1,
  corrected: null,
  ...over,
})

const partsWith = (places: LimitParts['places']): LimitParts => ({
  sets: 6,
  waiting: 3,
  kinds: {},
  projects: {},
  lanes: [],
  leading: null,
  merge: null,
  ci: { minutesAtCap: 0, cap: 40, unreadRuns: 0 },
  places,
})

const points = (count: number, size = 1) =>
  Array.from({ length: count }, (_, i) => ({
    key: iso(i * size),
    from: new Date(START + i * size * HOUR),
    to: new Date(START + (i + 1) * size * HOUR),
  }))

describe('the band', () => {
  test('an hour with two causes is one stretch of both, and a corrected one has one', () => {
    const limits = [hour(0, 'merge', { second: 'ci' }), hour(1, 'merge', { second: 'ci' }), hour(2, 'merge')]
    const band = bandOf(points(3), limits, LATER)
    if (!band) throw new Error('no band')
    expect(stretches(band).map((run) => [run.length, run[0]?.state, run[0]?.second])).toEqual([
      [2, 'merge', 'ci'],
      [1, 'merge', null],
    ])
    expect(band.buckets[0]?.words).toBe('waiting to land and tests at GitHub')
  })
})

describe('the band', () => {
  test('neighbouring hours of one kind are one stretch', () => {
    const band = bandOf(
      points(4),
      [hour(0, 'processor'), hour(1, 'processor'), hour(2, 'merge'), hour(3, 'merge')],
      LATER,
    )
    expect(band?.buckets.map((b) => b.state)).toEqual(['processor', 'processor', 'merge', 'merge'])
    expect(band && stretchAt(band, iso(0)).map((b) => b.key)).toEqual([iso(0), iso(1)])
    expect(band && stretchAt(band, iso(2))).toHaveLength(2)
  })

  test('a corrected hour takes the correction and the tooltip says what the rule said', () => {
    const corrected = { kind: 'merge' as const, why: 'the window was held', by: 'owner', at: iso(5) }
    const band = bandOf(points(1), [hour(0, 'processor', { corrected })], LATER)
    expect(band?.buckets[0]?.state).toBe('merge')
    expect(band?.buckets[0]?.words).toContain('the window was held')
    expect(band?.buckets[0]?.words).toContain('the rule said host load')
  })

  test("an hour the owner's places cap held says your rule; an automatic count says places", () => {
    const band = bandOf(
      points(2),
      [
        hour(0, 'places', { parts: partsWith({ project: 'argo', ruled: true }) }),
        hour(1, 'places', { parts: partsWith({ project: 'argo', ruled: false }) }),
      ],
      LATER,
    )
    expect(band?.buckets.map((b) => [b.state, b.words])).toEqual([
      ['ruled', 'your rule'],
      ['places', 'agents at once'],
    ])
  })

  test('the legend counts the hours of each cause, the longest first; nothing to do held nothing', () => {
    const band = bandOf(
      Array.from({ length: 4 }, (_, i) => ({ key: iso(i), from: new Date(iso(i)), to: new Date(iso(i + 1)) })),
      [hour(0, 'idle'), hour(1, 'merge'), hour(2, 'processor'), hour(3, 'processor')],
      LATER,
    )
    expect(band && heldBack(band).map(({ label, words }) => [label, words])).toEqual([
      ['Host load', '2 h'],
      ['Waiting to land', '1 h'],
    ])
  })

  test('there is no band until an hour has a verdict', () => {
    expect(bandOf(points(2), [hour(0, null), hour(1, null)], LATER)).toBeNull()
    expect(bandOf(points(2), [], LATER)).toBeNull()
  })

  test('before the record, not yet judged and unknown are pale with their word', () => {
    const before = bandOf(points(3), [hour(0, null), hour(1, 'idle'), hour(2, null)], LATER)
    expect(before?.buckets.map((b) => [b.state, b.absent])).toEqual([
      ['none', 'no record'],
      ['idle', null],
      ['none', 'not judged yet'],
    ])
    expect(before?.absentLabel).toBe('not known')
    expect(bandOf(points(2), [hour(0, 'unknown'), hour(1, 'idle')], LATER)?.absentLabel).toBe('unknown')
  })

  test('the running bucket is judged by the hours that have ended, not by the ones to come', () => {
    const band = bandOf(points(1, 24), [hour(0, 'merge'), hour(1, 'merge')], START + 2.5 * HOUR)
    expect(band?.buckets[0]?.state).toBe('merge')
    expect(band?.buckets[0]?.words).toBe('waiting to land, 2 of 2 hours')
  })

  test('a bucket of several hours takes the kind of most of them and says its share', () => {
    const band = bandOf(points(1, 3), [hour(0, 'merge'), hour(1, 'processor'), hour(2, 'processor')], LATER)
    expect(band?.buckets[0]?.state).toBe('processor')
    expect(band?.buckets[0]?.words).toBe('host load, 2 of 3 hours')
  })
})

const change = (id: number, at: number, verdict: ChangeWord, over: Partial<ChangeView> = {}): ChangeView => ({
  origin: 'hand',
  id,
  key: `k${id}`,
  at: iso(at),
  what: `change ${id}`,
  project: null,
  issue: null,
  ref: null,
  by: 'agent',
  figure: 'merge wait',
  limit: null,
  before: null,
  after: null,
  verdict,
  judgedAt: null,
  source: null,
  first: null,
  kind: 'tuning',
  endedAt: null,
  ...over,
})

const DAY = { start: new Date(START), end: new Date(START + 24 * HOUR) }

describe('the changes', () => {
  test('the points stand in the order of their time, an order among the tunings', () => {
    const points = pointsOf(
      [change(2, 10, 'worked'), change(1, 2, 'worse'), change(3, 5, 'waiting', { kind: 'order' })],
      DAY,
      0,
    )
    expect(points.map((p) => p.changes[0]?.id)).toEqual([1, 3, 2])
  })

  test('twelve changes of a day merge neighbours into points with a count', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => change(i + 1, i * 1.5, 'worked'))
    const points = pointsOf(twelve, DAY, 0)
    expect(points).toHaveLength(POINTS_MAX)
    expect(points.reduce((sum, p) => sum + p.changes.length, 0)).toBe(12)
  })

  test('the change looked at keeps its own point', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => change(i + 1, i * 1.5, i === 3 ? 'worse' : 'worked'))
    const own = pointsOf(twelve, DAY, 0.5, 'act-4').find((p) => p.changes.some((c) => c.id === 4))
    expect(own?.changes).toHaveLength(1)
  })

  test('each verdict has its words', () => {
    expect(CHANGE_WORDS.map((w) => VERDICT_WORDS[w])).toContain('Never measured')
  })

  test('an act and a finding of a loop have their own addresses', () => {
    const finding = change(0, 1, 'worked', { origin: 'loop', id: null, issue: 'issue_77' })
    expect([changeId(change(4, 1, 'worked')), changeId(finding)]).toEqual(['act-4', 'loop-77'])
    expect(changeById([finding], 'loop-77')).toBe(finding)
    expect(changeById([finding], 'act-1')).toBeNull()
  })

  test('an order says whether it stands, and no verdict counts it', () => {
    const tuning = change(1, 1, 'waiting')
    const standing = change(2, 2, 'waiting', { kind: 'order' })
    const ended = change(3, 3, 'waiting', { kind: 'order', endedAt: iso(4) })
    expect([tuning, standing, ended].map(stateWords)).toEqual(['Waiting for proof', 'Stands', 'Ended'])
    expect(judgedKinds([tuning, standing, ended])).toEqual([tuning])
  })

  test('only an order that still stands is taken back, by the verb that made it', () => {
    const order = { kind: 'order' as const, source: 'queue next', issue: 'issue_12' }
    expect(undoOf(change(1, 1, 'waiting', order))).toEqual({
      label: 'Undo',
      done: 'Taken back',
      method: 'DELETE',
      path: '/v1/queue/next/12',
    })
    expect(undoOf(change(1, 1, 'waiting', { kind: 'order', source: 'queue lend', project: 'argo' }))?.body).toEqual({
      on: false,
      project: 'argo',
      why: null,
    })
    expect(undoOf(change(1, 1, 'waiting', { ...order, endedAt: iso(3) }))).toBeNull()
    expect(undoOf(change(1, 1, 'waiting'))).toBeNull()
  })

  test('the clock around a change runs from six hours before to twelve after', () => {
    const clock: Clock = {
      window: '24h',
      bucket: 'hour',
      points: points(48).map((p) => ({
        ...p,
        at: p.from,
        shipped: 0,
        atWork: 0,
        queued: 0,
        running: false,
        counted: COUNTED,
        until: p.to,
        usualShipped: null,
        usualAtWork: null,
        load: [],
      })),
      start: new Date(START),
      end: new Date(START + 48 * HOUR),
      next: [],
      readAt: new Date(START + 48 * HOUR),
      limit: null,
      machines: [],
      loadUnread: false,
    }
    const around = aroundClock(clock, iso(20))
    expect([around?.start.toISOString(), around?.end.toISOString()]).toEqual([iso(14), iso(32)])
    expect(windowAround(iso(20), START + 30 * HOUR)).toBe('24h')
    expect(windowAround(iso(20), START + 40 * 24 * HOUR)).toBeNull()
  })

  test('the words of a bucket hold whole numbers', () => {
    const [first] = points(1)
    if (!first) throw new Error('no point')
    const point = {
      ...first,
      at: new Date(START),
      shipped: 3,
      atWork: 15.6,
      queued: 135.2,
      running: false,
      counted: COUNTED,
      until: first.to,
      usualShipped: null,
      usualAtWork: null,
      load: [1.184, null],
    }
    expect(pointWords(point)).toBe('3 shipped, on average 16 at work and 135 queued')
    const machines = [
      { key: 'a', name: 'mini', now: 1 },
      { key: 'b', name: 'VPS', now: null },
    ]
    expect(hourWords(point, machines, 'held back by memory')).toBe(
      '3 shipped, on average 16 at work and 135 queued, load mini 118\u00a0%, held back by memory',
    )
  })
})
