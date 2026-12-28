import { expect, test } from 'bun:test'
import type { LimitParts } from '@software-factory/contract'
import { heldTotals, type MergeReading, restOf, triedAgainst } from '../../src/domains/improve/bottleneck.ts'

const parts = (patch: Partial<LimitParts> = {}): LimitParts => ({
  sets: 10,
  waiting: 5,
  kinds: { memory: { first: 30, any: 30 }, window: { first: 3, any: 3 } },
  projects: {},
  lanes: [],
  leading: 'memory',
  merge: { project: 'app', minutes: 12.4 },
  ci: { minutesAtCap: 0, cap: 40, unreadRuns: 0 },
  ...patch,
})

test('the rest is every other limit with its figure of the same hour', () => {
  const rest = restOf('processor', parts())
  expect(rest.map((one) => one.kind)).toEqual(['memory', 'accounts', 'places', 'merge', 'ci', 'ramp'])
  expect(Object.fromEntries(rest.map((one) => [one.kind, one.figure]))).toMatchObject({
    memory: 'held 3 Issues in line',
    accounts: 'held less than 1 Issue in line',
    places: 'held nothing',
    merge: 'held 12 min of the hour while others waited',
    ci: 'never at its 40 jobs',
  })
  expect(restOf('memory', parts({ sets: 0 }))).toEqual([])
})

test('hours that no limit held are not counted, and the most come first', () => {
  expect(heldTotals(['merge', 'idle', null, 'processor', 'processor', 'quiet', 'unknown'])).toMatchObject([
    { kind: 'processor', hours: 2 },
    { kind: 'merge', hours: 1 },
  ])
})

test('a change was tried against a limit by its cure Issue, or by the kind and project it names', () => {
  const change = (limit: string | null, project: string | null = 'factory', issue: string | null = null) => ({
    limit,
    project,
    issue,
    figure: 'merge wait' as string | null,
  })
  const cures = new Set(['issue_7'])
  const merge = { kind: 'merge', project: 'app' } as const
  // a cure built in another repo still counts
  expect(triedAgainst(change(null, 'factory', 'issue_7'), merge, cures)).toBe(true)
  expect(triedAgainst(change('merge:app'), merge, cures)).toBe(true)
  expect(triedAgainst(change('merge window', 'app'), merge, cures)).toBe(true)
  expect(triedAgainst(change('merge window'), merge, cures)).toBe(false)
  expect(triedAgainst(change('merge:other', 'app'), merge, cures)).toBe(false)
  expect(triedAgainst(change('slots'), { kind: 'places', project: null }, cures)).toBe(true)
  expect(triedAgainst(change('memory'), { kind: 'processor', project: null }, cures)).toBe(false)
  expect(triedAgainst(change(null), merge, cures)).toBe(false)
  expect(triedAgainst({ ...change(null, 'factory', 'issue_7'), figure: '' }, merge, cures)).toBe(false)
})

test('the merge line of a running hour says what it measured, and "never" only of an hour that is over', () => {
  const merge = (reading: MergeReading, p: LimitParts) =>
    restOf('processor', p, reading).find((one) => one.kind === 'merge')?.figure
  const quiet = parts({ merge: null })
  expect(merge('running', quiet)).toBe('nobody waited so far this hour')
  expect(merge('over', quiet)).toBe('never full')
  expect(merge('running', parts())).toBe('held 12 min of the hour while others waited')
})

test('a merge line that could not be read is not known, and never "never full"', () => {
  const merge = (p: LimitParts) => restOf('processor', p, 'unread').find((one) => one.kind === 'merge')?.figure
  expect(merge(parts({ merge: null }))).toBe('not known: the merge lines did not answer')
  expect(merge(parts())).toBe('at least 12 min of the hour while others waited')
})
