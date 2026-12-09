import { expect, test } from 'bun:test'
import { emptyWorkCounts, type ProjectIndexRow, type WorkCounts } from '@software-factory/contract'
import {
  ageShort,
  hygieneWords,
  leftWords,
  lineOf,
  productionWords,
  projectLines,
} from '../src/lib/factory-projects.ts'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const H = 3_600_000
const ago = (hours: number) => new Date(NOW - hours * H).toISOString()
const work = (over: Partial<Pick<WorkCounts, 'running' | 'inWork' | 'notStarted' | 'checking'>>) => ({
  ...emptyWorkCounts(),
  ...over,
})

function row(name: string, over: Partial<ProjectIndexRow> = {}): ProjectIndexRow {
  return {
    name,
    work: false,
    source: 'file',
    branch: 'master',
    group: 'Tooling',
    counts: { done7d: 0, work: work({}) },
    hygiene: { lastPassAt: ago(2), outcome: 'answered', findings: 0, notRun: 0, oldestFindingAt: null },
    shipped: { hours: Array<number>(168).fill(0), lastAt: null },
    cycle: { ms: null, n: 0, beforeMs: null, beforeN: 0 },
    queueWait: { ms: null, n: 0, beforeMs: null, beforeN: 0 },
    production: { incidents: 0, incidentAt: null, regressionAt: null },
    plan: { done: 0, total: 0 },
    leads: { running: 0, cap: null },
    queue: { state: 'run', prio: 0, whole: false, setAt: null, setBy: null, reason: null, until: null },
    digest: null,
    ...over,
  }
}

const model = (projects: ProjectIndexRow[]) => ({ at: ago(0), groups: ['Tooling'], projects })

test('ages read short, without "ago"', () => {
  expect(ageShort(10_000)).toBe('now')
  expect(ageShort(5 * H)).toBe('5 h')
  expect(ageShort(50 * H)).toBe('2 d')
})

test('Issues left are the ones not started or in work; Watch is not left, a held queue says so', () => {
  const busy = lineOf(
    row('a', { counts: { done7d: 0, work: work({ notStarted: 2, inWork: 1, running: 1, checking: 4 }) } }),
    NOW,
  )
  expect([busy.left, busy.running, busy.watching]).toEqual([3, 1, 4])
  expect(leftWords(busy)).toBe('3, 1 running')
  const watched = lineOf(row('b', { counts: { done7d: 0, work: work({ checking: 4 }) } }), NOW)
  expect(leftWords(watched)).toBe('4 in Watch')
  expect(watched.severity).toBe('clean')
  const held = lineOf(
    row('c', {
      counts: { done7d: 0, work: work({ notStarted: 25 }) },
      queue: { state: 'drain', prio: 0, whole: false, setAt: ago(5), setBy: 'owner', reason: 'retired', until: null },
    }),
    NOW,
  )
  expect(leftWords(held)).toBe('25 behind your switch')
})

const checks = (over: Partial<ProjectIndexRow['hygiene']>): ProjectIndexRow['hygiene'] => ({
  lastPassAt: ago(2),
  outcome: 'answered',
  findings: 0,
  notRun: 0,
  oldestFindingAt: null,
  ...over,
})
const hygieneOf = (over: Partial<ProjectIndexRow['hygiene']>) => lineOf(row('a', { hygiene: checks(over) }), NOW)

test('hygiene is the findings of the newest full pass, and how long the oldest has stood', () => {
  const stood = hygieneOf({ findings: 5, oldestFindingAt: ago(24 * 3) })
  expect([hygieneWords(stood), stood.severity]).toEqual(['5 findings, 3 d', 'open'])
  expect(hygieneWords(hygieneOf({ findings: 1, oldestFindingAt: ago(20) }))).toBe('1 finding, 20 h')
  expect(hygieneOf({ findings: 1, oldestFindingAt: ago(24 * 9) }).severity).toBe('standing')
  const never = hygieneOf({ lastPassAt: null, outcome: null })
  expect([never.findings, hygieneWords(never), never.severity]).toEqual([null, '\u2013', 'clean'])
  expect([hygieneWords(hygieneOf({})), hygieneOf({}).severity]).toEqual(['Clean', 'clean'])
})

test('a judgment that failed or was skipped is not Clean', () => {
  const failed = hygieneOf({ outcome: 'failed' })
  expect([hygieneWords(failed), failed.severity]).toEqual(['Judgment failed', 'open'])
  const skipped = hygieneOf({ outcome: 'skipped' })
  expect([hygieneWords(skipped), skipped.severity]).toEqual(['Files not judged', 'open'])
})

test('a check that did not run is said apart, not as a finding', () => {
  const unrun = hygieneOf({ notRun: 2 })
  expect([unrun.findings, hygieneWords(unrun), unrun.severity]).toEqual([0, '2 checks did not run', 'open'])
  expect(hygieneWords(hygieneOf({ findings: 1, oldestFindingAt: ago(24), notRun: 1 }))).toBe(
    '1 finding, 1 d, 1 check did not run',
  )
})

test('production is an incident open or a regression waiting for its fix, with how long', () => {
  const incident = lineOf(row('a', { production: { incidents: 1, incidentAt: ago(3), regressionAt: ago(1) } }), NOW)
  expect(incident.production).toBe('incident')
  expect(productionWords(incident, NOW)).toBe('Incident open, 3 h')
  const regressed = lineOf(row('b', { production: { incidents: 0, incidentAt: null, regressionAt: ago(30) } }), NOW)
  expect(productionWords(regressed, NOW)).toBe('Regressed, 1 d')
  expect(lineOf(row('c'), NOW).production).toBeNull()
})

test('exceptions come first, then the most Issues left; a project with nothing folds into the clean list', () => {
  const lines = projectLines(
    model([
      row('quiet'),
      row('open-3', { counts: { done7d: 0, work: work({ notStarted: 3 }) } }),
      row('open-9', { counts: { done7d: 0, work: work({ notStarted: 9 }) } }),
      row('regressed', { production: { incidents: 0, incidentAt: null, regressionAt: ago(5) } }),
      row('incident', { production: { incidents: 1, incidentAt: ago(1), regressionAt: null } }),
      row('standing', { hygiene: checks({ findings: 1, oldestFindingAt: ago(24 * 10) }) }),
      row('also-quiet'),
    ]),
    NOW,
  )
  expect(lines.lines.map((line) => line.name)).toEqual(['incident', 'regressed', 'standing', 'open-9', 'open-3'])
  expect(lines.clean).toEqual(['also-quiet', 'quiet'])
})
