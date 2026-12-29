import { expect, test } from 'bun:test'
import { pulseReasonOf, pulseStateOf } from '@software-factory/contract'
import { tableCodec } from 'basalt-ui/table'
import { inTab, workSearchOf, workTabSearch } from '../src/lib/work.ts'
import { shortFilterParams } from '../src/lib/work-url.ts'

const codec = shortFilterParams(
  tableCodec({ kinds: { state: 'status', reason: 'status' }, options: {}, defaults: {}, prefix: '' }),
)

test('the address names a filter by its column, and reads it back', () => {
  const state = codec.decode('table', { state: 'ready', reason: 'tests', q: 'export' })
  expect(state?.request.filters.map((filter) => [filter.id, filter.values])).toEqual([
    ['state', ['ready']],
    ['reason', ['tests']],
  ])
  const written = codec.encode('table', state ?? codec.fallback)
  expect(written).toMatchObject({ state: 'ready', reason: 'tests', q: 'export' })
  expect(codec.params('table')).toEqual(expect.arrayContaining(['state', 'reason', 'q', 'sort']))
  expect(codec.params('table')).not.toContain('f.state')
  expect(codec.decode('table', { peek: 'issues/1' })).toBeUndefined()
})

test('one rule gives each open Issue its Pulse state and reason', () => {
  const of = (state: string, waitReason: string | null, queueKind: string | null) => {
    const issue = { state, waitReason, queueKind }
    return [pulseStateOf(issue), pulseReasonOf(issue)]
  }
  expect(of('working', null, null)).toEqual(['running', 'working'])
  expect(of('watching', null, null)).toEqual(['proving', 'watching'])
  expect(of('waiting', 'decision', null)).toEqual(['waiting', 'decision'])
  expect(of('queued', null, 'tests')).toEqual(['ready', 'tests'])
  expect(of('queued', null, 'chain')).toEqual(['held', 'chain'])
  expect(of('queued', null, null)).toEqual(['ready', 'none'])
  expect(of('settling', null, null)).toEqual(['ready', 'settling'])
})

test('each tab lists its states, and the chain every open Issue', () => {
  const tabs = (state: 'running' | 'proving' | 'waiting' | 'ready' | 'held' | 'closed') =>
    (['moving', 'held', 'done', 'chain'] as const).filter((tab) => inTab({ state }, tab))
  expect(tabs('running')).toEqual(['moving', 'chain'])
  expect(tabs('proving')).toEqual(['moving', 'chain'])
  expect(tabs('waiting')).toEqual(['moving', 'chain'])
  expect(tabs('ready')).toEqual(['moving', 'chain'])
  expect(tabs('held')).toEqual(['held', 'chain'])
  expect(tabs('closed')).toEqual(['done'])
})

test('an old Pulse address is a view of Work; the bare Pulse is itself', () => {
  expect(workSearchOf({ show: 'held' })).toEqual({ as: 'held' })
  expect(workSearchOf({ show: 'running' })).toEqual({ state: 'running' })
  expect(workSearchOf({ state: 'closed' })).toEqual({ as: 'done' })
  expect(workSearchOf({ state: 'checking', project: 'argo', series: 'shipped', peek: 'issue:3' })).toEqual({
    project: 'argo',
    peek: 'issue:3',
    state: 'proving',
  })
  expect(workSearchOf({ origin: 'feedback' })).toEqual({ origin: 'feedback' })
  expect(workSearchOf({ show: '', project: '', series: 'running' })).toBeNull()
})

test('the retired list, board and state forms of an address lead to the tab that holds them', () => {
  // right as it is: no redirect
  expect(workTabSearch({})).toBeNull()
  expect(workTabSearch({ as: 'chain', state: 'held' })).toBeNull()
  expect(workTabSearch({ as: 'held' })).toBeNull()
  expect(workTabSearch({ state: 'ready,waiting', project: 'argo' })).toBeNull()
  // as=list and as=board are the Moving tab, with the filters they carried
  expect(workTabSearch({ as: 'list', project: 'argo' })).toEqual({ project: 'argo' })
  expect(workTabSearch({ as: 'board', state: 'waiting' })).toEqual({ state: 'waiting' })
  // a filter naming only Held, or only Closed, is that tab (a reason of Held stays, none of Done)
  expect(workTabSearch({ state: 'held', reason: 'chain', peek: 'issues/3' })).toEqual({
    as: 'held',
    reason: 'chain',
    peek: 'issues/3',
  })
  expect(workTabSearch({ as: 'board', state: 'closed', reason: 'tests' })).toEqual({ as: 'done' })
  // Moving lists the other states: Held beside them drops out of the filter
  expect(workTabSearch({ state: 'ready,held' })).toEqual({ state: 'ready' })
  // a state no list has is no filter
  expect(workTabSearch({ state: 'nope' })).toEqual({})
})
