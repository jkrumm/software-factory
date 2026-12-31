import { expect, test } from 'bun:test'
import { ciStateOf, deploys, isInert } from '../../src/domains/quality/evidence.ts'
import { globMatches } from '../../src/kernel/glob.ts'
import {
  type AlertState,
  alertCheck,
  type Check,
  ciCheck,
  liveProof,
  markInherited,
  markReachability,
  markUnreached,
  reachesRuntime,
  MAX_RETRIES,
  nextCheckAt,
  outcomeOf,
  type Ran,
  regressionDetail,
  stepOf,
  type Timing,
} from '../../src/domains/quality/watch.ts'

const green: Check = { name: 'make verify', ok: true, detail: 'exit 0' }
const red: Check = { name: 'make verify', ok: false, detail: 'exit 1: boom' }
const blocked: Check = { name: 'checkout', ok: false, blocked: true, detail: 'on another branch' }
const timing: Timing = { retryMs: 60_000, recheckMs: 300_000 }
const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 12, minutes))

test('the outcome of checks: any blocked check blocks, any failed check is red, otherwise green; no check is green', () => {
  expect(outcomeOf([])).toBe('green')
  expect(outcomeOf([green, green])).toBe('green')
  expect(outcomeOf([green, red])).toBe('red')
  expect(outcomeOf([red, blocked])).toBe('blocked')
})

test('the first check is at the end of the window; after a red it waits 1, 2, then 10 retry delays', () => {
  const watch = { startedAt: at(0), windowMs: 30 * 60_000 }
  expect(nextCheckAt(watch, [], timing)).toEqual(at(30))
  const reds: Ran[] = []
  const due: Date[] = []
  for (let n = 0; n < MAX_RETRIES; n++) {
    reds.push({ at: at(30 + n * 10), outcome: 'red' })
    due.push(nextCheckAt(watch, reds, timing))
  }
  expect(due).toEqual([at(31), at(30 + 10 + 2), at(30 + 20 + 10)])
})

test('a blocked checkout is looked at again after the recheck delay and counts as no red', () => {
  const watch = { startedAt: at(0), windowMs: 0 }
  const ran: Ran[] = [{ at: at(10), outcome: 'blocked' }]
  expect(nextCheckAt(watch, ran, timing)).toEqual(at(15))
  expect(stepOf(ran, [red])).toEqual({ kind: 'again' })
})

test('green passes; a red is retried three times and the fourth red regresses, naming what failed', () => {
  expect(stepOf([], [green])).toEqual({ kind: 'pass' })
  const reds = (n: number): Ran[] => Array.from({ length: n }, (_, i) => ({ at: at(i), outcome: 'red' as const }))
  expect(stepOf(reds(0), [red])).toEqual({ kind: 'again' })
  expect(stepOf(reds(MAX_RETRIES - 1), [red])).toEqual({ kind: 'again' })
  expect(stepOf(reds(MAX_RETRIES), [green, red])).toEqual({
    kind: 'regress',
    detail: 'make verify failed: exit 1: boom',
  })
  expect(stepOf(reds(MAX_RETRIES), [green])).toEqual({ kind: 'pass' })
})

test('a regression detail names every failed check and is cut at line boundaries, marked, never inside a line', () => {
  const output = Array.from({ length: 200 }, (_, n) => `line ${n} of the output`).join('\n')
  const long: Check = { name: 'make verify', ok: false, detail: `exit 1: ${output}` }
  const other: Check = { name: 'probe', ok: false, detail: 'HTTP 503, expected 200' }
  const detail = regressionDetail([green, long, other])
  expect(detail.length).toBeLessThanOrEqual(1_900)
  expect(detail).toContain('make verify failed, first failing lines:')
  expect(detail).toContain('probe failed: HTTP 503, expected 200')
  expect(detail).toMatch(/\[… \d+ lines cut\]/)
  expect(detail).toContain('line 199 of the output')
})

test('docs, text, licences and tests are inert; everything else deploys', () => {
  for (const path of [
    'docs/a.md',
    'docs/plan.yaml',
    'project.yaml',
    'README.md',
    'notes/a.txt',
    'LICENSE',
    'a/LICENSE.md',
    'test/a.ts',
    'a/tests/b.ts',
    'a.test.ts',
    'x/y.spec.tsx',
    '.gitignore',
  ]) {
    expect(isInert(path)).toBe(true)
  }
  for (const path of [
    'src/a.ts',
    'apps/server/src/a.ts',
    'apps/project.yaml',
    'Makefile',
    'deploy/run.sh',
    'ui/a.tsx',
    'migrations/0001.sql',
  ]) {
    expect(isInert(path)).toBe(false)
  }
  expect(deploys(['docs/a.md', 'a.test.ts'])).toBe(false)
  expect(deploys(['project.yaml', 'docs/plan.yaml'])).toBe(false)
  expect(deploys(['project.yaml', 'apps/server/src/a.ts'])).toBe(true)
  expect(deploys(['docs/a.md', 'src/a.ts'])).toBe(true)
})

test('deploy.paths: a path deploys only if a glob names it and it is not inert; none declared changes nothing', () => {
  const paths = ['apps/**', 'Makefile']
  expect(deploys(['core/src/a.ts'], paths)).toBe(false)
  expect(deploys(['core/src/a.ts', 'docs/x.md'], paths)).toBe(false)
  expect(deploys(['core/src/a.ts', 'apps/server/a.ts'], paths)).toBe(true)
  expect(deploys(['Makefile'], paths)).toBe(true)
  expect(deploys(['apps/server/a.test.ts', 'apps/README.md'], paths)).toBe(false)
  expect(isInert('core/a.ts', paths)).toBe(true)
  expect(isInert('core/a.ts', [])).toBe(false)
  expect(deploys(['core/src/a.ts'], [])).toBe(true)
})

const SHA = 'abcdef0123456789'
const MERGED = new Date('2026-01-01T12:00:00Z')
const minutesAfter = (n: number) => new Date(MERGED.getTime() + n * 60_000)
const when = (now: Date) => ({ sha: SHA, mergedAt: MERGED, now })

test('CI green passes and red names the failing check with its page', () => {
  expect(ciCheck({ status: 'green', url: null, reason: null }, when(minutesAfter(1)))).toEqual({
    name: 'ci',
    ok: true,
    detail: 'CI green for abcdef0',
  })
  expect(
    ciCheck({ status: 'red', url: 'https://example.com/run/1', reason: 'build failure' }, when(minutesAfter(1))),
  ).toEqual({ name: 'ci', ok: false, detail: 'build failure for abcdef0 (https://example.com/run/1)' })
})

test('a red on the same failing check as the parent’s is inherited and the watch passes; a new red regresses', () => {
  const red = { status: 'red' as const, url: null, reason: 'Sonar Code Analysis failure' }
  const same = ciCheck(red, { ...when(minutesAfter(1)), parent: { ...red, reason: 'Sonar Code Analysis timed_out' } })
  expect(same).toMatchObject({ ok: false, inherited: true })
  expect(outcomeOf([same])).toBe('green')
  expect(stepOf([], [same])).toEqual({ kind: 'pass' })
  const fresh = ciCheck(red, { ...when(minutesAfter(1)), parent: { status: 'green', url: null, reason: null } })
  expect(fresh.inherited).toBeUndefined()
  expect(
    stepOf(
      Array.from({ length: MAX_RETRIES }, () => ({ at: MERGED, outcome: 'red' })),
      [fresh],
    ).kind,
  ).toBe('regress')
  // another check red on the parent, or a parent that has not finished, is no inheritance
  for (const parent of [
    { status: 'red' as const, url: null, reason: 'build failure' },
    { status: 'running' as const, url: null, reason: 'Sonar Code Analysis is still running' },
    { status: 'missing' as const, url: null, reason: 'no check ran' },
    null,
  ])
    expect(ciCheck(red, { ...when(minutesAfter(1)), parent }).inherited).toBeUndefined()
})

test('a red is inherited only where every failing check was red on the parent; one still running there is waited for', () => {
  const state = (...lines: ReturnType<typeof line>[]) => ciStateOf(lines)
  const of = (parent: ReturnType<typeof state>, minutes = 1) =>
    ciCheck(state(line('a', 'completed', 'failure'), line('b', 'completed', 'failure')), {
      ...when(minutesAfter(minutes)),
      parent,
    })
  // the parent names another red first: it is the whole set that is compared
  const both = state(line('b', 'completed', 'failure'), line('a', 'completed', 'failure'))
  expect(of(both)).toMatchObject({ inherited: true })
  const one = of(state(line('a', 'completed', 'failure'), line('b', 'completed', 'success')))
  expect(one.inherited).toBeUndefined()
  expect(one.detail).toContain('not red on the commit before it: b')
  // every red is the parent's, but a job of the commit's own has not ended: it may yet fail through the change
  const open = (minutes: number) =>
    ciCheck(state(line('a', 'completed', 'failure'), line('e2e', 'in_progress')), {
      ...when(minutesAfter(minutes)),
      parent: both,
    })
  expect(open(1)).toMatchObject({ ok: false, blocked: true })
  expect(open(241)).toMatchObject({ ok: false })
  expect(open(241).inherited).toBeUndefined()
  expect(open(241).blocked).toBeUndefined()
  const pending = state(line('a', 'completed', 'failure'), line('b', 'in_progress'))
  expect(of(pending)).toMatchObject({ ok: false, blocked: true })
  expect(of(pending, 61).blocked).toBeUndefined()
})

test('CI still running is blocked (neither a pass nor a regression) until an hour after the merge, then red', () => {
  const running = { status: 'running' as const, url: null, reason: 'build is still running' }
  const early = ciCheck(running, when(minutesAfter(59)))
  expect(early).toMatchObject({ ok: false, blocked: true, detail: expect.stringContaining('still running') })
  expect(outcomeOf([early])).toBe('blocked')
  const late = ciCheck(running, when(minutesAfter(61)))
  expect(late.blocked).toBeUndefined()
  expect(late).toMatchObject({ ok: false, detail: expect.stringContaining('CI did not finish') })
  expect(outcomeOf([late])).toBe('red')
})

const line = (name: string, status: string, conclusion: string | null = null) => ({
  name,
  status,
  conclusion,
  url: null,
})

test('checks only queued for a runner are blocked for four hours after the merge, then red with the runner text', () => {
  const queued = ciStateOf([line('a', 'completed', 'success'), line('b', 'queued', null)])
  expect(queued).toMatchObject({ status: 'running', queued: true })
  expect(ciCheck(queued, when(minutesAfter(61)))).toMatchObject({ ok: false, blocked: true })
  expect(outcomeOf([ciCheck(queued, when(minutesAfter(61)))])).toBe('blocked')
  const late = ciCheck(queued, when(minutesAfter(241)))
  expect(late).toMatchObject({ ok: false, detail: expect.stringContaining('never got a runner') })
  expect(late.blocked).toBeUndefined()
  expect(outcomeOf([late])).toBe('red')
})

test('a check in progress or a pending commit status keeps the hour, even beside queued checks', () => {
  const mixed = ciStateOf([line('a', 'in_progress', null), line('b', 'queued', null)])
  expect(mixed.queued).toBeUndefined()
  expect(ciCheck(mixed, when(minutesAfter(61)))).toMatchObject({
    ok: false,
    detail: expect.stringContaining('CI did not finish'),
  })
  expect(outcomeOf([ciCheck(mixed, when(minutesAfter(61)))])).toBe('red')
  const pending = ciStateOf([line('a', 'pending', null)])
  expect(pending.queued).toBeUndefined()
  expect(ciCheck(pending, when(minutesAfter(61))).blocked).toBeUndefined()
  expect(outcomeOf([ciCheck(pending, when(minutesAfter(61)))])).toBe('red')
  const queuedBeside = ciStateOf([line('a', 'queued', null), line('b', 'pending', null)])
  expect(queuedBeside.queued).toBeUndefined()
  expect(ciCheck(queuedBeside, when(minutesAfter(61))).blocked).toBeUndefined()
  expect(outcomeOf([ciCheck(queuedBeside, when(minutesAfter(61)))])).toBe('red')
})

test('no CI run is blocked for ten minutes after the merge, then passes: the repo may have none', () => {
  const missing = { status: 'missing' as const, url: null, reason: 'no check ran' }
  expect(ciCheck(missing, when(minutesAfter(9)))).toMatchObject({ ok: false, blocked: true })
  const none = ciCheck(missing, when(minutesAfter(10)))
  expect(none).toEqual({
    name: 'ci',
    ok: true,
    unread: true,
    unreadCode: 'no_run',
    detail: 'CI not read: no CI run found for abcdef0',
  })
  // a later commit that contains it and has a green run stands in
  expect(ciCheck(missing, { ...when(minutesAfter(10)), coveredBy: 'fedcba9876' })).toEqual({
    name: 'ci',
    ok: true,
    detail: 'no CI run for abcdef0, covered by fedcba9: a later commit that contains it, CI green',
  })
  // a mark, not an answer: the watch ends as a pass
  expect(outcomeOf([none])).toBe('green')
  expect(stepOf([], [none])).toEqual({ kind: 'pass' })
  // with no merge time the commit is old enough
  expect(ciCheck(missing, { sha: SHA, mergedAt: null, now: MERGED }).ok).toBe(true)
})

test('a make target that failed the same way before the ship is inherited: not red, not in the regression detail', () => {
  const before = [{ name: 'make verify', ok: false, detail: 'exit 2: drift-check: 3 pending updates (pid 4121)' }]
  const now: Check = { name: 'make verify', ok: false, detail: 'exit 2: drift-check: 7 pending updates (pid 9)' }
  const marked = markInherited([now], before)
  expect(marked).toEqual([{ ...now, inherited: true }])
  expect(outcomeOf(marked)).toBe('green')
  expect(stepOf([], marked)).toEqual({ kind: 'pass' })
  expect(regressionDetail([...marked, { name: 'probe', ok: false, detail: 'HTTP 503, expected 200' }])).toBe(
    'probe failed: HTTP 503, expected 200',
  )
})

test('only a make target inherits, and only from the same failure: another output, a green run, no run, a probe or the version do not', () => {
  const failing = (name: string, detail: string): Check => ({ name, ok: false, detail })
  const drift = { name: 'make verify', ok: false, detail: 'exit 2: drift-check failed' }
  const before = [
    drift,
    { name: 'deployed version', ok: false, detail: 'deployed abc is behind' },
    { name: 'probe', ok: false, detail: 'HTTP 503, expected 200' },
  ]
  const inheritedOf = (check: Check, baseline: Parameters<typeof markInherited>[1]) =>
    markInherited([check], baseline)[0]?.inherited
  expect(inheritedOf(failing('make verify', 'exit 1: a test broke'), before)).toBeUndefined()
  expect(inheritedOf(failing('make verify', drift.detail), [{ ...drift, ok: true }])).toBeUndefined()
  expect(inheritedOf(failing('make verify', drift.detail), null)).toBeUndefined()
  expect(inheritedOf(failing('deployed version', 'deployed abc is behind'), before)).toBeUndefined()
  expect(inheritedOf(failing('probe', 'HTTP 503, expected 200'), before)).toBeUndefined()
  expect(inheritedOf(failing('make verify', drift.detail), before)).toBe(true)
  // a check that was itself inherited before still counts as the failure that was there
  expect(inheritedOf(failing('make verify', drift.detail), [{ ...drift, inherited: true }])).toBe(true)
})

test('two runs of one red target that differ by a drift line are inherited; a new failing line is not', () => {
  const drift = (items: string[]) => `exit 2: checking drift\n${items.map((item) => `DRIFT ${item}`).join('\n')}`
  const before = [{ name: 'make verify', ok: false, detail: drift(['macos 26.1 pending', 'tailscale 1.90 behind']) }]
  const check = (detail: string): Check => ({ name: 'make verify', ok: false, detail })
  const inheritedOf = (detail: string) => markInherited([check(detail)], before)[0]?.inherited
  // one drift line more or fewer, a changed number, a changed exit code: the same red
  expect(inheritedOf(drift(['macos 26.2 pending', 'tailscale 1.92 behind']))).toBe(true)
  expect(inheritedOf(drift(['macos 26.1 pending']))).toBe(true)
  expect(inheritedOf(drift(['macos 26.1 pending', 'tailscale 1.90 behind']).replace('exit 2', 'exit 1'))).toBe(true)
  // a line the baseline never had is the change's
  expect(inheritedOf(drift(['macos 26.1 pending', 'weatherorb build broke']))).toBeUndefined()
  expect(inheritedOf(drift(['macos 26.1 pending', 'tailscale 1.90 behind', 'node 24.1 behind']))).toBeUndefined()
  expect(inheritedOf('exit 1: a test broke')).toBeUndefined()
  // a cut marker is no line, and a run that printed nothing is compared whole
  expect(inheritedOf(`${drift(['macos 26.1 pending'])}\n[… 12 lines cut]`)).toBe(true)
  expect(
    markInherited([check('exit 2: ')], [{ name: 'make verify', ok: false, detail: 'exit 2: ' }])[0]?.inherited,
  ).toBe(true)
  expect(markInherited([check('exit 2: ')], before)[0]?.inherited).toBeUndefined()
})

test('the failing lines of a red target may come from several earlier runs together: one line none of them had is the change’s', () => {
  const run = (...items: string[]): Check => ({ name: 'make verify', ok: false, detail: `exit 2: ${items.join('\n')}` })
  const before = [run('macos 26.1 pending'), run('tailscale 1.90 behind')]
  const inheritedOf = (check: Check) => markInherited([check], before)[0]?.inherited
  expect(inheritedOf(run('macos 26.1 pending', 'tailscale 1.90 behind'))).toBe(true)
  expect(inheritedOf(run('macos 26.1 pending', 'weatherorb build broke'))).toBeUndefined()
  // a run that was green is no part of the union
  const mixed = [run('macos 26.1 pending'), { name: 'make verify', ok: true, detail: 'exit 0' }]
  expect(markInherited([run('macos 26.1 pending')], mixed)[0]?.inherited).toBe(true)
})

test('the regression note names the failed checks first, then their first failing lines, then the cut output', () => {
  const output = [
    ...Array.from({ length: 150 }, (_, n) => `line ${n} of the output`),
    'ERROR: drift-check: tailscale is behind',
    'ERROR: drift-check: macos update pending',
    ...Array.from({ length: 50 }, (_, n) => `tail ${n}`),
  ].join('\n')
  const long: Check = { name: 'make verify', ok: false, detail: `exit 2: ${output}` }
  const probe: Check = { name: 'probe', ok: false, detail: 'HTTP 503, expected 200' }
  const detail = regressionDetail([long, probe])
  expect(detail.length).toBeLessThanOrEqual(1_900)
  const lines = detail.split('\n')
  expect(lines[0]).toBe('2 checks failed: make verify, probe')
  expect(lines[1]).toBe('make verify failed, first failing lines:')
  expect(lines[2]).toBe('  ERROR: drift-check: tailscale is behind')
  expect(lines[3]).toBe('  ERROR: drift-check: macos update pending')
  expect(detail.indexOf('output:')).toBeGreaterThan(detail.indexOf('macos update pending'))
  expect(detail).toMatch(/\[… \d+ lines cut\]/)
  expect(detail).toContain('probe failed: HTTP 503, expected 200')
})

test('globs: ** crosses directories, * and ? stay in one segment, the rest is literal', () => {
  expect(globMatches('apps/**', 'apps/a/b.ts')).toBe(true)
  expect(globMatches('apps/**', 'apps')).toBe(false)
  expect(globMatches('**/x.ts', 'x.ts')).toBe(true)
  expect(globMatches('**/x.ts', 'a/b/x.ts')).toBe(true)
  expect(globMatches('src/*.ts', 'src/a.ts')).toBe(true)
  expect(globMatches('src/*.ts', 'src/a/b.ts')).toBe(false)
  expect(globMatches('a?.ts', 'ab.ts')).toBe(true)
  expect(globMatches('a.b', 'axb')).toBe(false)
  expect(globMatches('Makefile', 'Makefile')).toBe(true)
})

const open = { now: at(1), until: at(120) }

test('a make red whose failing lines are host reachability is blocked: rechecked, never a regression', () => {
  // the 3407 nightly lines during the mini DNS outage, and the 3323 ssh and MacBook-offline lines
  const dns: Check = {
    name: 'make verify',
    ok: false,
    detail: `exit 2: urllib.error.URLError: <urlopen error [Errno -3] Temporary failure in name resolution>
socket.gaierror: [Errno 8] nodename nor servname provided, or not known
make: *** [verify] Error 1`,
  }
  const macbook: Check = {
    name: 'make verify',
    ok: false,
    detail: `exit 2: ssh: connect to host <host> port 2222: Operation timed out
ingest: <host> unreachable (MacBook asleep or offline)
make: *** [verify] Error 1`,
  }
  const reds = Array.from({ length: MAX_RETRIES }, (_, i) => ({ at: at(i), outcome: 'red' as const }))
  for (const check of [dns, macbook]) {
    const marked = markReachability([check], open)
    expect(marked[0]).toMatchObject({ ok: false, blocked: true })
    expect(outcomeOf(marked)).toBe('blocked')
    expect(stepOf(reds, marked)).toEqual({ kind: 'again' })
    expect(nextCheckAt({ startedAt: at(0), windowMs: 0 }, [{ at: at(10), outcome: 'blocked' }], timing)).toEqual(at(15))
  }
})

test('a red with any other failing line, a stale-data line among them, or a green or unnamed check is not reachability', () => {
  const mixed: Check = {
    name: 'make verify',
    ok: false,
    detail: `exit 2: ssh: connect to host <host> port 2222: Operation timed out
stale: iu-portal newest row 2026-11-23T20:56:11.991Z is 54.7h old (limit 48h)
make: *** [verify] Error 1`,
  }
  expect(markReachability([mixed], open)).toEqual([mixed])
  const stale: Check = { name: 'make verify', ok: false, detail: 'exit 2: stale: iu-portal is 54.7h old (limit 48h)' }
  expect(markReachability([stale], open)).toEqual([stale])
  expect(markReachability([red], open)).toEqual([red])
  expect(markReachability([green], open)).toEqual([green])
  const probe: Check = {
    name: 'probe',
    ok: false,
    detail: 'ssh: connect to host <host> port 2222: Operation timed out',
  }
  expect(markReachability([probe], open)).toEqual([probe])
  expect(
    stepOf(
      Array.from({ length: MAX_RETRIES }, () => ({ at: at(0), outcome: 'red' })),
      markReachability([mixed], open),
    ),
  ).toEqual({
    kind: 'regress',
    detail: expect.any(String),
  })
})

test('a reachability block lapses at its ceiling, and a cut detail is never blocked', () => {
  const ssh: Check = {
    name: 'make verify',
    ok: false,
    detail: 'exit 2: ssh: connect to host <host> port 2222: Operation timed out',
  }
  expect(markReachability([ssh], { now: at(119), until: at(120) })[0]).toMatchObject({ blocked: true })
  expect(markReachability([ssh], { now: at(120), until: at(120) })).toEqual([ssh])
  const cut: Check = {
    name: 'make verify',
    ok: false,
    detail: `exit 2: ssh: connect to host <host> port 2222: Operation timed out
[… 12 lines cut]
make: *** [verify] Error 1`,
  }
  expect(markReachability([cut], open)).toEqual([cut])
})

test('what reaches nothing that runs takes no blame for a red make target or probe; the commit’s own checks stay', () => {
  const red = (name: string): Check => ({
    name,
    ok: false,
    detail: 'ssh: connect to host x port 22: Connection refused',
  })
  const checks = ['make verify', 'site', 'ci', 'checkout', 'deployed version'].map(red)
  const retried = Array.from({ length: MAX_RETRIES }, () => ({ at: MERGED, outcome: 'red' as const }))
  const marked = markUnreached(retried, checks, false)
  expect(marked.map((check) => check.inherited === true)).toEqual([true, true, false, false, false])
  expect(markUnreached(retried, checks, true)).toEqual(checks)
  // before the retries are spent it is a red like any other, so a flap never enters a later ship's baseline
  expect(markUnreached(retried.slice(1), checks, false)).toEqual(checks)
})

test('the ships reach nothing only when every accepted one lists paths and deploys none', () => {
  const shipped = (deploys: boolean, paths: string[], result: 'accepted' | 'refused' = 'accepted') => ({
    result,
    evidence: [
      {
        id: 'e',
        kind: 'commits' as const,
        payload: { commits: [], landedAt: null, mergedSha: null, mergedAt: null, deploys, paths },
      },
    ],
  })
  expect(reachesRuntime([shipped(false, ['a.md'])])).toBe(false)
  expect(reachesRuntime([shipped(false, ['a.md']), shipped(true, ['a.ts'], 'refused')])).toBe(false)
  expect(reachesRuntime([shipped(true, ['a.ts']), shipped(false, ['a.md'])])).toBe(true)
  expect(reachesRuntime([shipped(false, [])])).toBe(true)
  expect(reachesRuntime([shipped(false, ['a.md', 'project.yaml'])])).toBe(true)
  // inert by `deploy.paths` alone: a script `make verify` runs, and the Makefile
  expect(reachesRuntime([shipped(false, ['scripts/verify.sh'])])).toBe(true)
  expect(reachesRuntime([shipped(false, ['Makefile'])])).toBe(true)
  // a full sample may have been cut
  expect(
    reachesRuntime([
      shipped(
        false,
        Array.from({ length: 100 }, (_, n) => `docs/${n}.md`),
      ),
    ]),
  ).toBe(true)
  expect(reachesRuntime([{ result: 'accepted', evidence: [] }])).toBe(true)
  expect(reachesRuntime([])).toBe(true)
})
const MIN = 60_000
const alert = (subject: string, upAgoMin: number | null, windowMin = 5): AlertState => ({
  subject,
  upAt: upAgoMin === null ? null : new Date(at(30).getTime() - upAgoMin * MIN),
  windowMs: windowMin * MIN,
})

test('the alert check: a down whose source was not read is blocked, not red, until the ceiling', () => {
  const unread = { ...alert('o/r:check', null), unread: "GitHub's rate limit" }
  const blocked = alertCheck([unread], at(30), at(60))
  expect(blocked).toMatchObject({ ok: false, blocked: true })
  expect(blocked?.detail).toContain("o/r:check (GitHub's rate limit)")
  expect(alertCheck([unread], at(60), at(60))).toEqual({ name: 'alert', ok: false, detail: 'still down: o/r:check' })
  // one down subject that was read keeps the whole check red
  expect(alertCheck([unread, alert('b', null)], at(30), at(60))?.blocked).toBeUndefined()
})

test('the alert check: red while a subject is down, blocked inside its window, green after one window up; none is no check', () => {
  expect(alertCheck([], at(30))).toBeNull()
  expect(alertCheck([alert('a', null)], at(30))).toEqual({ name: 'alert', ok: false, detail: 'still down: a' })
  // one down subject makes the whole check red, whatever the others do
  expect(alertCheck([alert('a', 20), alert('b', null), alert('c', 1)], at(30))).toMatchObject({
    ok: false,
    detail: 'still down: b',
  })
  const waiting = alertCheck([alert('a', 4)], at(30))
  expect(waiting).toMatchObject({ name: 'alert', ok: false, blocked: true })
  expect(waiting?.detail).toContain('a (window 5 min, up since')
  // the window is each subject's own: a long one still holds a subject another has cleared
  expect(alertCheck([alert('a', 6), alert('b', 6, 15)], at(30))).toMatchObject({ blocked: true })
  expect(alertCheck([alert('a', 5)], at(30))).toEqual({
    name: 'alert',
    ok: true,
    detail: '1 alert(s) up for at least one window',
  })
  expect(outcomeOf([green, alertCheck([alert('a', 4)], at(30)) as Check])).toBe('blocked')
  expect(outcomeOf([green, alertCheck([alert('a', null)], at(30)) as Check])).toBe('red')
})

test('the alert check: a down whose window began before the ship is blocked for two windows, then red', () => {
  const shipped = at(30)
  const before = { ...alert('a', null), downFrom: at(27) }
  // before and after the first end of its window
  for (const minute of [31, 36, 39]) {
    expect(alertCheck([before], at(minute), undefined, shipped)).toEqual({
      name: 'alert',
      ok: false,
      blocked: true,
      detail: 'still down, but its window began before the ship: a',
    })
  }
  const red = { name: 'alert', ok: false, detail: 'still down: a' }
  expect(alertCheck([before], at(40), undefined, shipped)).toEqual(red)
  expect(alertCheck([{ ...before, downFrom: at(31) }], at(32), undefined, shipped)).toEqual(red)
  expect(alertCheck([alert('a', null)], at(31), undefined, shipped)).toEqual(red)
  expect(alertCheck([before], at(31))).toEqual(red)
  // one new down subject beside an old one keeps the check red; an unread one beside it does not
  const fresh = { ...alert('b', null), downFrom: at(31) }
  expect(alertCheck([before, fresh], at(32), undefined, shipped)?.blocked).toBeUndefined()
  const unread = { ...alert('c', null), unread: "GitHub's rate limit" }
  expect(alertCheck([before, unread], at(32), at(60), shipped)?.blocked).toBe(true)
  // up again still waits one window
  expect(alertCheck([{ ...alert('a', 4), downFrom: at(27) }], at(30), undefined, shipped)?.blocked).toBe(true)
})

test('a change that reaches nothing that runs cannot excuse a subject that is down', () => {
  const down = alertCheck([alert('a', null)], at(30)) as Check
  const retried = Array.from({ length: MAX_RETRIES }, () => ({ at: at(0), outcome: 'red' as const }))
  expect(markUnreached(retried, [red, down], false).map((check) => check.inherited === true)).toEqual([true, false])
})

test('a new red that shows only make’s own closing line is not inherited from a red with other lines', () => {
  const run = (detail: string): Check => ({ name: 'make verify', ok: false, detail })
  const before = [run('exit 2: DRIFT macos 26.1 pending\nmake: *** [verify] Error 1')]
  expect(markInherited([run('exit 2: make: *** [verify] Error 2')], before)[0]?.inherited).toBeUndefined()
  // make's line names the target: a drift line shared with an earlier run under another target is the change's
  expect(
    markInherited([run('exit 2: DRIFT macos 26.1 pending\nmake[1]: *** [drift] Error 1')], before)[0]?.inherited,
  ).toBeUndefined()
})

test('a new make line beside an old drift line is the change’s: a line none of the earlier runs had is new', () => {
  const run = (detail: string): Check => ({ name: 'make verify', ok: false, detail })
  const noRule = "make: *** No rule to make target 'verify-next'.  Stop."
  const before = [run('exit 2: DRIFT a pending'), run('exit 2: DRIFT a pending\nmake: *** [verify] Error 1')]
  expect(markInherited([run(`exit 2: DRIFT a pending\n${noRule}`)], before)[0]?.inherited).toBeUndefined()
  expect(markInherited([run('exit 2: DRIFT a pending\nmake: *** [verify] Error 2')], before)[0]?.inherited).toBe(true)
})

test('the same curl error under a new make target is the change’s: the target line is part of the failure', () => {
  const run = (target: string): Check => ({
    name: 'make verify',
    ok: false,
    detail: `exit 2: curl: (6) Could not resolve host: example.com\nmake: *** [${target}] Error 6`,
  })
  expect(markInherited([run('verify-production')], [run('verify-next')])[0]?.inherited).toBeUndefined()
  expect(markInherited([run('verify-next')], [run('verify-next')])[0]?.inherited).toBe(true)
})

test('live proof: a green version check proves it at the watch; a push or a lead only a healthy verify; none nothing', () => {
  const probes = [{ name: 'site', http: 'https://example.com', expect: 200 }]
  const version: Check = { name: 'deployed version', ok: true, detail: 'holds', deployed: 'abc' }
  const ci: Check = { name: 'ci', ok: true, detail: 'CI green' }
  const site: Check = { name: 'site', ok: true, detail: 'HTTP 200' }
  expect(liveProof({ mode: 'make', probes, checks: [version, red] })).toEqual({ by: 'watch', commit: 'abc' })
  expect(liveProof({ mode: 'make', probes, checks: [green] })).toBeNull()
  expect(liveProof({ mode: 'auto', probes, checks: [green, ci] })).toEqual({ by: 'verify' })
  expect(liveProof({ mode: 'agentic', probes, checks: [site] })).toEqual({ by: 'verify' })
  expect(liveProof({ mode: 'auto', probes, checks: [green, { ...ci, ok: false }] })).toBeNull()
  expect(liveProof({ mode: 'auto', probes, checks: [{ ...red, ok: true, inherited: true }] })).toBeNull()
  expect(liveProof({ mode: 'agentic', probes, checks: [ci] })).toBeNull()
  expect(liveProof({ mode: 'none', probes, checks: [green, site] })).toBeNull()
})
