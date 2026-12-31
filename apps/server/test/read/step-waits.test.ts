import { describe, expect, test } from 'bun:test'
import type { PlanGraphNode } from '@software-factory/contract'
import { holdWords, stepHoldWords, waitsOf } from '../../src/read/step-waits.ts'

const queuedNode = (id: number): PlanGraphNode => ({
  id: `issue_${id}`,
  key: null,
  repo: 'software-factory',
  title: 'A queued change',
  short: 'a queued change',
  issue: id,
  state: 'queued',
  closed: false,
  outcome: null,
  closedAt: null,
  seat: null,
  root: null,
  gates: [],
  minutes: 1,
})

describe('stepHoldWords', () => {
  test.each([
    ['tests', 'its test place is taken'],
    ['aim', 'held back by the pace of starts'],
    ['window', 'held by subscriptions'],
    ['cap', 'held by subscriptions'],
    ['load', 'held by the host (host load)'],
  ])('%s reads as its own step sentence', (kind, words) => {
    expect(stepHoldWords(kind)).toBe(words)
  })
})

describe('waitsOf', () => {
  test.each([
    ['tests', 'its test place is taken, starts when the test line is short'],
    ['aim', 'held back by the pace of starts, starts when a running agent ends'],
    ['load', 'held by the host (host load), starts when the machine has room'],
  ] as const)('a queued step held by %s reads as one sentence', (kind, waits) => {
    const node = queuedNode(11)
    const queue = new Map([[node.id, { kind, message: '', opensAt: null }]])
    expect(waitsOf(node, queue, new Map()).waits).toBe(waits)
  })
})

describe('holdWords', () => {
  test('holdWords names a test place with held by; a queue line reads stepHoldWords instead', () => {
    expect(holdWords('tests')).toBe('held by its test place is taken')
  })
})
