import { describe, expect, test } from 'bun:test'
import { type BatchRule, batchDue, releaseNeedsRun } from '../../src/domains/quality/batch.ts'
import { type Release, bothHalves, expandOf, releaseDue, releaseResult } from '../../src/domains/quality/release.ts'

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
