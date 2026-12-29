import { describe, expect, test } from 'bun:test'
import { flowListFixture, flowMapFixture, flowWorkFixture, movedOn } from '../../../tests/e2e/flow-map-fixture.ts'
import { type Spot, movedOf, MOVES_MOST } from '../src/lib/flow-moves.ts'
import { drawingOf, flowListView, flowPicture } from '../src/lib/flow-room.ts'

const NOW = Date.parse('2026-12-26T14:10:00Z')
const picture = (fixture = {}, acts = new Set<string>()) =>
  flowPicture(flowMapFixture({ now: NOW, ...fixture }), flowWorkFixture({ now: NOW, ...fixture }), acts, NOW)

describe('the head', () => {
  test('names the jam with its count, its oldest and the usual', () => {
    const { jam } = picture({ jam: true }).head
    expect(`${jam?.count} ${jam?.words}`).toBe(
      '9 changes at landing are over their usual 8 minutes, the longest 31 minutes',
    )
  })

  test('says that everything moves, or that nothing is at work', () => {
    expect(picture().head).toEqual({ jam: null, words: 'Everything moves' })
    expect(picture({ quiet: true }).head.words).toBe('Nothing is at work')
  })

  test('a jam the newer answer no longer holds is none', () => {
    const map = flowMapFixture({ now: NOW, jam: true })
    expect(flowPicture(map, flowWorkFixture({ now: NOW }), new Set(), NOW).head.jam).toBeNull()
  })

  test('one change alone, and a usual stay of seconds', () => {
    const map = flowMapFixture({ now: NOW, jam: true })
    const work = flowWorkFixture({ now: NOW, jam: true })
    const landing = work.agents.filter((agent) => agent.station === 'landing').slice(0, 1)
    const stations = map.stations.map((one) =>
      one.station === 'landing' ? { ...one, usualMinutes: 0.6, over: 1 } : one,
    )
    const { jam } = flowPicture({ ...map, stations }, { ...work, agents: landing }, new Set(), NOW).head
    expect(jam?.words).toBe('change at landing is over its usual under a minute, at 31 minutes')
  })
})

describe('the picture', () => {
  test('a square per agent, all 60 of them, and the changes that are live', () => {
    const { stations, live } = picture({ crowd: true })
    expect(stations.reduce((sum, station) => sum + station.squares.length, 0)).toBe(60)
    expect(live.squares).toHaveLength(15)
    expect(live.proving).toBe(3)
  })

  test('the queue draws one square for several past its room, and a dash before it was read', () => {
    expect(picture().queue).toMatchObject({ count: '147', each: 1, ready: 92, later: 55 })
    const map = flowMapFixture({ now: NOW })
    const with_ = (count: number | null) => ({
      ...map,
      stations: map.stations.map((one) => (one.station === 'can_start' ? { ...one, count } : one)),
    })
    const work = flowWorkFixture({ now: NOW })
    expect(flowPicture(with_(500), work, new Set(), NOW).queue).toMatchObject({ each: 4, ready: 125, later: 14 })
    expect(flowPicture(with_(null), work, new Set(), NOW).queue.count).toBeNull()
  })

  test('the standing agents in the order of the flow, a paused one with its reason and its end', () => {
    const { standing } = picture()
    expect(standing.map((panel) => panel.region)).toEqual(['sources', 'queue', 'building'])
    const cards = new Map(standing.flatMap((panel) => panel.cards).map((card) => [card.id, card]))
    expect(cards.get('basalt-maintainer')?.reason).toMatch(/^Weekly budget spent.* until Monday 00:00$/)
    expect(cards.get('queue-manager')).toMatchObject({ stateWords: 'Awake', reason: null })
    expect(cards.get('queue-manager')?.line).toBe('Stale waits 28 to 3')
    const map = flowMapFixture({ now: NOW })
    const paused = map.standing.map((one) =>
      one.id === 'queue-manager' ? { ...one, state: 'paused' as const, reason: 'too loud' } : one,
    )
    const again = flowPicture({ ...map, standing: paused }, flowWorkFixture({ now: NOW }), new Set(), NOW)
    expect(again.standing[1]?.cards.find((card) => card.id === 'queue-manager')?.reason).toBe(
      'Too loud, until someone resumes it',
    )
  })
})

describe('the drawing', () => {
  test('every stream is as wide as its count, on one scale, and they fit', () => {
    const drawing = drawingOf(picture())
    // the right edge of a stream: from its top to its bottom
    const high = (id: string) => {
      const path = drawing.streams.find((stream) => stream.id === id)?.path ?? ''
      const [top = 0, bottom = 0] = [...path.matchAll(/100,([\d.]+)/g)].map((match) => Number(match[1]))
      return bottom - top
    }
    expect(high('plans') / high('chats')).toBeCloseTo(151 / 19)
    expect(drawing.streams.filter((stream) => stream.none)).toEqual([])
    expect(drawingOf(picture({ quiet: true })).streams.every((stream) => stream.none)).toBe(true)
  })

  test('the columns fill the width', () => {
    const { belt, panels } = drawingOf(picture())
    for (const tracks of [belt, panels])
      expect(tracks.split(' ').reduce((sum, track) => sum + Number.parseFloat(track), 0)).toBeCloseTo(100, 0)
  })
})

describe('the moves', () => {
  const spot = (place: string): Spot => ({ place, x: 0, y: 0 })
  const queue = spot('queue')

  test('who changed place moves, who stands does not, who is new comes from the queue', () => {
    const before = new Map([
      ['a', spot('building')],
      ['b', spot('landing')],
    ])
    const after = new Map([
      ['a', spot('checking')],
      ['b', spot('landing')],
      ['c', spot('building')],
      ['d', spot('live')],
    ])
    expect(movedOf(before, after, queue).map((move) => [move.issue, move.from.place])).toEqual([
      ['a', 'building'],
      ['c', 'queue'],
    ])
  })

  test('ten at most', () => {
    const at = (place: string) => new Map(Array.from({ length: 30 }, (_, i) => [String(i), spot(place)]))
    expect(movedOf(at('building'), at('checking'), queue)).toHaveLength(MOVES_MOST)
  })

  test('a change that ships leaves its station for live', () => {
    const work = flowWorkFixture({ now: NOW })
    const issue = work.agents.find((agent) => agent.station === 'going_live')?.issue ?? ''
    const { stations, live } = flowPicture(flowMapFixture({ now: NOW }), movedOn(work, issue, 'live'), new Set(), NOW)
    expect(live.squares.map((square) => square.issue)).toContain(issue)
    expect(stations.flatMap((station) => station.squares).map((square) => square.issue)).not.toContain(issue)
  })
})

test('a list says what it leaves out', () => {
  const view = flowListView({ ...flowListFixture('plans', NOW), total: 300 }, NOW)
  expect(view.rest).toBe('Not listed: 286 older and 2 of other work')
  expect(view.rows[3]).toMatchObject({ number: null })
  expect(view.rows[3]?.words).toContain('led to no work')
})
