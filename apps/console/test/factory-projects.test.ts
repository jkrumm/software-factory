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
    production: { incidents: 0, incidentAt: null, regressionAt: null, regressionFix: null },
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
  expect([leftWords(watched), productionWords(watched)]).toEqual(['None', '4 Issues in Watch'])
  expect(watched.severity).toBe('clean')
  const held = lineOf(
    row('c', {
      counts: { done7d: 0, work: work({ notStarted: 25 }) },
      queue: { state: 'drain', prio: 0, whole: false, setAt: ago(5), setBy: 'owner', reason: 'retired', until: null },
    }),
    NOW,
  )
  expect(leftWords(held)).toBe('25, held by your switch')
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

test('hygiene is a count of findings with the age of the oldest; over 7 days is standing', () => {
  const stood = hygieneOf({ findings: 5, oldestFindingAt: ago(24 * 3) })
  expect([hygieneWords(stood), stood.severity]).toEqual([{ found: '5 findings, oldest 3 d', note: null }, 'open'])
  expect(hygieneWords(hygieneOf({ findings: 1, oldestFindingAt: ago(20) })).found).toBe('1 finding, 20 h old')
  expect(hygieneOf({ findings: 1, oldestFindingAt: ago(24 * 9) }).severity).toBe('standing')
  const never = hygieneOf({ lastPassAt: null, outcome: null })
  expect([never.findings, hygieneWords(never).found, never.severity]).toEqual([null, 'Not checked yet', 'clean'])
  expect([hygieneWords(hygieneOf({})), hygieneOf({}).severity]).toEqual([{ found: 'Clean', note: null }, 'clean'])
})

test('a judgment that failed or was skipped is a note, never Clean and never a finding', () => {
  const failed = hygieneOf({ outcome: 'failed' })
  expect([hygieneWords(failed), failed.severity]).toEqual([{ found: 'No findings', note: 'docs not checked' }, 'open'])
  const skipped = hygieneOf({ outcome: 'skipped' })
  expect([hygieneWords(skipped), skipped.severity]).toEqual([
    { found: 'No findings', note: 'docs not checked' },
    'open',
  ])
})

test('a check that did not run is a note apart, never a finding', () => {
  const unrun = hygieneOf({ notRun: 2 })
  expect([unrun.findings, hygieneWords(unrun)]).toEqual([0, { found: 'No findings', note: '2 checks did not run' }])
  expect(hygieneWords(hygieneOf({ findings: 1, oldestFindingAt: ago(24), notRun: 1 }))).toEqual({
    found: '1 finding, 1 d old',
    note: '1 check did not run',
  })
})

const production = (over: Partial<ProjectIndexRow['production']>): ProjectIndexRow['production'] => ({
  incidents: 0,
  incidentAt: null,
  regressionAt: null,
  regressionFix: null,
  ...over,
})
const productionOf = (over: Partial<ProjectIndexRow['production']>, checking = 0) =>
  lineOf(row('a', { production: production(over), counts: { done7d: 0, work: work({ checking }) } }), NOW)

test('an open incident says since when, before any regression or Watch', () => {
  const incident = productionOf({ incidents: 1, incidentAt: '2026-12-06T12:00:00Z', regressionAt: ago(1) }, 3)
  expect([incident.production, productionWords(incident)]).toEqual(['incident', 'Incident open since 6 Dec'])
})

test('a regression says where its fix Issue stands', () => {
  const words = (['notStarted', 'inWork', 'checking'] as const).map((regressionFix) =>
    productionWords(productionOf({ regressionAt: ago(30), regressionFix }, 2)),
  )
  expect(words).toEqual(['Regressed, fix not started', 'Regressed, fix in work', 'Regressed, fix in Watch'])
})

test('with neither, production is what is in Watch, or nothing', () => {
  expect(productionWords(productionOf({}, 2))).toBe('2 Issues in Watch')
  expect([productionWords(productionOf({})), productionOf({}).production]).toEqual(['', null])
})

test('exceptions come first, then the most Issues left; a project with nothing folds into the clean list', () => {
  const lines = projectLines(
    model([
      row('quiet'),
      row('open-3', { counts: { done7d: 0, work: work({ notStarted: 3 }) } }),
      row('open-9', { counts: { done7d: 0, work: work({ notStarted: 9 }) } }),
      row('regressed', { production: production({ regressionAt: ago(5), regressionFix: 'inWork' }) }),
      row('incident', { production: production({ incidents: 1, incidentAt: ago(1) }) }),
      row('standing', { hygiene: checks({ findings: 1, oldestFindingAt: ago(24 * 10) }) }),
      row('also-quiet'),
    ]),
    NOW,
  )
  expect(lines.lines.map((line) => line.name)).toEqual(['incident', 'regressed', 'standing', 'open-9', 'open-3'])
  expect(lines.clean).toEqual(['also-quiet', 'quiet'])
})

test('among regressions the one whose fix is furthest off comes first', () => {
  const lines = projectLines(
    model(
      (['checking', 'inWork', 'notStarted'] as const).map((regressionFix) =>
        row(regressionFix, { production: production({ regressionAt: ago(5), regressionFix }) }),
      ),
    ),
    NOW,
  )
  expect(lines.lines.map((line) => line.name)).toEqual(['notStarted', 'inWork', 'checking'])
})
