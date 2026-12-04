import { expect, test } from 'bun:test'
import { pulseReasonOf, pulseStateOf } from '@software-factory/contract'
import { tableCodec } from 'basalt-ui/table'
import { readyBreakdown, stuckOf, stuckVerdict, workSearchOf } from '../src/lib/work.ts'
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
  expect(of('watching', null, null)).toEqual(['running', 'watching'])
  expect(of('waiting', 'decision', null)).toEqual(['waiting', 'decision'])
  expect(of('queued', null, 'tests')).toEqual(['ready', 'tests'])
  expect(of('queued', null, 'chain')).toEqual(['held', 'chain'])
  expect(of('queued', null, null)).toEqual(['ready', 'none'])
  expect(of('settling', null, null)).toEqual(['ready', 'settling'])
})

test('with no limit the Ready work is counted by reason, and the stuck Issues are the ones the server names', () => {
  expect(
    readyBreakdown([
      { state: 'ready', reason: 'none' },
      { state: 'ready', reason: 'tests' },
      { state: 'ready', reason: 'tests' },
      { state: 'held', reason: 'chain' },
    ]),
  ).toBe('2 test slots, 1 next in line')
  expect(readyBreakdown([])).toBe('')
  expect(
    stuckOf([
      { kind: 'stalled', issue: 'issue_12', project: 'argo', words: 'the lead has stalled (wall) for 3 h' },
      { kind: 'red', issue: null, project: 'argo', words: 'argo has 1 open incident in production' },
    ]),
  ).toEqual([{ number: 12, words: 'the lead has stalled (wall) for 3 h' }])
  // a drain names no Issue, and still keeps the Held cell from saying all is well
  expect(stuckOf([{ kind: 'hold', issue: null, project: 'argo', words: 'argo drains 3 Issues' }])).toEqual([
    { number: null, words: 'argo drains 3 Issues' },
  ])
  expect(stuckVerdict('held', 0, 1)).toEqual({ tone: 'warn', label: 'an old drain' })
  expect(stuckVerdict('held', 0, 0)).toEqual({ tone: 'good', label: 'none stuck' })
})

test('what the Pulse can call stuck sits in the state whose cell counts it', () => {
  // a stall is always the stored state `waiting`; a hold that names its Issue is a chain or a Spec
  expect(pulseStateOf({ state: 'waiting', queueKind: null })).toBe('waiting')
  for (const queueKind of ['chain', 'spec'] as const) expect(pulseStateOf({ state: 'queued', queueKind })).toBe('held')
})

test('an old Pulse address is a view of Work; the bare Pulse is itself', () => {
  expect(workSearchOf({ show: 'held' })).toEqual({ state: 'held' })
  expect(workSearchOf({ state: 'checking', project: 'argo', series: 'shipped', peek: 'issue:3' })).toEqual({
    project: 'argo',
    peek: 'issue:3',
    state: 'running',
    reason: 'watching',
  })
  expect(workSearchOf({ origin: 'feedback' })).toEqual({ origin: 'feedback' })
  expect(workSearchOf({ show: '', project: '', series: 'running' })).toBeNull()
})
