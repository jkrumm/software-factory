import { describe, expect, test } from 'bun:test'
import { type BatchRule, batchDue, releaseNeedsRun } from '../../src/domains/quality/batch.ts'
import {
  type Release,
  bothHalves,
  expandOf,
  planRelease,
  releaseDue,
  releaseResult,
} from '../../src/domains/quality/release.ts'
import { type PlanInRepo, landedFor, togetherLine } from '../../src/kernel/plan-together.ts'
import type { IssueId } from '../../src/kernel/ids.ts'

const HOUR = 3_600_000
const NOW = new Date('2027-01-02T12:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)

const release = (extra: Partial<Release>): Release => ({
  key: 'release:app:1',
  repo: 'app',
  sha: 'old',
  reason: 'timer',
  startedAt: ago(HOUR),
  endedAt: ago(HOUR),
  outcome: 'live',
  wentBack: null,
  detail: null,
  ...extra,
})
const due = (releases: Release[], extra: Partial<Parameters<typeof releaseDue>[0]> = {}) =>
  releaseDue({ target: 'new', releases, cadenceMs: 2 * HOUR, atOnce: [], pastRefused: true, now: NOW, ...extra })
const urgent = [{ commit: 'new', reason: 'security' as const }]

describe('when a release leaves', () => {
  test('on the timer: the first at once, the next a cadence after the last one started', () => {
    expect(due([])).toBe('timer')
    expect(due([release({ startedAt: ago(2 * HOUR - 1) })])).toBeNull()
    expect(due([release({ startedAt: ago(2 * HOUR) })])).toBe('timer')
  })

  test('a release that never ran does not hold the next one back', () => {
    expect(due([release({ outcome: 'busy', startedAt: ago(1) }), release({ startedAt: ago(3 * HOUR) })])).toBe('timer')
  })

  test('at once for what may not wait', () => {
    expect(due([release({ startedAt: ago(1) })], { atOnce: urgent })).toBe('security')
  })

  test('never the refused commit again, not even at once', () => {
    const refused = release({ sha: 'new', outcome: 'refused', wentBack: true, startedAt: ago(9 * HOUR) })
    expect(due([refused], { atOnce: urgent })).toBeNull()
    expect(due([release({}), refused], { atOnce: urgent })).toBeNull()
  })

  test('after a red one that is still live only what may not wait leaves', () => {
    const stuck = release({ outcome: 'refused', wentBack: false, startedAt: ago(9 * HOUR) })
    expect(due([stuck])).toBeNull()
    expect(due([stuck], { atOnce: urgent })).toBe('security')
  })
})

describe('what a run comes to', () => {
  test.each([
    [{ deploy: 75, verify: null, back: null }, 'busy', null],
    [{ deploy: 2, verify: null, back: null }, 'refused', null],
    [{ deploy: 0, verify: null, back: null }, 'live', null],
    [{ deploy: 0, verify: 0, back: null }, 'live', null],
    [{ deploy: 0, verify: 2, back: 0 }, 'refused', true],
    [{ deploy: 0, verify: 2, back: 1 }, 'refused', false],
    [{ deploy: 0, verify: 2, back: null }, 'refused', false],
  ] as const)('%j is %s', (run, outcome, wentBack) => {
    expect(releaseResult({ ...run, log: '' })).toMatchObject({ outcome, wentBack })
  })
})

describe('the halves of a migration', () => {
  test('only the first line names the expand, with or without its directory', () => {
    expect(expandOf('-- contract: db/0001_add.sql')).toBe('0001_add.sql')
    expect(expandOf('--contract: 0001_add.sql ')).toBe('0001_add.sql')
    expect(expandOf('-- a contract: 0001_add.sql')).toBeNull()
    expect(expandOf('')).toBeNull()
  })

  test('a contract whose expand is live already leaves', () => {
    const drop = { path: 'db/0002_drop.sql', firstLine: '-- contract: 0001_add.sql' }
    expect(bothHalves([drop])).toEqual([])
    expect(bothHalves([drop, { path: 'db/0001_add.sql', firstLine: '' }])).toEqual([
      { contract: 'db/0002_drop.sql', expand: 'db/0001_add.sql' },
    ])
  })
})

describe('the full run a release waits for', () => {
  const at = ago(60_000)
  // newest first
  const changes = ['c', 'b', 'a'].map((after, index) => ({ before: ['b', 'a', '0'][index] ?? '', after, at }))
  const needs = (commits: (string | null)[], runs: { sha: string; done: boolean; conclusion: string | null }[]) =>
    releaseNeedsRun({ commits, changes, runs: runs as never })

  test('is due for an untested commit, and not for a tested one or one a run on its way holds', () => {
    expect(needs(['b'], [])).toBe(true)
    expect(needs([null], [])).toBe(true)
    expect(needs([], [])).toBe(false)
    expect(needs(['a'], [{ sha: 'b', done: true, conclusion: 'success' }])).toBe(false)
    expect(needs(['b'], [{ sha: 'b', done: false, conclusion: null }])).toBe(false)
    expect(needs(['c'], [{ sha: 'b', done: false, conclusion: null }])).toBe(true)
  })

  test('starts before the count and the age of the batch rule', () => {
    const rule: BatchRule = { changes: 10, afterMs: HOUR }
    const waiting = changes.slice(0, 1)
    expect(batchDue({ waiting, rule, repaired: false, urgent: false, now: NOW })).toBeNull()
    expect(batchDue({ waiting, rule, repaired: false, urgent: true, now: NOW })).toBe('release')
    expect(batchDue({ waiting: [], rule, repaired: false, urgent: true, now: NOW })).toBeNull()
  })
})

describe('a plan released together', () => {
  const id = (n: number) => `issue_${n}` as IssueId
  /** `big`, of three rows with the Issues 1 to 3, the first `landed` of them landed */
  const plan = (landed: number, extra: Partial<PlanInRepo> = {}): PlanInRepo => ({
    plan: 'app/big',
    repo: 'app',
    covered: true,
    rows: 3,
    left: 3 - landed,
    issues: new Set([1, 2, 3].map(id)),
    landed: new Map([1, 2, 3].slice(0, landed).map((n) => [id(n), ago(HOUR)])),
    untested: 0,
    ahead: new Set(),
    ...extra,
  })
  const held = (n: number, hours = 1) => ({
    issue: id(n),
    repo: 'app',
    commit: `c${n}`,
    urgent: null,
    tests: false,
    since: ago(hours * HOUR),
  })
  const planState = (plans: PlanInRepo[], waiting: ReturnType<typeof held>[], inTarget: number[]) =>
    planRelease({ plans, waiting, inTarget: new Set(inTarget.map(id)), now: NOW })

  test('holds the release until every row has landed and is tested, then lets it leave at once', () => {
    expect(planState([plan(2)], [held(1), held(2)], [1, 2])).toEqual({ holds: true, ready: [] })
    expect(planState([plan(3)], [held(1), held(2), held(3)], [1, 2])).toEqual({ holds: true, ready: [] })
    expect(planState([plan(3)], [held(1), held(2), held(3)], [1, 2, 3])).toEqual({ holds: false, ready: ['c1'] })
  })

  test('holds nothing after 24 hours, and nothing while none of its changes waits here', () => {
    expect(planState([plan(2)], [held(1, 24), held(2)], [1, 2]).holds).toBe(false)
    expect(planState([plan(0)], [held(9)], [9])).toEqual({ holds: false, ready: [] })
  })

  test('the timer waits for it, and what may not wait leaves', () => {
    expect(due([], { planHolds: true })).toBeNull()
    expect(due([], { planHolds: true, atOnce: urgent })).toBe('security')
  })

  test('once ready it does not wait for the cadence, but stops as the timer does after a release that could not go back', () => {
    const atOnce = [{ commit: 'new', reason: 'plan' as const }]
    expect(due([release({ startedAt: ago(1) })], { atOnce })).toBe('plan')
    expect(due([release({ outcome: 'refused', wentBack: false })], { atOnce })).toBeNull()
    expect(due([release({ outcome: 'refused', wentBack: false })], { atOnce: [...atOnce, ...urgent] })).toBe('security')
  })

  test('its run: not for the number or the age of its changes, but at once after the last, after a repair or after a day', () => {
    const change = (after: string, hours: number) => ({ before: 'x', after, at: ago(hours * HOUR) })
    const rule: BatchRule = { changes: 2, afterMs: HOUR }
    const mine = [change('a', 9), change('b', 8), change('c', 7)]
    const all = new Set(['a', 'b', 'c'])
    const dueWith = (waiting: typeof mine, held: Set<string>, complete: Set<string>, repaired = false) =>
      batchDue({ waiting, rule, repaired, urgent: false, plans: { held, complete }, now: NOW })
    expect(dueWith(mine, all, new Set())).toBeNull()
    expect(dueWith(mine, new Set(), all)).toBe('plan')
    expect(dueWith(mine, all, new Set(), true)).toBe('repair')
    expect(dueWith([...mine, change('other', 2)], all, new Set())).toBe('age')
    expect(dueWith([change('a', 24), change('b', 1)], all, new Set())).toBe('age')
  })

  test('a landed row opens the next step of its own plan alone', () => {
    const edge = { issue: id(2), after: id(1) }
    expect(landedFor([plan(1)], edge)).toEqual(ago(HOUR))
    expect(landedFor([plan(0)], edge)).toBeNull()
    expect(landedFor([plan(1)], { ...edge, issue: id(9) })).toBeNull()
    expect(landedFor([plan(1, { covered: false })], edge)).toBeNull()
  })

  test('says in one line what it waits for, and nothing once all of it is out', () => {
    expect(togetherLine(plan(2))).toBe('2 of 3 landed; all tests and one release after the last')
    expect(togetherLine(plan(3))).toBe('3 of 3 landed; all tests, then one release')
    expect(togetherLine(plan(3, { landed: new Map() }))).toBeNull()
  })
})
