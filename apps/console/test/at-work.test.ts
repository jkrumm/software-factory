import { describe, expect, test } from 'bun:test'
import { atWorkFixture, limitFixture, nowFixture } from '../../../tests/e2e/now-fixture.ts'
import {
  actsOf,
  atWorkList,
  beltReading,
  beltStations,
  limitStation,
  queuedSquares,
  SQUARES_MOST,
  stuckOf,
} from '../src/lib/at-work.ts'
import { agentsOld } from '../src/lib/now.ts'
import { agentHref } from '../src/lib/rooms.ts'
import { open } from '../src/lib/sealed.ts'

const NOW = Date.parse('2026-12-26T14:10:00Z')
const HOUR = 3_600_000
const now = nowFixture({ now: NOW })
const work = atWorkFixture({ now: NOW })
const belt = (patch: Partial<Parameters<typeof atWorkFixture>[0]> = {}, limit = false, acts = new Set<string>()) =>
  beltStations(
    nowFixture({ now: NOW, limit: limit ? limitFixture(NOW) : null }),
    atWorkFixture({ now: NOW, ...patch }),
    acts,
    NOW,
  )

describe('the belt', () => {
  test('its stations stand in order, Not known only while somebody is there', () => {
    expect(belt().map((s) => s.id)).toEqual([
      'queued',
      'building',
      'checking',
      'reviewing',
      'landing',
      'going_live',
      'shipped',
      'proving',
    ])
    expect(belt({ stations: { unknown: 1 } }).at(-1)).toMatchObject({ id: 'unknown', count: 1 })
  })

  test('an act helps the changes a matter is about and those it holds back', () => {
    const yours = { matters: [{ about: ['issue_1', 'issue_2'], holds: { issues: ['issue_3'], rows: 0 } }] }
    expect([...actsOf(yours as never)].toSorted()).toEqual(['issue_1', 'issue_2', 'issue_3'])
  })

  test('where the now read is old the belt is too', () => {
    const fresh = beltReading({ data: now, isError: false }, { data: work, isError: false }, new Set(), NOW)
    const late = beltReading({ data: now, isError: false }, { data: work, isError: false }, new Set(), NOW + HOUR)
    expect([fresh.state, late.state]).toEqual(['live', 'old'])
    expect(agentsOld(now, work, NOW)).toBe(false)
  })

  test('a crowded Proving stays its number: it holds no agent at work', () => {
    const proving = belt({ proving: 30 }).find((s) => s.id === 'proving')
    expect(proving?.count).toBe(30)
    expect(proving?.squares).toEqual([])
  })

  test('where only the queue is old, its can-start line greys with the belt', () => {
    const old = { ...now, parts: { ...now.parts, queue: { state: 'old' as const, readAt: now.at } } }
    expect(beltReading({ data: old, isError: false }, { data: work, isError: false }, new Set(), NOW).state).toBe('old')
  })

  test('the present limit is outlined where it holds', () => {
    expect(
      belt({}, true)
        .filter((s) => s.limit)
        .map((s) => s.id),
    ).toEqual(['landing'])
    expect(limitStation({ kind: 'memory' })).toBe('queued')
    expect(limitStation({ kind: 'idle' })).toBeNull()
    expect(limitStation(null)).toBeNull()
  })

  test('a stuck agent is amber only where an act of his helps', () => {
    const [first] = work.agents
    const stuck = belt({}, false, new Set([first?.issue ?? '']))
      .flatMap((s) => s.squares)
      .filter((q) => q.tone !== 'plain')
    expect(stuck.map((q) => q.tone)).toEqual(['act', 'stuck', 'stuck', 'stuck', 'stuck'])
  })

  test('over the most squares a station keeps its number', () => {
    const jam = belt({ stations: { landing: SQUARES_MOST + 20 } }).find((s) => s.id === 'landing')
    expect(jam?.count).toBe(SQUARES_MOST + 20)
  })

  test('one old answer turns the whole belt grey, none read is loading', () => {
    const late = atWorkFixture({ now: NOW, ageMs: HOUR })
    const query = <D>(data: D) => ({ data, isError: false })
    expect(beltReading(query(now), query(work), new Set(), NOW).state).toBe('live')
    expect(beltReading(query(now), query(late), new Set(), NOW).state).toBe('old')
    expect(beltReading(query(now), query(undefined), new Set(), NOW).state).toBe('loading')
    expect(open(beltReading(query(now), query(late), new Set(), NOW))).not.toBeNull()
  })
})

describe('the queue on the belt', () => {
  const entry = (number: number, place: number, canStart: boolean, reason: string) => ({
    issue: `issue_${number}`,
    place,
    canStart,
    reasons: canStart ? [] : [{ kind: reason }],
    title: `Change ${number}`,
    product: 'Argo',
    since: new Date(NOW - HOUR).toISOString(),
  })

  test('a mark a change: what can start, then the rest in the order of their causes', () => {
    const queue = { entries: [entry(1, 1, false, 'date'), entry(2, 2, false, 'change'), entry(3, 3, true, '')] }
    const causes = [
      { kind: 'change', words: 'another change', count: 1 },
      { kind: 'date', words: 'a date', count: 1 },
    ]
    const marks = queuedSquares(queue as never, causes, NOW)
    expect(marks.map((mark) => [mark.number, mark.tone])).toEqual([
      [3, 'ready'],
      [2, 'blocked'],
      [1, 'blocked'],
    ])
  })

  test('an unread queue draws no mark and keeps the number and its causes', () => {
    const [queued] = beltStations(now, work, new Set(), NOW)
    expect([queued?.squares, queued?.count, queued?.causes.length]).toEqual([
      [],
      now.counts.queued,
      now.cannotYetReasons.length,
    ])
  })
})

describe('the one stuck change', () => {
  test('is the one longest at its station, with its usual time and how many more', () => {
    const found = stuckOf(work)
    expect(found?.more).toBe(work.agents.filter((agent) => agent.stuck).length - 1)
    expect(found?.lead.here).toBe(
      Math.max(...work.agents.filter((agent) => agent.stuck).map((agent) => agent.hereMinutes ?? 0)),
    )
    expect(found?.lead.words).toMatch(/ at [A-Z].*, usually /)
  })

  test('none is stuck: nothing', () => {
    expect(stuckOf({ ...work, agents: work.agents.map((agent) => ({ ...agent, stuck: false })) })).toBeNull()
  })
})

describe('the list', () => {
  test('stands by station, in each the longest first, and says what is stuck', () => {
    const { rows } = atWorkList(atWorkFixture({ now: NOW, stations: { landing: 2, building: 2 } }), NOW)
    expect(rows.map((r) => [r.station, r.hereWords])).toEqual([
      ['building', '14 min, usually 6 min'],
      ['building', '7 min'],
      ['landing', '14 min, usually 6 min'],
      ['landing', '7 min'],
    ])
  })

  test('a station nobody knows since when says a dash', () => {
    const { rows } = atWorkList(atWorkFixture({ now: NOW, stations: { unknown: 1 } }), NOW)
    expect(rows[0]).toMatchObject({ hereWords: '–', usualWords: '–' })
  })

  test('a change that visits Checking five times for a minute reads as five minutes there, not as stuck', () => {
    const work = atWorkFixture({ now: NOW, stations: { checking: 1 } })
    const agents = work.agents.map((a) => ({ ...a, hereMinutes: 5, usualMinutes: 6, stuck: false }))
    const { rows } = atWorkList({ ...work, agents }, NOW)
    expect(rows[0]).toMatchObject({ hereWords: '5 min', stuck: false })
  })

  test('what waits and what is proving say why and until when', () => {
    const { aside, proving } = atWorkList(atWorkFixture({ now: NOW, aside: 1, proving: 1 }), NOW)
    expect(aside[0]?.words).toStartWith('On a timer, since ')
    expect(proving[0]?.words).toStartWith('until ')
  })
})

test('a square and a row lead to the agent, and without one to the change', () => {
  expect(agentHref({ agent: 'lead-12-1', number: 12 })).toMatchObject({
    to: '/agents/$id',
    params: { id: 'lead-12-1' },
  })
  expect(agentHref({ agent: null, number: 12 })).toMatchObject({ to: '/issues/$id', params: { id: '12' } })
})
