import type { IssueOutcome } from '@software-factory/contract'
import { expect, test } from 'bun:test'
import {
  FINDER_WINDOW,
  finderOf,
  HOLD_WINDOW_MS,
  MUTE_MS,
  mayFile,
  MIN_DECIDED,
  NEW_FINDER,
  verdictOf,
  type FinderIssue,
} from '../../src/domains/improve/finders.ts'
import { finderExists, finders } from '../../src/app/loops/finders.ts'
import { readGate } from '../../src/app/loops/gate.ts'
import { PLAN_TIDY_KEY } from '../../src/kernel/recurring-findings.ts'
import type { Verdict } from '../../src/domains/improve/ledger.ts'

const DAY = 86_400_000
const t0 = new Date('2026-10-01T00:00:00Z').getTime()
const at = (days: number) => new Date(t0 + days * DAY)

/** an Issue filed `filed` days in and closed `closed` days in (null: open) */
const issue = (
  n: number,
  outcome: IssueOutcome | null,
  closed: number | null,
  filed = closed === null ? 0 : closed - 1,
): FinderIssue => ({
  issue: `issue_${n}`,
  filedAt: at(filed),
  closedAt: closed === null ? null : at(closed),
  outcome,
  verdict: null,
  repo: 'app',
  keys: [`x:${n}`],
})

const SUBJECT = { repo: 'app', key: 'x:1' }

/** `pattern` is one letter per Issue closed a day apart: d done, h healed, x dropped, c cancelled */
const history = (pattern: string): FinderIssue[] =>
  Array.from(pattern, (ch, i) =>
    issue(i + 1, { d: 'done', h: 'healed', x: 'dropped', c: 'cancelled' }[ch] as IssueOutcome, i + 1),
  )

const lastClose = (pattern: string) => at(pattern.length)

test('a muted budget_breach mutes no quick_slow: each is a finder of its own', () => {
  const budgetBreach = verdictOf(history('xxxxxxxxxx'), at(10))
  expect(budgetBreach.status).toBe('muted')
  expect(mayFile(budgetBreach, SUBJECT, false)).toBe(false)
  expect(finderOf('selfwatch', 'budget_breach:shop:fast')).toBe('budget_breach')
  expect(finderOf('selfwatch', 'quick_slow:shop:quick')).toBe('quick_slow')
  expect(mayFile(verdictOf([], at(10)), SUBJECT, false)).toBe(true)
})

test('finderOf: a judgment belongs to the finder of its kind, any other key by its first segment', () => {
  expect(finderOf('hygiene', 'judgment:stale:docs/x.md')).toBe('judgment:stale')
  expect(finderOf('hygiene', 'cochange:a|b')).toBe('cochange')
  expect(finderOf('hygiene', 'runrules:no-memory-limit:deploy/compose.yml')).toBe('runrules')
  expect(finderOf('hygiene', 'links:docs/x.md')).toBe('links')
  expect(finderOf('hygiene', 'check')).toBe('check')
  expect(finderOf('friction', 'touch:woken')).toBe('touch')
  expect(finderOf('friction', 'refusal:closed')).toBe('refusal')
  expect(finderOf('friction', 'lead_gone')).toBe('lead_gone')
  expect(finderOf('friction', 'judgment:x')).toBe('judgment')
})

test('fewer than MIN_DECIDED decided Issues are never muted', () => {
  const verdict = verdictOf(history('x'.repeat(MIN_DECIDED - 1)), at(MIN_DECIDED))
  expect(verdict).toMatchObject({ status: 'open', decided: MIN_DECIDED - 1, mutedUntil: null })
})

test('4 of 5 noise is muted until MUTE_MS after the last close, then on probation', () => {
  const verdict = verdictOf(history('xxxdx'), at(6))
  expect(verdict).toMatchObject({ status: 'muted', decided: 5, noise: 4, share: 0.8 })
  expect(verdict.mutedUntil).toEqual(new Date(lastClose('xxxdx').getTime() + MUTE_MS))
  expect(mayFile(verdict, SUBJECT, false)).toBe(false)
  expect(verdictOf(history('xxxdx'), new Date(lastClose('xxxdx').getTime() + MUTE_MS)).status).toBe('probation')
})

test('exactly half noise is not muted; healed and done are not noise; open Issues are not decided', () => {
  expect(verdictOf(history('xhxh'), at(5)).status).toBe('open')
  expect(verdictOf(history('hhhh'), at(5))).toMatchObject({ noise: 0, share: 0 })
  const withOpen = [...history('xxd'), issue(9, null, null)]
  expect(verdictOf(withOpen, at(5))).toMatchObject({ decided: 3, open: 1, status: 'muted' })
})

test('only the newest FINDER_WINDOW decided Issues count', () => {
  const old = 'x'.repeat(8)
  const recent = 'd'.repeat(FINDER_WINDOW)
  expect(verdictOf(history(old + recent), at(30))).toMatchObject({ status: 'open', decided: FINDER_WINDOW, noise: 0 })
})

const later = (pattern: string) => new Date(lastClose(pattern).getTime() + MUTE_MS + DAY)

test('probation: one open Issue, or one filed this pass, blocks another', () => {
  const base = history('xxxx')
  const now = later('xxxx')
  const verdict = verdictOf(base, now)
  expect(verdict.status).toBe('probation')
  expect(mayFile(verdict, SUBJECT, false)).toBe(true)
  expect(mayFile(verdict, SUBJECT, true)).toBe(false)
  const withOpen = verdictOf([...base, issue(9, null, null)], now)
  expect(withOpen).toMatchObject({ status: 'probation', open: 1 })
  expect(mayFile(withOpen, SUBJECT, false)).toBe(false)
})

test('a probation Issue that closes done restarts the window; one that is dropped mutes the finder again', () => {
  const base = history('xxxx')
  const filedAfterMute = lastClose('xxxx').getTime() + MUTE_MS + DAY
  const closeAt = filedAfterMute + 3 * DAY
  const probation = (outcome: IssueOutcome): FinderIssue => ({
    issue: 'issue_50',
    filedAt: new Date(filedAfterMute),
    closedAt: new Date(closeAt),
    outcome,
    verdict: outcome === 'done' ? 'moved' : null,
    repo: 'app',
    keys: ['x:50'],
  })
  const done = verdictOf([...base, probation('done')], new Date(closeAt + DAY))
  expect(done).toMatchObject({ status: 'open', decided: 1, noise: 0 })
  expect(mayFile(done, SUBJECT, false)).toBe(true)

  const dropped = verdictOf([...base, probation('dropped')], new Date(closeAt + DAY))
  expect(dropped).toMatchObject({ status: 'muted', decided: 5, noise: 5 })
  expect(dropped.mutedUntil).toEqual(new Date(closeAt + MUTE_MS))
})

test('an Issue filed before the mute ended does not forgive the finder when it closes done', () => {
  const early: FinderIssue = {
    issue: 'issue_50',
    filedAt: at(5),
    closedAt: at(6 + 3),
    outcome: 'done',
    verdict: null,
    repo: 'app',
    keys: ['x:50'],
  }
  const verdict = verdictOf([...history('xxxx'), early], at(10))
  expect(verdict.status).toBe('muted')
})

/** a decided Issue closed done whose figure was read again as `verdict` */
const read = (n: number, verdict: Verdict | null): FinderIssue => ({ ...issue(n, 'done', n), verdict })

test('a flat or worse verdict counts like a dropped Issue: three flat among ten are three drops', () => {
  const issues = [
    ...Array.from({ length: 7 }, (_, i) => read(i + 1, 'moved')),
    read(8, 'flat'),
    read(9, 'worse'),
    read(10, 'flat'),
  ]
  expect(verdictOf(issues, at(20))).toMatchObject({ status: 'open', decided: 10, noise: 3, share: 0.3 })
  // a verdict not read yet, and an unmeasured one, are not noise
  expect(verdictOf([read(1, null), read(2, 'unmeasured'), read(3, 'moved')], at(5)).noise).toBe(0)
  // over half flat mutes the finder
  const flat = [read(1, 'flat'), read(2, 'flat'), read(3, 'worse'), read(4, 'moved')]
  expect(verdictOf(flat, at(5))).toMatchObject({ status: 'muted', noise: 3, decided: 4 })
})

test('a probation Issue that closes done waits for its figure: unread, the finder stays on probation and files no second Issue', () => {
  const base = history('xxxx')
  const filedAfterMute = lastClose('xxxx').getTime() + MUTE_MS + DAY
  const unread: FinderIssue = {
    ...issue(50, 'done', 0),
    filedAt: new Date(filedAfterMute),
    closedAt: new Date(filedAfterMute + DAY),
    verdict: null,
  }
  const verdict = verdictOf([...base, unread], new Date(filedAfterMute + 2 * DAY))
  expect(verdict).toMatchObject({ status: 'probation', unread: 1, open: 0 })
  expect(mayFile(verdict, SUBJECT, false)).toBe(false)
  // a figure still unread a mute later is not coming: the Issue forgives the finder like an unmeasured one
  expect(verdictOf([...base, unread], new Date(filedAfterMute + DAY + MUTE_MS)).status).toBe('open')
  // read as moved: the finder is open again
  expect(verdictOf([...base, { ...unread, verdict: 'moved' }], new Date(filedAfterMute + 9 * DAY)).status).toBe('open')
})

test('a probation Issue that closes done but reads flat does not forgive the finder', () => {
  const base = history('xxxx')
  const filedAfterMute = lastClose('xxxx').getTime() + MUTE_MS + DAY
  const probation = (verdict: Verdict): FinderIssue => ({
    ...issue(50, 'done', 0),
    filedAt: new Date(filedAfterMute),
    closedAt: new Date(filedAfterMute + 3 * DAY),
    verdict,
  })
  expect(verdictOf([...base, probation('moved')], new Date(filedAfterMute + 4 * DAY)).status).toBe('open')
  expect(verdictOf([...base, probation('flat')], new Date(filedAfterMute + 4 * DAY)).status).toBe('muted')
})

test('a new finder, with no closed Issue, files one Issue at a time', () => {
  expect(verdictOf([], at(1))).toEqual(NEW_FINDER)
  expect(NEW_FINDER.status).toBe('probation')
  expect(mayFile(NEW_FINDER, SUBJECT, false)).toBe(true)
  expect(mayFile(NEW_FINDER, SUBJECT, true)).toBe(false)
  // one filed and still open: the next waits
  const open = verdictOf([issue(1, null, null, 0)], at(1))
  expect(open).toMatchObject({ status: 'probation', decided: 0, open: 1 })
  expect(mayFile(open, SUBJECT, false)).toBe(false)
  // the first one closed: the finder is open
  expect(verdictOf([issue(1, 'done', 2)], at(3)).status).toBe('open')
})

test('the third finding of one subject in one repo within a week is held; another subject or repo is not', () => {
  const same = (n: number, filed: number, repo = 'app', key = 'links:a.md'): FinderIssue => ({
    ...issue(n, 'done', filed + 1, filed),
    repo,
    keys: [key],
  })
  const issues = [same(1, 10), same(2, 12), same(3, 20, 'web'), same(4, 12, 'app', 'links:b.md')]
  const verdict = verdictOf(issues, at(13))
  expect(verdict.status).toBe('open')
  expect(verdict.held).toEqual([
    { repo: 'app', subject: 'links:a.md', until: new Date(at(10).getTime() + HOLD_WINDOW_MS) },
  ])
  expect(mayFile(verdict, { repo: 'app', key: 'links:a.md' }, false)).toBe(false)
  expect(mayFile(verdict, { repo: 'web', key: 'links:a.md' }, false)).toBe(true)
  expect(mayFile(verdict, { repo: 'app', key: 'links:b.md' }, false)).toBe(true)
  // the hold lifts when the older of the two newest ages out of the week
  expect(verdictOf(issues, new Date(at(10).getTime() + HOLD_WINDOW_MS)).held).toEqual([])
  // Issues older than a week are not counted
  expect(verdictOf([same(1, 1), same(2, 2)], at(20)).held).toEqual([])
})

test('the finders read lists the recurring tidy finder, never muted or held', async () => {
  const model = await finders(
    { allClassIssues: async () => [{ loop: 'hygiene', class: PLAN_TIDY_KEY, issues: history('xxxx') }] },
    at(5),
    { cost: async () => null },
  )
  expect(model.finders).toEqual([expect.objectContaining({ finder: PLAN_TIDY_KEY, status: 'open', held: [] })])
})

test('a paused repo files nothing but a security finding, and files again once the pause ends', async () => {
  let paused = ['app']
  const uow = {
    run: (work: (stores: unknown) => unknown) =>
      work({ loopReads: { classIssues: async () => ({}), pausedRepos: async () => paused } }),
  }
  const gate = async () => {
    const read = await readGate({ uow } as unknown as Parameters<typeof readGate>[0], { loop: 'hygiene', now: at(1) })
    if (!read.ok) throw new Error(read.error.detail)
    return read.value
  }
  const held = await gate()
  expect(held.paused('app')).toBe(true)
  expect(held.allows('links:a.md', 'app')).toBe(false)
  expect(held.allows('deps', 'app', true)).toBe(true)
  expect(held.allows('cochange:a|b', 'web')).toBe(true)
  paused = []
  expect((await gate()).allows('links:a.md', 'app')).toBe(true)
})

test('the landing rules are a finder of their own, so a probe with a record does not file them everywhere at once', () => {
  expect(finderOf('hygiene', 'ci:landing')).toBe('ci:landing')
  expect(finderOf('hygiene', 'ci:gate')).toBe('ci')
  expect(finderExists('hygiene', 'ci:landing')).toBe(true)
})
