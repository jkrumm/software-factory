import { describe, expect, test } from 'bun:test'
import type { IssueSpans } from '@software-factory/contract'
import { barOf, labelOf, pieceWords, span, wayOf } from '../src/lib/way.ts'

const at = (m: number, s = 0) => new Date(Date.UTC(2026, 11, 25, 11, 0, 0) + (m * 60 + s) * 1000).toISOString()

type Raw = IssueSpans['attempts'][number]['spans'][number]
const of = (kind: Raw['kind'], from: string, to: string | null, extra: Partial<Raw> = {}): Raw => ({
  kind,
  from,
  to,
  why: null,
  name: null,
  machine: null,
  source: 'lead_hook_events',
  ...extra,
})

const answer = (spans: Raw[], extra: Partial<IssueSpans> = {}): IssueSpans => ({
  issue: 'issue_1',
  repo: 'app',
  state: 'closed',
  at: at(60),
  note: '',
  attempts: [{ attempt: 1, branch: null, startedAt: null, spans }],
  lost: [],
  lostMinutes: 0,
  lostSentence: null,
  split: {},
  usual: { changes: 0, minutes: null, kinds: {} },
  station: null,
  unknown: [],
  ...extra,
})

describe('wayOf', () => {
  test('a clean ship: a lane per kind that occurs, its sum, no ring and no card', () => {
    const way = wayOf(
      answer([
        of('agent', at(0), at(10)),
        of('check', at(5), at(8), { why: 'passed' }),
        of('check', at(6), at(9), { why: 'passed' }),
        of('ci', at(10), at(20), { why: 'success' }),
      ]),
    )
    expect(way?.lanes).toEqual(['Agent', 'Checks', 'Checks at GitHub'])
    expect(way?.sums).toEqual({ Agent: 600, Checks: 240, 'Checks at GitHub': 600 })
    expect(way?.minutes).toBe(20)
    expect(way?.cards).toEqual([])
    expect(way?.pieces.every((p) => p.mark === null && p.fill === 'work')).toBe(true)
    expect(way?.unknown).toBeNull()
  })

  test('a lost stretch is cut out of its lane and ringed, and the three longest are cards', () => {
    const lost = (from: string, to: string, cause: IssueSpans['lost'][number]['cause']) => ({
      from,
      to,
      cause,
      words: cause,
      repair: null,
    })
    const way = wayOf(
      answer(
        [
          of('merge_line', at(10), at(30)),
          of('ci', at(30), at(36), { why: 'failure' }),
          of('merge_line', at(40), at(41)),
        ],
        {
          lost: [
            lost(at(12), at(23), 'known_red'),
            lost(at(30), at(36), 'same_red'),
            lost(at(45), at(49), 'no_answer'),
            lost(at(50), at(51), 'beside_free'),
          ],
          lostMinutes: 22,
        },
      ),
    )
    const ringed = way?.pieces.filter((p) => p.mark === 'warn').map((p) => [p.lane, p.fill, p.from.toISOString()])
    expect(ringed).toEqual([
      ['Waiting to land', 'wait', at(12)],
      ['Checks at GitHub', 'failed', at(30)],
      ['Waiting to land', 'wait', at(45)],
      ['Checks', 'wait', at(50)],
    ])
    expect(way?.cards.map((c) => c.seconds)).toEqual([660, 360, 240])
    // the cut adds nothing to the lane
    expect(way?.sums['Waiting to land']).toBe(20 * 60 + 60 + 4 * 60)
  })

  test('two attempts share one clock', () => {
    const way = wayOf({
      ...answer([]),
      attempts: [
        { attempt: 1, branch: null, startedAt: null, spans: [of('agent', at(0), at(4))] },
        { attempt: 2, branch: null, startedAt: null, spans: [of('agent', at(10), at(14))] },
      ],
    })
    expect(way?.lanes).toEqual(['Agent'])
    expect(way?.sums.Agent).toBe(480)
    expect(way?.minutes).toBe(14)
  })

  test('a running change grows to now and shows the next lane as an outline at its usual time', () => {
    const way = wayOf(
      answer([of('agent', at(50), null)], {
        station: { kind: 'agent', since: at(50), on: 'an open turn of the lead' },
        usual: { changes: 5, minutes: 38, kinds: { review: 360, check: 120 } },
      }),
    )
    expect(way?.running).toBe(true)
    expect(way?.sums.Agent).toBe(600)
    expect(way?.pieces.find((p) => p.fill === 'next')).toMatchObject({ lane: 'Checks' })
    expect(way?.sums.Checks).toBeUndefined()
    expect(way?.minutes).toBe(10)
  })

  test('the outline is the lane right after the station, never a later one', () => {
    const way = wayOf(
      answer([of('wait_start', at(50), null)], {
        station: { kind: 'wait_start', since: at(50), on: 'queued' },
        usual: { changes: 5, minutes: 38, kinds: { review: 360 } },
      }),
    )
    expect(way?.pieces.some((p) => p.fill === 'next')).toBe(false)
  })

  test('after a check in a test slot comes the review, and after the review CI, before the merge line', () => {
    const next = (kind: 'check' | 'review') =>
      wayOf(
        answer([of(kind, at(50), null)], {
          station: { kind, since: at(50), on: 'x' },
          usual: { changes: 5, minutes: 38, kinds: { review: 360, ci: 600, merge_line: 180 } },
        }),
      )?.pieces.find((p) => p.fill === 'next')?.lane
    expect([next('check'), next('review')]).toEqual(['Review', 'Checks at GitHub'])
  })

  test('what has no source stands in one line', () => {
    const way = wayOf(
      answer([of('agent', at(0), at(1))], {
        unknown: [
          { kind: 'live', why: 'a ship was never seen live' },
          { kind: 'review', why: 'x' },
        ],
      }),
    )
    expect(way?.unknown).toBe('Not known: when it went live, when the reviews ran.')
  })

  test('nothing stored is no way', () => {
    expect(wayOf(answer([]))).toBeNull()
  })
})

test('the phone bar keeps the lost and failed time of a lane apart, and slivers beside a ring are not labelled', () => {
  const way = wayOf(
    answer([of('merge_line', at(0), at(10)), of('ci', at(10), at(20), { why: 'failure' })], {
      lost: [{ from: at(1), to: at(9, 36), cause: 'known_red', words: 'x', repair: null }],
    }),
  )
  expect(way && barOf(way).map((p) => [p.lane, p.fill, p.mark, p.to - p.from])).toEqual([
    ['Waiting to land', 'wait', null, 84],
    ['Waiting to land', 'wait', 'warn', 516],
    ['Checks at GitHub', 'failed', null, 600],
  ])
  expect(way?.pieces.map(labelOf)).toEqual(['8:36', null, null, '10:00'])
})

test('a click on a piece says its lane, when, how long, where and why', () => {
  const way = wayOf(
    answer([of('check', at(0), at(6, 43), { why: 'failed (exit 1)', name: 'app test', machine: 'vps' })]),
  )
  const [piece] = way?.pieces ?? []
  expect(piece && pieceWords(piece)).toMatch(/^Checks, .* \(6:43\)\. on vps\. app test, failed \(exit 1\)\.$/)
  expect(span(4 * 60 + 15)).toBe('4:15')
  // a fraction of a second carries into the minute, never "32:60"
  expect(span(32 * 60 + 59.6)).toBe('33:00')
})
