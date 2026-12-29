import { expect, test } from 'bun:test'
import {
  OTHER_WORK,
  STORED_QUEUE_KINDS,
  WAIT_CAUSE_KINDS,
  WAIT_CAUSE_WORDS,
  WAIT_KINDS,
  WaitCause,
} from '@software-factory/contract'
import { type HeldReason, queuedCause, startedCause } from '../../src/read/wait-cause.ts'

const change = (id: string) => ({ kind: 'change' as const, id, short: id, title: id, product: 'Suite' })

/** The reasons that lead to a kind no bare stored kind reaches. */
const DETAILED: HeldReason[] = [
  { kind: 'chain', waitsFor: ['issue_1'] },
  { kind: 'chain', waitsFor: [], later: 'app/next' },
  { kind: 'gate', gate: 'owner', ref: 'gate_1' },
  { kind: 'gate', gate: 'pr', ref: '#12' },
  { kind: 'gate', gate: 'date' },
]

const queued = (reason: HeldReason) => queuedCause({ kind: reason.kind, reason, product: 'Suite', change })

test('every stored queue reason and every wait has a cause of a listed kind, and every listed kind is reached', () => {
  const causes = [
    queuedCause({ kind: null, product: 'Suite', change }),
    queuedCause({ kind: 'settling', product: 'Suite', change }),
    ...STORED_QUEUE_KINDS.map((kind) => queued({ kind })),
    ...DETAILED.map(queued),
    ...WAIT_KINDS.map((reason) => startedCause({ reason, after: ['issue_1'], product: 'Suite', change })),
  ]
  for (const cause of causes) expect(() => WaitCause.parse(cause)).not.toThrow()
  expect(new Set(causes.map((cause) => cause.kind))).toEqual(new Set(WAIT_CAUSE_KINDS))
  expect(Object.keys(WAIT_CAUSE_WORDS)).toEqual([...WAIT_CAUSE_KINDS])
})

test('a wait on a release or a pull request alone names it, and a work repo keeps its name', () => {
  const gates = ['release:pkg@^2', 'pr:#12']
  expect(startedCause({ reason: 'dependency', after: [], gates, product: 'Suite', change })).toMatchObject({
    kind: 'elsewhere',
    on: [{ short: 'pkg@^2' }, { short: '#12' }],
  })
  const hidden = startedCause({ reason: 'dependency', after: [], gates, product: OTHER_WORK, change })
  expect(hidden.on.map((on) => on.short)).toEqual([OTHER_WORK, OTHER_WORK])
})

test('a closed blocker is not waited for, a review names its pull request, and his gate outweighs a date', () => {
  const gates = ['release:pkg@^2']
  const closed = () => true
  expect(
    startedCause({ reason: 'dependency', after: ['issue_1'], gates, closed, product: 'Suite', change }),
  ).toMatchObject({ kind: 'elsewhere', on: [{ short: 'pkg@^2' }] })
  expect(startedCause({ reason: 'external', holds: { id: '#7' }, product: 'Suite', change }).on).toMatchObject([
    { short: '#7' },
  ])
  expect(queued({ kind: 'date', gate: 'owner', ref: 'gate_1', opensAt: '2027-01-01T00:00:00Z' })).toMatchObject({
    kind: 'your_word',
    by: 'you',
    until: null,
  })
})

test('only his word ends a pause, a later plan, an owner gate and a question to him', () => {
  for (const kind of ['plan_paused', 'plan_later', 'drain'] as const) expect(queued({ kind }).by).toBe('you')
  expect(queued({ kind: 'gate', gate: 'owner', ref: 'gate_1' }).by).toBe('you')
  expect(startedCause({ reason: 'errand', product: 'Suite', change }).by).toBe('you')
  expect(queued({ kind: 'claim' })).toMatchObject({ kind: 'agents_at_once', by: 'machine', on: [{ id: 'Suite' }] })
})
