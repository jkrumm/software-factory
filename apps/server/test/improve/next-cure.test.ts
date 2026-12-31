import { describe, expect, test } from 'bun:test'
import type { CureLimit } from '@software-factory/contract'
import {
  chooseCure,
  type Cure,
  type CureIssue,
  findingCure,
  type JudgedHour,
  type PresentLimit,
  shownCure,
  standingLimits,
} from '../../src/domains/improve/next-cure.ts'
import type { IssueId } from '../../src/kernel/ids.ts'

const MINUTE = 60_000
const NOW = new Date('2026-12-25T10:30:00.000Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * MINUTE)
const id = (n: number) => `issue_${n}` as IssueId

const present = (over: Partial<PresentLimit> = {}): PresentLimit => ({
  kind: 'memory',
  project: null,
  since: ago(60),
  seenAt: ago(1),
  ...over,
})
const hours = (...kinds: string[]): JudgedHour[] =>
  kinds.map((kind, i) => ({ hour: ago(150 + i * 60), kind, project: null }))
const memory: CureLimit = { kind: 'memory', project: null }
const cure = (n: number, over: Partial<CureLimit> = {}): Cure => ({ issue: id(n), ...memory, ...over })
const choose = (over: Partial<Parameters<typeof chooseCure>[0]> = {}) =>
  chooseCure({
    limits: [memory],
    cures: [cure(1)],
    autoOpen: false,
    free: new Set([id(1), id(2)]),
    undone: new Set(),
    ...over,
  })

describe('which limit has stood long enough', () => {
  test('60 minutes of the present one, not 59', () => {
    expect(standingLimits({ now: NOW, present: present({ since: ago(59) }), hours: [] })).toEqual([])
    expect(standingLimits({ now: NOW, present: present(), hours: [] })).toEqual([memory])
  })

  test('two of the last three judged hours, not one, and not old ones', () => {
    expect(standingLimits({ now: NOW, present: null, hours: hours('memory', 'idle', 'memory') })).toEqual([memory])
    expect(standingLimits({ now: NOW, present: null, hours: hours('memory', 'idle', 'ramp', 'memory') })).toEqual([])
    const old = hours('memory', 'memory').map((h) => ({ ...h, hour: ago(600) }))
    expect(standingLimits({ now: NOW, present: null, hours: old })).toEqual([])
  })

  test('one hour of each of two merge lines is no standing limit', () => {
    const merges = ['a', 'b'].map((project, i) => ({ hour: ago(150 + i * 60), kind: 'merge', project }))
    expect(standingLimits({ now: NOW, present: null, hours: merges })).toEqual([])
  })

  test('the present one first; a stale look and a limit nothing repairs count for nothing', () => {
    const both = standingLimits({ now: NOW, present: present({ kind: 'processor' }), hours: hours('memory', 'memory') })
    expect(both.map((limit) => limit.kind)).toEqual(['processor', 'memory'])
    expect(standingLimits({ now: NOW, present: present({ seenAt: ago(16) }), hours: [] })).toEqual([])
    expect(standingLimits({ now: NOW, present: present({ kind: 'idle' }), hours: [] })).toEqual([])
  })
})

describe('which Issue gets the place', () => {
  test('of two cures the oldest', () => {
    expect(choose({ cures: [cure(2), cure(1)] })?.issue).toBe(id(1))
  })

  test('one held by a date is not free, so the next is taken', () => {
    expect(choose({ cures: [cure(1), cure(2)], free: new Set([id(2)]) })?.issue).toBe(id(2))
  })

  test('none while an automatic entry is open', () => {
    expect(choose({ autoOpen: true })).toBeNull()
  })

  test('an undone one is not chosen again', () => {
    expect(choose({ undone: new Set([id(1)]) })).toBeNull()
  })

  test('a limit without a cure, and a cure of another project', () => {
    expect(choose({ limits: [{ kind: 'ci', project: null }] })).toBeNull()
    const merge: CureLimit = { kind: 'merge', project: 'basalt-ui' }
    expect(choose({ limits: [merge], cures: [cure(1, { kind: 'merge', project: 'argo' })] })).toBeNull()
    expect(choose({ limits: [merge], cures: [cure(1, { kind: 'merge', project: 'basalt-ui' })] })?.issue).toBe(id(1))
    expect(choose({ limits: [merge], cures: [cure(1, { kind: 'merge' })] })?.issue).toBe(id(1))
  })
})

test('what a finding cures is read from its figure', () => {
  expect(findingCure('queued_minutes', 'memory')?.kind).toBe('memory')
  expect(findingCure('queued_minutes', 'account')?.kind).toBe('accounts')
  expect(findingCure('queued_minutes', 'claim')).toBeNull()
  for (const kpi of ['kept_home_minutes', 'slot_minutes_per_issue'])
    expect(findingCure(kpi, '*')?.kind).toBe('processor')
  for (const kpi of ['step_peak_mib', 'process_growth_mib', 'tenant_class_mib', 'tenant_growth_mib'])
    expect(findingCure(kpi, '*')?.kind).toBe('memory')
  expect(findingCure('ci_gate_minutes', 'ci.yml')?.kind).toBe('ci')
  expect(findingCure('lost_minutes', 'x')).toBeNull()
  expect(findingCure('failed_run_minutes', '*')).toBeNull()
})

test('the read names what is next, then built, then shipped, then waiting; the others are the open rest', () => {
  const issue = (n: number, state: CureIssue['state']): CureIssue => ({
    issue: id(n),
    state,
    since: state === 'live' ? ago(n) : null,
    auto: false,
    undone: false,
  })
  const shown = shownCure([issue(1, 'waiting'), issue(2, 'live'), issue(3, 'building'), issue(4, 'next')])
  expect(shown.cure?.issue).toBe(id(4))
  expect(shown.others.map((one) => one.issue)).toEqual([id(1), id(3)])
  expect(shownCure([])).toEqual({ cure: null, others: [] })
})
