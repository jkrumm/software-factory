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
    hygiene: { lastPassAt: ago(2), outcome: 'answered', findings: 0, clean: 8, run: 8, oldestFindingAt: null },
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
  expect(leftWords(busy)).toBe('3 left, 1 running')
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

test('hygiene is the probes that did not end clean, and how long the oldest finding has stood', () => {
  const stood = lineOf(
    row('a', {
      hygiene: {
        lastPassAt: ago(2),
        outcome: 'answered',
        findings: 5,
        clean: 8,
        run: 13,
        oldestFindingAt: ago(24 * 3),
      },
    }),
    NOW,
  )
  expect(hygieneWords(stood)).toBe('5 of 13 probes not clean, 3 d')
  expect(stood.severity).toBe('open')
  const fresh = lineOf(
    row('f', {
      hygiene: { lastPassAt: ago(2), outcome: 'answered', findings: 1, clean: 7, run: 8, oldestFindingAt: ago(20) },
    }),
    NOW,
  )
  expect(hygieneWords(fresh)).toBe('1 of 8 probes not clean, 20 h')
  const standing = lineOf(
    row('b', {
      hygiene: {
        lastPassAt: ago(2),
        outcome: 'answered',
        findings: 1,
        clean: 11,
        run: 12,
        oldestFindingAt: ago(24 * 9),
      },
    }),
    NOW,
  )
  expect(standing.severity).toBe('standing')
  const never = lineOf(
    row('w', { hygiene: { lastPassAt: null, outcome: null, findings: 0, clean: 0, run: 0, oldestFindingAt: null } }),
    NOW,
  )
  expect([never.gaps, hygieneWords(never), never.severity]).toEqual([null, '\u2013', 'clean'])
})

test('a finding of the judgment of the files counts when every probe ended clean', () => {
  const doc = lineOf(
    row('d', {
      hygiene: {
        lastPassAt: ago(2),
        outcome: 'answered',
        findings: 2,
        clean: 8,
        run: 8,
        oldestFindingAt: ago(24 * 10),
      },
    }),
    NOW,
  )
  expect(hygieneWords(doc)).toBe('2 judgment findings, 10 d')
  expect(doc.severity).toBe('standing')
  const young = lineOf(
    row('y', {
      hygiene: { lastPassAt: ago(2), outcome: 'answered', findings: 1, clean: 8, run: 8, oldestFindingAt: ago(24) },
    }),
    NOW,
  )
  expect(young.severity).toBe('open')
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
      row('standing', {
        hygiene: {
          lastPassAt: ago(1),
          outcome: 'answered',
          findings: 1,
          clean: 7,
          run: 8,
          oldestFindingAt: ago(24 * 10),
        },
      }),
      row('also-quiet'),
    ]),
    NOW,
  )
  expect(lines.lines.map((line) => line.name)).toEqual(['incident', 'regressed', 'standing', 'open-9', 'open-3'])
  expect(lines.clean).toEqual(['also-quiet', 'quiet'])
})
