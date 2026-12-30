import { describe, expect, test } from 'bun:test'
import { atWorkFixture } from '../../../tests/e2e/now-fixture.ts'
import { queueFixture } from '../../../tests/e2e/queue-fixture.ts'
import {
  CAUSES,
  cannotGroups,
  chainPicks,
  closedItems,
  readsOf,
  workItems,
  workSentence,
} from '../src/lib/work-list.ts'
import type { WorkRow } from '../src/lib/work.ts'
import { oldWorkSearch, productFilterOfRepos } from '../src/lib/work-url.ts'

const NOW = Date.parse('2026-12-26T14:10:00Z')
const work = atWorkFixture({ now: NOW, stations: { building: 2, landing: 1 }, proving: 1, aside: 1 })
const queue = queueFixture()
const BOTH = { agents: true, queue: true }
const items = workItems({ work, queue, matters: [], closed: [] }, NOW)

describe('the one list of Work', () => {
  test('holds every change once, in the order of its station', () => {
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length)
    const stations = items.map((item) => item.station)
    expect(stations.indexOf('building')).toBeLessThan(stations.indexOf('can_start'))
    expect(stations.lastIndexOf('can_start')).toBeLessThan(stations.indexOf('aside'))
  })

  test('counts what cannot start yet by cause, the largest first, as the queue does', () => {
    const groups = cannotGroups(items)
    const counts = groups.map((group) => group.count)
    expect(counts).toEqual(counts.toSorted((a, b) => b - a))
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(queue.counts?.cannotYet ?? -1)
  })

  test('puts a change he put first at the head of what can start', () => {
    const [, second] = (queue.entries ?? []).filter((entry) => entry.canStart && !entry.next)
    if (!second) throw new Error('the fixture has no second entry')
    const next = { at: new Date(NOW).toISOString(), auto: false, why: 'x' }
    const entries = (queue.entries ?? []).map((entry) => (entry.issue === second.issue ? { ...entry, next } : entry))
    const moved = workItems({ work, queue: { ...queue, entries }, matters: [], closed: [] }, NOW)
    const order = moved.filter((item) => item.station === 'can_start').map((item) => item.id)
    const held = entries.filter((entry) => entry.canStart && !entry.next).map((entry) => entry.issue)
    expect(held.every((id) => order.indexOf(second.issue) < order.indexOf(id))).toBe(true)
  })

  test('gives no rows for a read it did not get, and keeps the others', () => {
    const without = workItems({ work, queue: undefined, matters: [], closed: [] }, NOW)
    expect(without.some((item) => item.station === 'can_start' || item.station === 'cannot')).toBe(false)
    expect(without.some((item) => item.station === 'building')).toBe(true)
  })

  test('says what is stuck first', () => {
    const [agent] = work.agents
    if (!agent) throw new Error('the fixture has no agent')
    const stuck = { ...work, agents: [{ ...agent, stuck: true }] }
    expect(workSentence(workItems({ work: stuck, queue, matters: [], closed: [] }, NOW), BOTH)).toBe(
      `${agent.short} is stuck, the rest moves`,
    )
  })

  test('says nothing of a part it did not read', () => {
    expect(workSentence([], { agents: false, queue: true })).toBe('Work')
    expect(workSentence([], { agents: true, queue: false })).toBe('No agent is at work')
  })

  test('names a closed change by its product, so its filter keeps it', () => {
    const since = new Date(NOW).toISOString()
    const row = {
      id: 'issue_9',
      number: 9,
      title: 'x',
      project: 'basalt-ui-repo',
      since,
      reason: null,
      state: 'closed',
    }
    const [closed] = closedItems([row as unknown as WorkRow], () => 'Basalt UI')
    expect(closed?.product).toBe('Basalt UI')
  })

  test('names a row of no product as the server names a queued one, so one filter keeps both', () => {
    const nameless = {
      ...work,
      agents: work.agents.map((agent) => ({ ...agent, product: null })),
      proving: [],
      aside: [],
    }
    const rows = workItems({ work: nameless, queue: undefined, matters: [], closed: [] }, NOW)
    expect([...new Set(rows.map((row) => row.product))]).toEqual(['Other work'])
  })

  test('carries every project of an old address over as its product', () => {
    const productOf = (repo: string) => ({ 'argo-web': 'Argo', argo: 'Argo' })[repo] ?? 'Other work'
    expect(productFilterOfRepos('argo,argo-web,secret', productOf, false)).toBe('Argo,Other work')
    expect(productFilterOfRepos('argo,secret', productOf, true)).toBe('Argo,secret')
  })

  test('picks the changes of a repo of no product into the chain by the repo its filter names', () => {
    const productOf = () => 'Other work'
    const picks = chainPicks({ ids: new Set(['issue_1']), productsOnly: true, products: ['secret'], productOf })
    expect(picks({ id: 'issue_2', kind: 'issue', repo: 'secret' })).toBe(true)
    expect(picks({ id: 'secret/row', kind: 'row', repo: 'secret' })).toBe(true)
    expect(picks({ id: 'issue_1', kind: 'issue', repo: 'argo' })).toBe(true)
    expect(picks({ id: 'issue_3', kind: 'issue', repo: 'argo' })).toBe(false)
  })

  test('says nothing is there only when every read a row can come from answered', () => {
    const ok = { answered: true, failed: false }
    expect(readsOf([ok, ok], false)).toEqual({ state: 'answered' })
    expect(readsOf([ok, { answered: false, failed: false }], false)).toEqual({ state: 'loading' })
    expect(readsOf([ok, { answered: false, failed: true }], false).state).toBe('failed')
    expect(readsOf([ok, { answered: true, failed: true }], false).state).toBe('answered')
    expect(readsOf([ok, ok], true).state).toBe('failed')
  })

  test('lists a change that asks him once, under Asks you', () => {
    const [agent] = work.agents
    if (!agent) throw new Error('the fixture has no agent')
    const matter = { id: 'need_1', about: [agent.issue], act: 'Say yes', product: null, place: '', minutes: null }
    const calm = { ...work, agents: [{ ...agent, stuck: false }] }
    const rows = workItems({ work: calm, queue, matters: [matter as never], closed: [] }, NOW)
    const number = Number(agent.issue.replace('issue_', ''))
    const [row, ...more] = rows.filter((one) => one.number === number)
    // it stands under Asks you and still answers the filter of its station
    expect([row?.asks, row?.heads, more.length]).toEqual([true, [agent.station, 'asks'], 0])
  })

  test('keeps a stuck change that asks him under Stuck', () => {
    const [agent] = work.agents
    if (!agent) throw new Error('the fixture has no agent')
    const matter = { id: 'need_1', about: [agent.issue], act: 'Say yes', product: null, place: '', minutes: null }
    const stuck = { ...work, agents: [{ ...agent, stuck: true }] }
    const rows = workItems({ work: stuck, queue, matters: [matter as never], closed: [] }, NOW)
    const number = Number(agent.issue.replace('issue_', ''))
    expect(rows.filter((row) => row.number === number).map((row) => [row.id, row.stuck, row.detail])).toEqual([
      [agent.issue, true, 'Say yes'],
    ])
    expect(workSentence(rows, BOTH)).toBe(`${agent.short} is stuck, the rest moves`)
  })

  test('keeps the Stuck head longest first when one of it asks', () => {
    const [agent] = work.agents
    if (!agent) throw new Error('the fixture has no agent')
    const long = { ...agent, issue: 'issue_901', stuck: true, hereMinutes: 60 }
    const short = { ...agent, issue: 'issue_902', stuck: true, hereMinutes: 30 }
    const matter = { id: 'need_1', about: [long.issue], act: 'Say yes', product: null, place: '', minutes: null }
    const both = { ...work, agents: [short, long] }
    const rows = workItems({ work: both, queue, matters: [matter as never], closed: [] }, NOW)
    expect(rows.filter((row) => row.stuck).map((row) => row.number)).toEqual([901, 902])
  })

  test('marks every change a matter is about', () => {
    const [agent] = work.agents
    if (!agent) throw new Error('the fixture has no agent')
    const two = {
      ...work,
      agents: [
        { ...agent, stuck: false, issue: 'issue_901' },
        { ...agent, stuck: false, issue: 'issue_902' },
      ],
    }
    const about = ['issue_901', 'issue_902']
    const matter = { id: 'need_1', about, act: 'Say yes', product: null, place: '', minutes: null }
    const rows = workItems({ work: two, queue, matters: [matter as never], closed: [] }, NOW)
    expect(rows.filter((row) => row.asks).map((row) => [row.number, row.detail])).toEqual([
      [901, 'Say yes'],
      [902, 'Say yes'],
    ])
    expect(rows.some((row) => row.id === 'matter_need_1')).toBe(false)
  })

  test('opens the matter, not a change, from a matter about a change that is not listed', () => {
    const matter = { id: 'need_1', about: ['issue_999'], act: 'Say yes', product: null, place: '', minutes: null }
    const rows = workItems({ work, queue, matters: [matter as never], closed: [] }, NOW)
    expect(rows.find((row) => row.id === 'matter_need_1')?.number).toBeNull()
  })

  test('keeps the filters of the lists that are gone', () => {
    expect(oldWorkSearch({ as: 'done' }, CAUSES)).toEqual({ station: 'closed' })
    expect(oldWorkSearch({ state: 'ready,proving', peek: 'issues/3' }, CAUSES)).toEqual({
      station: 'can_start,proving',
      peek: 'issues/3',
    })
    expect(oldWorkSearch({ station: 'landing', product: 'Argo' }, CAUSES)).toBeNull()
  })
})
