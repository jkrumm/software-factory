import { describe, expect, test } from 'bun:test'
import { MOVED_SAID_UNTIL } from '../src/lib/moved.ts'
import { leadsTo } from '../src/lib/old-addresses.ts'
import { ROOMS } from '../src/lib/rooms.ts'
import { PLACES, placeAt, viewTitle } from '../src/lib/views.ts'

const VIEWS = PLACES.flatMap((place) => place.views.map((view) => ({ ...view, place: place.id as string })))

describe('the places and their views', () => {
  test('a place keeps its own address for its first view, and no address is two views', () => {
    for (const { id, views } of PLACES) expect(views[0].to as string).toBe(`/${id}`)
    expect(new Set(VIEWS.map((view) => view.to)).size).toBe(VIEWS.length)
  })

  test('the header calls the first view by its place and the others by their name', () => {
    expect([
      viewTitle('/limits', 'Machines'),
      viewTitle('/limits/subscriptions', 'Subscriptions'),
      viewTitle('/', 'Overview'),
    ]).toEqual(['Limits', 'Subscriptions', 'Overview'])
  })

  test('every room but the Overview is a view of a place', () => {
    const outside = ROOMS.filter((room) => !VIEWS.some((view) => view.to === room.to)).map((room) => room.id)
    expect(outside).toEqual(['overview'])
  })

  test('a page stands in the place of its view, a page under a view too', () => {
    for (const { to, place } of VIEWS) expect(placeAt(to)?.id as string).toBe(place)
    expect(placeAt('/limits/machines/mini')?.id).toBe('limits')
    expect(placeAt('/results/changes/act-1')?.id).toBe('results')
    expect(placeAt('/artifacts/x')?.id).toBe('documents')
    expect([placeAt('/'), placeAt('/yours'), placeAt('/workshop'), placeAt('/chats/7/queue')]).toEqual([
      null,
      null,
      null,
      null,
    ])
  })
})

describe('an old address', () => {
  test('leads on once, with its filters', () => {
    for (const [from, search, to] of [
      ['/shipped/', { window: '7d' }, '/results'],
      ['/accounts', { account: 'me' }, '/limits/subscriptions'],
      ['/machines/mini', { at: 'x' }, '/limits/machines/mini'],
      ['/changes/act-1', {}, '/results/changes/act-1'],
      ['/flow', { list: 'plans' }, '/work/flow'],
    ] as const) {
      expect(leadsTo(from, search)).toEqual({ to, search })
      // no chain of redirects
      expect(leadsTo(to, search)).toBeNull()
    }
  })

  test('of Queued and At work leads to the one list, narrowed as the page was', () => {
    expect(leadsTo('/queue', { product: 'Argo' })).toEqual({
      to: '/work',
      search: { station: 'can_start,cannot', product: 'Argo' },
    })
    expect(leadsTo('/work/queued', { reason: 'date', all: true })).toEqual({
      to: '/work',
      search: { station: 'can_start,cannot', cause: 'date' },
    })
    // a reason the one list has no filter for is dropped
    expect(leadsTo('/work/queued', { reason: 'nonsense' })).toEqual({
      to: '/work',
      search: { station: 'can_start,cannot' },
    })
    expect(leadsTo('/at-work', { station: 'landing' })).toEqual({ to: '/work', search: { station: 'landing' } })
  })

  test('of the list that stood at /flow and of the chain leads to the List', () => {
    expect(leadsTo('/flow', { state: 'closed', peek: 'issues/3' })).toEqual({
      to: '/work',
      search: { as: 'done', peek: 'issues/3' },
    })
    expect(leadsTo('/flow', { q: 'mail' })).toEqual({ to: '/', search: {} })
  })

  test('of the tabs Chain and Figures opens the new home, and says what moved for one week', () => {
    const early = MOVED_SAID_UNTIL - 1
    const chain = expect.stringContaining('Chain is gone')
    const figures = expect.stringContaining('Figures is gone')
    for (const [from, search, hash, to, kept, moved] of [
      ['/work/chain', { product: 'argo' }, '', '/work', { product: 'argo' }, chain],
      ['/chain', { project: 'argo' }, '', '/work', { project: 'argo' }, chain],
      ['/work', { as: 'chain', q: 'mail' }, '', '/work', { q: 'mail' }, chain],
      ['/factory', { hours: '7d', series: 'shipped', peek: 'issues/3' }, '', '/limits', { peek: 'issues/3' }, figures],
      ['/capacity', { hours: '7d' }, '', '/limits', {}, figures],
      ['/throughput', { hours: '336' }, '', '/limits', {}, figures],
    ] as const) {
      expect(leadsTo(from, search, hash, early)).toEqual({ to, search: kept, moved })
      expect(leadsTo(from, search, hash, MOVED_SAID_UNTIL)).toEqual({ to, search: kept })
      expect(leadsTo(to, kept)).toBeNull()
    }
    expect(leadsTo('/factory', {}, 'projects', early)).toEqual({ to: '/products', search: {}, moved: figures })
    expect(leadsTo('/factory', {}, 'projects', MOVED_SAID_UNTIL)).toEqual({ to: '/products', search: {} })
  })

  test('of Needs you leads to Yours, with the matter it names', () => {
    expect(leadsTo('/needs-you', { item: 'errand_1' })).toEqual({ to: '/yours', search: { item: 'errand_1' } })
  })

  test('is none of today, nor a word an object answers to', () => {
    for (const { to } of VIEWS) expect(leadsTo(to, {})).toBeNull()
    for (const path of ['/', '/yours', '/issues/3', '/artifacts/x', '/projects/argo', '/constructor'])
      expect(leadsTo(path, {})).toBeNull()
  })
})
