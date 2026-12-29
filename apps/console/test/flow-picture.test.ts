import { describe, expect, test } from 'bun:test'
import { flowListFixture, flowMapFixture, flowWorkFixture, movedOn } from '../../../tests/e2e/flow-map-fixture.ts'
import { nowFixture } from '../../../tests/e2e/now-fixture.ts'
import { shippedFixture } from '../../../tests/e2e/shipped-fixture.ts'
import { type Spot, movedOf, MOVES_MOST } from '../src/lib/flow-moves.ts'
import { agentsAtWork, flowPicture, namedOf, placeOf, type Station, swarm, USUAL } from '../src/lib/flow-picture.ts'
import { flowListView, standingOf } from '../src/lib/flow-room.ts'

const NOW = Date.parse('2026-12-26T14:10:00Z')
const shipped = shippedFixture(new URLSearchParams(), NOW)
const picture = (fixture: Parameters<typeof flowWorkFixture>[0] = {}) =>
  flowPicture(
    {
      map: flowMapFixture({ now: NOW, ...fixture }),
      work: flowWorkFixture({ now: NOW, ...fixture }),
      now: nowFixture({ now: NOW, ...(fixture.quiet ? { quiet: true } : {}) }),
      seen: { counts: shipped.counts, otherWork: shipped.otherWork },
    },
    NOW,
  )

describe('the sums are the Overview’s', () => {
  const now = nowFixture({ now: NOW })

  test('the queue by what ends the wait adds up to the queued count', () => {
    const { queue } = picture()
    expect(queue.total).toBe(now.counts.queued)
    expect(queue.groups.reduce((sum, group) => sum + group.count, 0)).toBe(now.counts.queued ?? -1)
    expect(queue.groups[0]).toMatchObject({ name: 'can start', ready: true })
    expect(queue.groups[1]?.name).toBe('wait: another change')
  })

  test('a station counts the agents at work there, and shipped is the 24 hours of the read', () => {
    const work = flowWorkFixture({ now: NOW })
    const { stations, shipped: out } = picture()
    const agents = stations.filter((station) => station.id !== 'proving')
    expect(agents.reduce((sum, station) => sum + station.dots.length, 0)).toBe(work.agents.length)
    expect(stations.find((station) => station.id === 'proving')?.dots).toHaveLength(work.proving.length)
    expect(out.total).toBe(now.counts.shipped24h)
    expect(out.outs?.reduce((sum, one) => sum + one.count, 0)).toBe(shipped.total)
  })

  test('a quiet factory has no dot, and every station stands', () => {
    const { stations, queue } = picture({ quiet: true })
    expect(stations.map((station) => station.id)).toEqual([
      'building',
      'checking',
      'reviewing',
      'landing',
      'going_live',
      'proving',
    ])
    expect(stations.every((station) => station.dots.length === 0)).toBe(true)
    expect(queue.aside).toBe(0)
  })
})

describe('where a dot stands', () => {
  test('the usual is at 40 %, each doubling the same step, a stay with no time at the start', () => {
    expect(placeOf(8, 8)).toBeCloseTo(USUAL)
    expect(placeOf(32, 8) - placeOf(16, 8)).toBeCloseTo(placeOf(16, 8) - placeOf(8, 8))
    expect(placeOf(100_000, 8)).toBe(0.98)
    expect(placeOf(null, 8)).toBe(0)
    expect(placeOf(30, null)).toBe(0)
  })

  test('40 agents, none on another, all inside the band', () => {
    const { stations } = picture({ crowd: true })
    const agents = stations.filter((station) => station.id !== 'proving')
    expect(agents.reduce((sum, station) => sum + station.dots.length, 0)).toBe(40)
    for (const station of agents) {
      const placed = swarm(station, 130, 128, 12)
      for (const [i, one] of placed.entries()) {
        expect(one.y).toBeGreaterThanOrEqual(6)
        expect(one.y).toBeLessThanOrEqual(122)
        for (const other of placed.slice(i + 1))
          expect(Math.hypot(one.x - other.x, one.y - other.y)).toBeGreaterThanOrEqual(11.9)
      }
    }
  })

  test('the longest is named when it is far past the usual or few are at work', () => {
    const { stations } = picture({ jam: true })
    const landing = stations.find((station) => station.id === 'landing')
    expect(landing && namedOf(landing, 30)?.name).toBe(landing?.dots[0]?.name)
    const [first] = stations
    expect(
      first && namedOf({ ...first, dots: first.dots.map((dot) => ({ ...dot, minutes: 1, stuck: false })) }, 30),
    ).toBeNull()
  })
})

test('a watched change stands by its watch, not against a usual time it does not have', () => {
  const work = flowWorkFixture({ now: NOW })
  const { stations } = picture()
  const proving = stations.find((station) => station.id === 'proving')
  const placed = proving ? swarm(proving, 130, 128, 12) : []
  // an hour of a day-long watch: near the start, and nobody to name for it
  expect(work.proving.length).toBeGreaterThan(0)
  expect(placed[0]?.x).toBeLessThan(30)
  expect(proving && namedOf(proving, 30)).toBeNull()
})

test('the standing agents, a paused one with its reason and its end', () => {
  const cards = new Map(standingOf(flowMapFixture({ now: NOW }), NOW).map((card) => [card.id, card]))
  expect(cards.get('basalt-maintainer')?.act).toMatch(/^Weekly budget spent.* until Monday 00:00$/)
  expect(cards.get('queue-manager')).toMatchObject({ stateWords: 'Awake', act: 'Stale waits 28 to 3' })
})

describe('the moves', () => {
  const spot = (place: string): Spot => ({ place, x: 0, y: 0 })

  test('who changed place moves, who is new comes from the queue, ten at most', () => {
    const before = new Map([['a', spot('building')]])
    const after = new Map([
      ['a', spot('checking')],
      ['c', spot('building')],
    ])
    expect(movedOf(before, after, spot('queue')).map((move) => [move.issue, move.from.place])).toEqual([
      ['a', 'building'],
      ['c', 'queue'],
    ])
    const at = (place: string) => new Map(Array.from({ length: 30 }, (_, i) => [String(i), spot(place)]))
    expect(movedOf(at('building'), at('checking'), spot('queue'))).toHaveLength(MOVES_MOST)
  })

  test('the picture stands without who sees what shipped, and says that was not read', () => {
    const map = flowMapFixture({ now: NOW })
    const unread = flowPicture(
      {
        map: { ...map, back: { ...map.back, rollbacks: null } },
        work: flowWorkFixture({ now: NOW }),
        now: nowFixture({ now: NOW }),
        seen: null,
      },
      NOW,
    )
    expect(unread.shipped.outs).toBeNull()
    expect(unread.shipped.total).toBe(picture().shipped.total)
    expect(unread.back.undone).toBeNull()
  })

  test('a watched change in proving is no agent at work', () => {
    const station = (id: string, dots: number) => ({ id, dots: Array.from({ length: dots }) }) as unknown as Station
    expect(agentsAtWork([station('building', 1), station('proving', 5)])).toBe(1)
  })

  test('a change first seen once it is live moved unseen', () => {
    const after = new Map([
      ['a', spot('proving')],
      ['b', spot('shipped')],
    ])
    expect(movedOf(new Map(), after, spot('queue'))).toEqual([])
  })

  test('a change that ships leaves its station for proving', () => {
    const work = flowWorkFixture({ now: NOW })
    const issue = work.agents.find((agent) => agent.station === 'going_live')?.issue ?? ''
    const moved = movedOn(work, issue, 'live')
    const { stations } = flowPicture(
      { map: flowMapFixture({ now: NOW }), work: moved, now: nowFixture({ now: NOW }), seen: null },
      NOW,
    )
    const at = (id: string) => stations.find((station) => station.id === id)?.dots.map((dot) => dot.issue) ?? []
    expect(at('proving')).toContain(issue)
    expect(at('going_live')).not.toContain(issue)
  })
})

test('a list says what it leaves out', () => {
  const view = flowListView({ ...flowListFixture('plans', NOW), total: 300 }, NOW)
  expect(view.rest).toBe('Not listed: 286 older and 2 of other work')
  expect(view.rows[3]).toMatchObject({ number: null })
  expect(view.rows[3]?.words).toContain('led to no work')
})
