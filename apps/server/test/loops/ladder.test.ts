import { expect, test } from 'bun:test'
import { ladderSpent } from '../../src/app/loops/steward.ts'
import type { Actor } from '../../src/kernel/events.ts'
import type { EventKind } from '../../src/domains/work/events.ts'
import type { Wait } from '../../src/domains/work/issue.ts'
import type { AppliedRecord } from '../../src/domains/work/machine.ts'

type Entry = [EventKind, Actor, Wait['reason'] | null, Record<string, unknown>?]

const log = (entries: Entry[]): AppliedRecord[] =>
  entries.map(([kind, actor, reason, payload = {}], at) => ({
    kind,
    actor,
    payload,
    at: new Date(at * 60_000),
    version: at + 1,
    transition: {
      from: 'working',
      to: reason ? 'waiting' : 'working',
      wait: reason ? ({ reason, since: at + 1, told: at + 1 } as Wait) : null,
      outcome: null,
    },
  }))

const rung: Entry[] = [
  ['stalled', 'lead', 'blocked'],
  ['deferred', 'steward', 'timer', { until: '2026-11-30T00:00:00Z' }],
  ['woken', 'factory', null],
]
const SPENT: Entry[] = [['admitted', 'factory', null], ...rung, ...rung, ...rung, ...rung, ...rung]
const again: Entry = ['stalled', 'lead', 'blocked']

test('spent after five rungs on the same cause, with nothing but stalls since', () => {
  expect(ladderSpent(log([...SPENT, again]), 'blocked')).toBe(true)
  expect(ladderSpent(log([...SPENT.slice(0, -3), again]), 'blocked')).toBe(false)
  expect(ladderSpent(log([...SPENT, ['stalled', 'factory', 'unreported']]), 'unreported')).toBe(false)
})

test('not spent once a person did anything, or the lead reported something else', () => {
  const since: Entry[] = [
    ['noted', 'owner', null],
    ['errand_turned_back', 'owner', null],
    ['answered', 'orchestrator', null],
    ['verdict_given', 'owner', null],
    ['submitted', 'lead', 'review'],
    ['shipped', 'lead', null],
  ]
  for (const entry of since) expect(ladderSpent(log([...SPENT, entry, again]), 'blocked')).toBe(false)
  expect(ladderSpent(log([...SPENT, ['noted', 'factory', null], again]), 'blocked')).toBe(true)
})
