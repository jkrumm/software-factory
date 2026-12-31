import { expect, test } from 'bun:test'
import {
  type CiLine,
  type CommitRead,
  ciStateOf,
  parseAcceptance,
  placeholderWhy,
  type ReviewRead,
  reviewOf,
} from '../../src/domains/quality/evidence.ts'
import { judgeShip } from '../../src/domains/quality/gate.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const read: CommitRead = {
  landedAt: 'f'.repeat(40),
  mergedSha: 'a'.repeat(40),
  commits: ['a'.repeat(40)],
  paths: ['docs/a.md', 'src/a.ts'],
  mergedAt: new Date('2026-01-01T12:00:00Z'),
  reviewRanges: [{ base: 'b'.repeat(40), head: 'a'.repeat(40) }],
}
const none = { read: null, problem: null }
const covered: ReviewRead = { tier: 'standard', covered: true, uncovered: [] }

test('a ship that names no commit is refused with its error named', () => {
  const verdict = judgeShip({ reported: [], commits: ok(read), review: none, ci: none, acceptance: { statements: [] } })
  expect(verdict).toEqual({ accepted: false, error: 'ship refused: ship names no merged commit' })
})

test('commits git refuses are refused with git’s reason; a git that fails is said so', () => {
  const refused = judgeShip({
    reported: ['abc'],
    commits: err(portError('refused', 'commit abc is not on origin/master: merge it first')),
    review: none,
    ci: none,
    acceptance: { statements: [] },
  })
  expect(refused).toEqual({
    accepted: false,
    error: 'ship refused: commit abc is not on origin/master: merge it first',
  })
  const failed = judgeShip({
    reported: ['abc'],
    commits: err(portError('timeout', 'git fetch did not finish')),
    review: none,
    ci: none,
    acceptance: { statements: [] },
  })
  expect(failed).toEqual({
    accepted: false,
    error: 'ship refused: the commits could not be read: git fetch did not finish',
  })
})

test('a ship touching no path of the project’s deploy.paths records deploys false', () => {
  const verdict = judgeShip({
    reported: ['abc'],
    commits: ok({ ...read, paths: ['core/a.ts'] }),
    review: none,
    ci: none,
    acceptance: { statements: [] },
    deployPaths: ['apps/**'],
  })
  expect(verdict.accepted && verdict.commits.deploys).toBe(false)
  const plain = judgeShip({
    reported: ['abc'],
    commits: ok({ ...read, paths: ['core/a.ts'] }),
    review: none,
    ci: none,
    acceptance: { statements: [] },
  })
  expect(plain.accepted && plain.commits.deploys).toBe(true)
})

test('a ship touching a path of the project’s views takes a picture or a reason for none', () => {
  const judged = (extra: { views?: string[]; pictured?: boolean }) =>
    judgeShip({
      reported: ['abc'],
      commits: ok({ ...read, paths: ['docs/a.md', 'App/Sources/HistoryList.swift'] }),
      review: none,
      ci: none,
      acceptance: { statements: [] },
      ...extra,
    })
  expect(judged({ views: ['App/Sources/History*.swift'] })).toEqual({
    accepted: false,
    error:
      'ship refused: App/Sources/HistoryList.swift changes what a user sees: add --picture <file> or --no-picture "<why>"',
  })
  expect(judged({ views: ['App/Sources/History*.swift'], pictured: true }).accepted).toBe(true)
  expect(judged({ views: ['App/Sources/Settings*.swift'] }).accepted).toBe(true)
  expect(judged({}).accepted).toBe(true)
})

test('merged commits are evidence: what landed, what it touched, whether it deploys', () => {
  const verdict = judgeShip({
    reported: ['abc'],
    commits: ok(read),
    review: { read: covered, problem: null },
    ci: none,
    acceptance: { statements: [] },
  })
  expect(verdict).toMatchObject({
    accepted: true,
    commits: {
      commits: read.commits,
      landedAt: read.landedAt,
      mergedSha: read.mergedSha,
      mergedAt: '2026-01-01T12:00:00.000Z',
      deploys: true,
    },
    review: { status: 'covered', tier: 'standard', reason: null },
  })
})

test('a review is evidence when it exists; its absence is recorded with the reason and never refuses (NL23)', () => {
  const absent = [
    { read: null, problem: 'review could not be read: agw review covered exited 1' },
    { read: null, problem: null },
    {
      read: {
        tier: 'standard',
        covered: false,
        uncovered: [{ sha: 'a'.repeat(40), subject: 'feat: x', required: 'standard' }],
      },
      problem: null,
    },
  ]
  const statuses = absent.map((review) => {
    const verdict = judgeShip({
      reported: ['abc'],
      commits: ok(read),
      review,
      ci: none,
      acceptance: { statements: [] },
    })
    if (!verdict.accepted) throw new Error('a missing review must not refuse')
    return [verdict.review.status, verdict.review.reason]
  })
  expect(statuses).toEqual([
    ['unknown', 'review could not be read: agw review covered exited 1'],
    ['unknown', 'no review was asked: none of the commits is on the default branch to review'],
    ['uncovered', expect.stringContaining('aaaaaaaaaaaa feat: x (needs standard)')],
  ])
})

test('a change that needs no review is a review that exists', () => {
  const verdict = judgeShip({
    reported: ['abc'],
    commits: ok({ ...read, paths: ['docs/a.md'] }),
    review: { read: { tier: 'none', covered: true, uncovered: [] }, problem: null },
    ci: none,
    acceptance: { statements: [] },
  })
  expect(verdict).toMatchObject({ accepted: true, commits: { deploys: false }, review: { status: 'not_required' } })
})

test('a range agw routes to light owes no review (NL12); a standard or deep commit beside it still does', () => {
  const light = { sha: 'b'.repeat(40), subject: 'fix: y', required: 'light' }
  const deep = { sha: 'c'.repeat(40), subject: 'chore: z', required: 'deep' }
  const base = { ranges: [], problem: null }
  expect(reviewOf({ ...base, read: { tier: 'light', covered: false, uncovered: [light] } })).toMatchObject({
    status: 'not_required',
    uncovered: [],
    reason: null,
  })
  expect(reviewOf({ ...base, read: { tier: 'deep', covered: false, uncovered: [light, deep] } })).toMatchObject({
    status: 'uncovered',
    uncovered: [deep],
    reason: expect.not.stringContaining('fix: y'),
  })
  // reviewed deep and standard commits with one light commit left over: a reviewed range, not an exempt one
  expect(
    reviewOf({ ...base, read: { tier: 'deep', covered: false, uncovered: [light], reviewed: true } }),
  ).toMatchObject({
    status: 'covered',
    tier: 'deep',
    uncovered: [],
    reason: null,
  })
  expect(reviewOf({ ...base, read: { tier: 'deep', covered: false, uncovered: [deep], reviewed: true } }).status).toBe(
    'uncovered',
  )
  // fail closed: no listed commit, or a tier agw may add, is still an absence
  expect(reviewOf({ ...base, read: { tier: 'standard', covered: false, uncovered: [] } }).status).toBe('uncovered')
  expect(
    reviewOf({ ...base, read: { tier: 'high', covered: false, uncovered: [{ ...light, required: 'high' }] } }).status,
  ).toBe('uncovered')
})

test('the lead’s acceptance lines are parsed: met, or not met with why', () => {
  expect(parseAcceptance(['met: the page shows it', 'NOT MET: no time', 'not_met:  later'])).toEqual({
    statements: [
      { status: 'met', text: 'the page shows it' },
      { status: 'not_met', text: 'no time' },
      { status: 'not_met', text: 'later' },
    ],
  })
  expect(parseAcceptance([])).toEqual({ statements: [] })
})

test('a line that states neither met nor not met is stored as not met and named, never refused', () => {
  const parsed = parseAcceptance([
    'met: a',
    'not met: b',
    'not proven: key latency on real devices',
    'met (tests), not shown live: x',
    'done',
    'met:',
    'unmet: x',
  ])
  expect(parsed.statements.map((s) => [s.status, s.text])).toEqual([
    ['met', 'a'],
    ['not_met', 'b'],
    ['not_met', 'not proven: key latency on real devices'],
    ['not_met', 'met (tests), not shown live: x'],
    ['not_met', 'done'],
    ['not_met', 'met:'],
    ['not_met', 'unmet: x'],
  ])
  expect(parsed.unstated).toEqual([3, 4, 5, 6, 7])
  expect(parseAcceptance(['x'.repeat(900)]).statements[0]?.text).toHaveLength(500)
})

test('a not met line whose why is a placeholder is named, so the ship is refused', () => {
  expect(placeholderWhy(parseAcceptance(['met: a', 'not met: none']))).toBe(2)
  expect(placeholderWhy(parseAcceptance(['not met: N/A.', 'NOT MET: -']))).toBe(1)
  expect(placeholderWhy(parseAcceptance(['none']))).toBe(1)
  expect(placeholderWhy(parseAcceptance(['met: none', 'not met: none of it holds', 'not met: later']))).toBeUndefined()
})

test('the natural forms of an acceptance line are accepted, a long one is cut', () => {
  const parsed = parseAcceptance([
    '- met - the page shows it',
    '1. **Met**: bold',
    'AC2: not met — no time',
    'NOT_MET: later',
    `met: ${'x'.repeat(900)}`,
  ])
  expect(parsed.unstated).toBeUndefined()
  expect(parsed.statements.map((s) => [s.status, s.text.slice(0, 12)])).toEqual([
    ['met', 'the page sho'],
    ['met', 'bold'],
    ['not_met', 'no time'],
    ['not_met', 'later'],
    ['met', 'xxxxxxxxxxxx'],
  ])
  expect(parsed.statements[4]?.text).toHaveLength(500)
})

test('a checkbox, an emoji, an "Acceptance:" lead-in and a parenthetical qualifier are accepted', () => {
  const parsed = parseAcceptance([
    '- [x] met: checked box',
    '\u2705 met: emoji',
    '\u274C not met: cross',
    'Acceptance: met: bare lead-in',
    'Met (verified live): qualifier',
    'not met (partly): why',
  ])
  expect(parsed.unstated).toBeUndefined()
  expect(parsed.statements.map((s) => [s.status, s.text])).toEqual([
    ['met', 'checked box'],
    ['met', 'emoji'],
    ['not_met', 'cross'],
    ['met', 'bare lead-in'],
    ['met', 'qualifier'],
    ['not_met', 'why'],
  ])
})

test('the ship records the pull request CI, and a CI that could not be read is `unknown`, never a refusal (NL23)', () => {
  const green = {
    status: 'green' as const,
    pr: 7,
    headSha: 'c'.repeat(40),
    url: 'https://example.com/pr/7',
    reason: null,
  }
  const seen = judgeShip({
    reported: ['abc'],
    commits: ok(read),
    review: none,
    ci: { read: green, problem: null },
    acceptance: { statements: [] },
  })
  expect(seen).toMatchObject({ accepted: true, ci: green })
  const unread = judgeShip({
    reported: ['abc'],
    commits: ok(read),
    review: none,
    ci: { read: null, problem: 'CI could not be read: no token' },
    acceptance: { statements: [] },
  })
  expect(unread).toMatchObject({
    accepted: true,
    ci: { status: 'unknown', pr: null, headSha: null, url: null, reason: 'CI could not be read: no token' },
  })
})

const line = (name: string, status: string, conclusion: string | null, url: string | null = null): CiLine => ({
  name,
  status,
  conclusion,
  url,
})

test('CI is red with any failure, running with any unfinished check, green with a success and nothing else', () => {
  expect(ciStateOf([line('a', 'completed', 'success'), line('b', 'completed', 'failure', 'https://x/b')])).toEqual({
    status: 'red',
    url: 'https://x/b',
    reason: 'b failure',
    failed: ['b'],
  })
  // a failure beats a run still going
  expect(ciStateOf([line('a', 'in_progress', null), line('b', 'completed', 'timed_out')]).status).toBe('red')
  expect(ciStateOf([line('a', 'completed', 'success'), line('b', 'queued', null)])).toMatchObject({
    status: 'running',
    reason: 'b is queued for a runner',
  })
  expect(ciStateOf([line('a', 'completed', 'success'), line('b', 'completed', 'skipped')]).status).toBe('green')
})

test('no check, or none that concluded, is missing: a cancelled run alone proves nothing', () => {
  expect(ciStateOf([])).toEqual({ status: 'missing', url: null, reason: 'no check ran' })
  expect(ciStateOf([line('a', 'completed', 'cancelled')]).status).toBe('missing')
})

test('one success beside a cancelled job is not green; a success of the same name covers it', () => {
  const ok = line('a', 'completed', 'success')
  expect(ciStateOf([ok, line('b', 'completed', 'cancelled')])).toEqual({
    status: 'missing',
    url: null,
    reason: 'b was cancelled',
  })
  expect(ciStateOf([ok, line('a', 'completed', 'cancelled')]).status).toBe('green')
})
