import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fixDeps } from '../../src/adapters/hygiene/fixes/deps.ts'
import { runFixes } from '../../src/adapters/hygiene/fixes/index.ts'
import { depsProbe, type Released } from '../../src/adapters/hygiene/probes/deps.ts'
import { foldDependencies } from '../../src/domains/hygiene/dependency-refresh.ts'
import { fixStale } from '../../src/adapters/hygiene/fixes/stale.ts'
import { defaultTools, type Tools } from '../../src/adapters/hygiene/git.ts'
import type { CiWait } from '../../src/adapters/hygiene/fixes/landing.ts'
import type { Checkout } from '../../src/domains/hygiene/hygiene-model.ts'
import { HYGIENE_DEFAULTS } from '@software-factory/contract'
import { PassStopped, withPassStop } from '../../src/kernel/pass-stop.ts'

const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
}
let base: string
let counter = 0

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  const result = Bun.spawnSync(['git', ...args], { cwd, env: { ...process.env, ...ID, ...env } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'factory-hygiene-fix-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

/** A bare origin with master holding `files`, a clone, and the detached throwaway worktree of origin/master a sweep gets. */
function fixture(files: Record<string, string> = { 'a.txt': 'a' }) {
  const n = ++counter
  const origin = join(base, `origin-${n}.git`)
  const work = join(base, `work-${n}`)
  mkdirSync(origin)
  mkdirSync(work)
  git(origin, ['init', '-q', '--bare', '-b', 'master'])
  git(work, ['init', '-q', '-b', 'master'])
  // a fixture adds a worktree: git's auto maintenance would prune its record mid-add (see stale.test.ts)
  git(work, ['config', 'maintenance.auto', 'false'])
  git(work, ['remote', 'add', 'origin', origin])
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, file)), { recursive: true })
    writeFileSync(join(work, file), text)
  }
  git(work, ['add', '-A'])
  git(work, ['commit', '-q', '-m', 'init'])
  git(work, ['push', '-q', 'origin', 'master'])
  git(work, ['remote', 'set-head', 'origin', 'master'])
  const throwaway = join(base, 'hygiene', `t-${n}`)
  git(work, ['worktree', 'add', '-q', '--detach', throwaway, 'origin/master'])
  // a sweep's checkout has an identity through the host's git config; the test gives it one
  git(throwaway, ['config', 'user.name', 'T'])
  git(throwaway, ['config', 'user.email', 't@example.com'])
  const checkout: Checkout = { path: throwaway, ref: git(throwaway, ['rev-parse', 'HEAD']).trim(), source: work }
  return { n, origin, work, throwaway, checkout }
}

const remoteBranches = (origin: string): string[] =>
  git(origin, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).trim().split('\n').sort()

function branch(work: string, name: string, ageDays: number, mergeIt = false): void {
  const date = new Date(Date.now() - ageDays * 86_400_000).toISOString()
  git(work, ['checkout', '-q', '-b', name, 'master'])
  writeFileSync(join(work, `${name}.txt`), name)
  git(work, ['add', '-A'])
  git(work, ['commit', '-q', '-m', name], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })
  git(work, ['push', '-q', 'origin', name])
  git(work, ['checkout', '-q', 'master'])
  if (mergeIt) {
    git(work, ['merge', '-q', '--ff-only', name])
    git(work, ['push', '-q', 'origin', 'master'])
  }
  git(work, ['fetch', '-q', 'origin'])
}

const tools = defaultTools()

/** A gh whose `pr list --state closed` prints `closed`, `--state open` prints `open`, and any other `pr list` prints none. */
function prGh(closed: string, open = '[]'): string {
  const script = join(base, `gh-${++counter}`)
  writeFileSync(
    script,
    `#!/bin/sh\ncase "$*" in *"--state closed"*) printf '%s' '${closed}' ;; *"--state open"*) case "$*" in *--base*) printf '[]' ;; *) printf '%s' '${open}' ;; esac ;; *) printf '%s' '[]' ;; esac\n`,
  )
  chmodSync(script, 0o755)
  return script
}

/** A gh that answers `pr list --state closed` for one head only, as a bulk read of the newest pull requests would miss an old one. */
function headGh(head: string, json: string): string {
  const script = join(base, `gh-${++counter}`)
  writeFileSync(
    script,
    `#!/bin/sh\ncase "$*" in *"--head ${head}"*) case "$*" in *"--state closed"*) printf '%s' '${json}' ;; *) printf '[]' ;; esac ;; *) printf '[]' ;; esac\n`,
  )
  chmodSync(script, 0o755)
  return script
}

describe('fixStale', () => {
  test('deletes the merged remote branches and nothing else', async () => {
    const f = fixture()
    branch(f.work, 'done-one', 3, true)
    branch(f.work, 'old-one', 90)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const entries = await fixStale(tools, f.checkout, new Set(['stale:branches', 'stale:worktrees']))
    expect(entries).toEqual([{ key: 'stale:branches', outcome: 'fixed', detail: 'deleted 1 remote branch' }])
    expect(remoteBranches(f.origin)).toEqual(['master', 'old-one'])
    // run again: nothing is left to do, which is no entry and no error
    expect(await fixStale(tools, f.checkout, new Set(['stale:branches']))).toEqual([])
  })

  test('deletes an untouched branch whose pull request closed unmerged at its tip, and no other', async () => {
    const f = fixture()
    branch(f.work, 'closed-one', 90)
    branch(f.work, 'open-one', 90)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const headOid = git(f.work, ['rev-parse', 'closed-one']).trim()
    const row = { headRefName: 'closed-one', headRefOid: headOid, isCrossRepository: false }
    const entries = await fixStale(
      { ...tools, gh: prGh(JSON.stringify([row])) },
      f.checkout,
      new Set(['stale:branches']),
    )
    expect(entries).toEqual([{ key: 'stale:branches', outcome: 'fixed', detail: 'deleted 1 remote branch' }])
    expect(remoteBranches(f.origin)).toEqual(['master', 'open-one'])
  })

  test('deletes an untouched branch whose pull request closed unmerged long ago, past the newest pull requests read', async () => {
    const f = fixture()
    branch(f.work, 'old-closed-one', 90)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const row = {
      headRefName: 'old-closed-one',
      headRefOid: git(f.work, ['rev-parse', 'old-closed-one']).trim(),
      isCrossRepository: false,
    }
    const gh = headGh('old-closed-one', JSON.stringify([row]))
    const entries = await fixStale({ ...tools, gh }, f.checkout, new Set(['stale:branches']))
    expect(entries).toEqual([{ key: 'stale:branches', outcome: 'fixed', detail: 'deleted 1 remote branch' }])
    expect(remoteBranches(f.origin)).toEqual(['master'])
  })

  test('a branch that moved on origin after the sweep fetched is refused, not deleted with its new commit', async () => {
    const f = fixture()
    branch(f.work, 'moved-two', 90)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const row = {
      headRefName: 'moved-two',
      headRefOid: git(f.work, ['rev-parse', 'moved-two']).trim(),
      isCrossRepository: false,
    }
    // another clone moves the branch on origin; the sweep's remote-tracking ref (shared with f.work) still holds the old tip
    const other = join(base, `other-${f.n}`)
    git(base, ['clone', '-q', f.origin, other])
    git(other, ['checkout', '-q', 'moved-two'])
    git(other, ['commit', '-q', '--allow-empty', '-m', 'late'])
    git(other, ['push', '-q', 'origin', 'moved-two'])
    const gh = headGh('moved-two', JSON.stringify([row]))
    const [entry] = await fixStale({ ...tools, gh }, f.checkout, new Set(['stale:branches']))
    expect(entry).toMatchObject({ key: 'stale:branches', outcome: 'failed', detail: expect.stringContaining('0 of 1') })
    expect(remoteBranches(f.origin)).toContain('moved-two')
  })

  test('a branch deleted on origin after the sweep fetched counts as deleted', async () => {
    const f = fixture()
    branch(f.work, 'gone-late', 90)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const row = {
      headRefName: 'gone-late',
      headRefOid: git(f.work, ['rev-parse', 'gone-late']).trim(),
      isCrossRepository: false,
    }
    const other = join(base, `other-${f.n}`)
    git(base, ['clone', '-q', f.origin, other])
    git(other, ['push', '-q', 'origin', '--delete', 'gone-late'])
    const gh = headGh('gone-late', JSON.stringify([row]))
    const entries = await fixStale({ ...tools, gh }, f.checkout, new Set(['stale:branches']))
    expect(entries).toEqual([{ key: 'stale:branches', outcome: 'fixed', detail: 'deleted 1 remote branch' }])
    expect(remoteBranches(f.origin)).toEqual(['master'])
  })

  test('a branch that is also the head of an open pull request keeps its branch', async () => {
    const f = fixture()
    branch(f.work, 'reopened-one', 90)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const row = {
      headRefName: 'reopened-one',
      headRefOid: git(f.work, ['rev-parse', 'reopened-one']).trim(),
      isCrossRepository: false,
    }
    const json = JSON.stringify([row])
    const entries = await fixStale({ ...tools, gh: prGh(json, json) }, f.checkout, new Set(['stale:branches']))
    expect(entries).toEqual([])
    expect(remoteBranches(f.origin)).toContain('reopened-one')
  })

  test('a branch that moved past its closed pull request keeps its branch', async () => {
    const f = fixture()
    branch(f.work, 'moved-one', 90)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const row = { headRefName: 'moved-one', headRefOid: 'f'.repeat(40), isCrossRepository: false }
    const entries = await fixStale(
      { ...tools, gh: prGh(JSON.stringify([row])) },
      f.checkout,
      new Set(['stale:branches']),
    )
    expect(entries).toEqual([])
    expect(remoteBranches(f.origin)).toContain('moved-one')
  })

  test("a lead's branch closed unmerged is left for a lead", async () => {
    const f = fixture()
    const date = new Date(Date.now() - 90 * 86_400_000).toISOString()
    git(f.work, ['checkout', '-q', '-b', 'factory/9-1', 'master'])
    writeFileSync(join(f.work, 'lead.txt'), 'lead')
    git(f.work, ['add', '-A'])
    git(f.work, ['commit', '-q', '-m', 'lead'], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })
    git(f.work, ['push', '-q', 'origin', 'factory/9-1'])
    git(f.work, ['checkout', '-q', 'master'])
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const headOid = git(f.work, ['rev-parse', 'factory/9-1']).trim()
    const row = { headRefName: 'factory/9-1', headRefOid: headOid, isCrossRepository: false }
    const entries = await fixStale(
      { ...tools, gh: prGh(JSON.stringify([row])) },
      f.checkout,
      new Set(['stale:branches']),
    )
    expect(entries).toEqual([])
    expect(remoteBranches(f.origin)).toContain('factory/9-1')
  })

  test('a branch the remote refuses to delete is a failed fix with the remote words', async () => {
    const f = fixture()
    branch(f.work, 'prot', 3, true)
    const hook = join(f.origin, 'hooks', 'pre-receive')
    writeFileSync(
      hook,
      '#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = refs/heads/prot ] && [ "$new" = 0000000000000000000000000000000000000000 ]; then echo "protected branch" >&2; exit 1; fi\ndone\n',
    )
    chmodSync(hook, 0o755)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const [entry] = await fixStale(tools, f.checkout, new Set(['stale:branches']))
    expect(entry).toMatchObject({ key: 'stale:branches', outcome: 'failed', detail: expect.stringContaining('0 of 1') })
    expect(entry?.output?.[0]).toContain('prot:')
    expect(remoteBranches(f.origin)).toContain('prot')
  })

  test("a lead's own worktree is left alone, merged, idle or prunable: its finalization removes it", async () => {
    const f = fixture()
    branch(f.work, 'lead9', 3, true)
    git(f.work, ['branch', '-m', 'lead9', 'factory/9-1'])
    git(f.work, ['commit', '-q', '--allow-empty', '-m', 'later'])
    git(f.work, ['push', '-q', 'origin', 'master'])
    const wts = join(base, 'wts')
    const idle = join(wts, `factory-9-1`)
    const gone = join(wts, `factory-9-2`)
    git(f.work, ['worktree', 'add', '-q', idle, 'factory/9-1'])
    git(f.work, ['worktree', 'add', '-q', gone, '-b', 'factory/9-2'])
    rmSync(gone, { recursive: true })
    const dir = git(idle, ['rev-parse', '--absolute-git-dir']).trim()
    const old = new Date(Date.now() - 4 * 86_400_000)
    for (const name of ['index', 'HEAD']) utimesSync(join(dir, name), old, old)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    expect(await fixStale(tools, f.checkout, new Set(['stale:worktrees']))).toEqual([])
    expect(git(f.work, ['worktree', 'list'])).toContain('factory-9-1')
    expect(git(f.work, ['worktree', 'list'])).toContain('factory-9-2')
  })

  test('removes a merged idle worktree and a prunable one; a dirty one stays and fails the fix', async () => {
    const f = fixture()
    branch(f.work, 'done-two', 3, true)
    branch(f.work, 'done-three', 3, true)
    git(f.work, ['commit', '-q', '--allow-empty', '-m', 'later'])
    git(f.work, ['push', '-q', 'origin', 'master'])
    const wts = join(base, 'wts')
    const idle = (path: string) => {
      const dir = git(path, ['rev-parse', '--absolute-git-dir']).trim()
      const old = new Date(Date.now() - 4 * 86_400_000)
      for (const name of ['index', 'HEAD']) utimesSync(join(dir, name), old, old)
    }
    const clean = join(wts, `clean-${f.n}`)
    const dirty = join(wts, `dirty-${f.n}`)
    const gone = join(wts, `gone-${f.n}`)
    git(f.work, ['worktree', 'add', '-q', clean, 'done-two'])
    git(f.work, ['worktree', 'add', '-q', dirty, 'done-three'])
    git(f.work, ['worktree', 'add', '-q', gone, '-b', 'gone-branch'])
    rmSync(gone, { recursive: true })
    writeFileSync(join(dirty, 'wip.txt'), 'work in progress')
    idle(clean)
    idle(dirty)
    git(f.throwaway, ['fetch', '-q', 'origin'])
    const [entry] = await fixStale(tools, f.checkout, new Set(['stale:worktrees']))
    expect(entry).toMatchObject({
      key: 'stale:worktrees',
      outcome: 'failed',
      detail: expect.stringContaining('2 of 3'),
    })
    expect(git(f.work, ['worktree', 'list'])).not.toContain(`clean-${f.n}`)
    expect(git(f.work, ['worktree', 'list'])).not.toContain(`gone-${f.n}`)
    expect(git(f.work, ['worktree', 'list'])).toContain(`dirty-${f.n}`)
  })
})

// ---- deps ------------------------------------------------------------------------------------------------------------------

const NOW = new Date('2026-11-18T12:00:00Z')
const TABLE = `|--|
| Package | Current | Update | Latest |
|--|
| hono | 4.2.3 | 4.2.9 | 4.2.9 |
| typescript (dev) | 5.8.0 | 5.9.1 | 5.9.1 |
| left-pad | 1.0.0 | 1.0.1 | 2.0.0 |
|--|
`
const PKG = `${JSON.stringify({ dependencies: { hono: '4.2.3' }, devDependencies: { typescript: '5.8.0' } }, null, 2)}\n`

/** A bun that prints `table` for `outdated` and, for `add`, rewrites the version of each named package in package.json. */
function fakeBun(table: string): string {
  const dir = mkdtempSync(join(base, 'bun-'))
  writeFileSync(join(dir, 'outdated.txt'), table)
  writeFileSync(
    join(dir, 'add.js'),
    `const fs = require('fs'); const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
for (const arg of process.argv.slice(2).filter((a) => !a.startsWith('-'))) {
  const at = arg.lastIndexOf('@'); const name = arg.slice(0, at)
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) if (pkg[section]?.[name]) pkg[section][name] = arg.slice(at + 1)
}
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\\n')`,
  )
  const script = join(dir, 'bun')
  writeFileSync(
    script,
    `#!/bin/sh\ncase "$1" in\n  outdated) cat "${dir}/outdated.txt" ;;\n  add) shift; exec "${process.execPath}" "${dir}/add.js" "$@" ;;\n  *) exit 0 ;;\nesac\n`,
  )
  chmodSync(script, 0o755)
  return script
}

const released = (daysAgo: number) => async () => new Date(NOW.getTime() - daysAgo * 86_400_000)
const withBun = (table = TABLE, slot = ['env']): Tools => ({ ...defaultTools(), bun: fakeBun(table), slot })
const MAKE_GREEN = 'check-fast:\n\t@echo green\n'

/** A pre-push hook in the fixture's repo that leaves a marker and commits onto the branch being pushed. */
function committingPrePush(work: string, n: number): string {
  const marker = join(base, `pre-push-ran-${n}`)
  const hook = join(work, '.git', 'hooks', 'pre-push')
  writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\ngit commit -q --allow-empty -m notes\n`)
  chmodSync(hook, 0o755)
  return marker
}

/** A git that appends each command line to `log`, then runs the real git: the refspec a push sends is what the test reads. */
function loggingGit(): { git: string; log: string } {
  const n = ++counter
  const log = join(base, `git-${n}.log`)
  const script = join(base, `git-${n}`)
  writeFileSync(script, `#!/bin/sh\necho "$*" >> "${log}"\nexec git "$@"\n`)
  chmodSync(script, 0o755)
  return { git: script, log }
}

describe('fixDeps', () => {
  test('bumps the patches past their cooldown, runs the check, pushes to the default branch; a minor is left to a lead', async () => {
    const f = fixture({ 'package.json': PKG, 'bun.lock': '{}\n', Makefile: MAKE_GREEN })
    const entries = await fixDeps(withBun(), f.checkout, {
      landing: 'push',
      ciWorkflow: 'ci.yml',
      released: released(30),
      now: NOW,
    })
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      key: 'deps',
      outcome: 'fixed',
      detail: expect.stringContaining('bumped 1 package (hono)'),
    })
    expect(git(f.origin, ['log', '-1', '--format=%s', 'master']).trim()).toBe('chore(deps): bump 1 patch package')
    const pkg = JSON.parse(git(f.origin, ['show', 'master:package.json']))
    expect(pkg.dependencies.hono).toBe('4.2.9')
    expect(pkg.devDependencies.typescript).toBe('5.8.0')
  })

  test('a pre-push hook that commits: the default branch takes the checked sha alone', async () => {
    const f = fixture({ 'package.json': PKG, 'bun.lock': '{}\n', Makefile: MAKE_GREEN })
    const marker = committingPrePush(f.work, f.n)
    const { git: logging, log } = loggingGit()
    const entries = await fixDeps({ ...withBun(), git: logging }, f.checkout, {
      landing: 'push',
      ciWorkflow: 'ci.yml',
      released: released(30),
      now: NOW,
    })
    expect(entries[0]).toMatchObject({ key: 'deps', outcome: 'fixed' })
    const bump = git(f.throwaway, ['rev-parse', 'HEAD~1']).trim()
    expect(existsSync(marker)).toBe(true)
    expect(readFileSync(log, 'utf8')).toContain(`push -q origin ${bump}:refs/heads/master`)
    expect(git(f.origin, ['rev-parse', 'master']).trim()).toBe(bump)
    expect(git(f.origin, ['log', '--format=%s', 'master'])).not.toContain('notes')
  })

  test('a minor bump is no scripted commit: nothing is pushed and the finding stays for a lead', async () => {
    const f = fixture({ 'package.json': PKG, 'bun.lock': '{}\n', Makefile: MAKE_GREEN })
    const before = git(f.origin, ['rev-parse', 'master']).trim()
    const table =
      '|--|\n| Package | Current | Update | Latest |\n|--|\n| typescript (dev) | 5.8.0 | 5.9.1 | 5.9.1 |\n|--|\n'
    const input = { landing: 'push' as const, ciWorkflow: 'ci.yml', released: released(30), now: NOW }
    expect(await fixDeps(withBun(table), f.checkout, input)).toEqual([])
    expect(git(f.origin, ['rev-parse', 'master']).trim()).toBe(before)
    // through the sweep: the rerun still names the finding, so the Issue for a lead is filed
    const finding = { probe: 'deps' as const, key: 'deps', title: 't', lines: [], count: 1 }
    const report = { ref: f.checkout.ref, scope: 'full' as const, runs: [], findings: [finding], stale: [], slop: [] }
    const { report: after, fixes } = await runFixes({
      tools: withBun(table),
      checkout: f.checkout,
      report,
      options: { sweep: { holds: [] }, landing: 'push', project: 'demo', ciWorkflow: 'ci.yml' },
      released: released(30),
      now: NOW,
      sweepAgain: async () => report,
    })
    expect(fixes).toEqual([])
    expect(after.findings.map((item) => item.key)).toEqual(['deps'])
  })

  test('a red check pushes nothing and puts its output on the failure', async () => {
    const f = fixture({
      'package.json': PKG,
      'bun.lock': '{}\n',
      Makefile: 'check-fast:\n\t@echo boom-in-test\n\t@exit 1\n',
    })
    const before = git(f.origin, ['rev-parse', 'master']).trim()
    const [entry] = await fixDeps(withBun(), f.checkout, {
      landing: 'push',
      ciWorkflow: 'ci.yml',
      released: released(30),
      now: NOW,
    })
    expect(entry).toMatchObject({ outcome: 'failed', detail: expect.stringContaining('make check-fast is red') })
    expect(entry?.output?.join('\n')).toContain('boom-in-test')
    expect(git(f.origin, ['rev-parse', 'master']).trim()).toBe(before)
  })

  test('no test slot in time is deferred', async () => {
    const f = fixture({ 'package.json': PKG, 'bun.lock': '{}\n', Makefile: MAKE_GREEN })
    const before = git(f.origin, ['rev-parse', 'master']).trim()
    const [late] = await fixDeps(withBun(TABLE, ['sh', '-c', 'exit 75', 'sh']), f.checkout, {
      landing: 'push',
      ciWorkflow: 'ci.yml',
      released: released(30),
      now: NOW,
    })
    expect(late).toMatchObject({ outcome: 'deferred' })
    expect(git(f.origin, ['rev-parse', 'master']).trim()).toBe(before)
  })

  test('a push refused because the branch moved is deferred, not a failed script', async () => {
    const f = fixture({ 'package.json': PKG, 'bun.lock': '{}\n', Makefile: MAKE_GREEN })
    git(f.work, ['commit', '-q', '--allow-empty', '-m', 'someone else'])
    git(f.work, ['push', '-q', 'origin', 'master'])
    const [entry] = await fixDeps(withBun(), f.checkout, {
      landing: 'push',
      ciWorkflow: 'ci.yml',
      released: released(30),
      now: NOW,
    })
    expect(entry).toMatchObject({ outcome: 'deferred', detail: 'master moved: asked again at the next pass' })
    expect(git(f.origin, ['log', '-1', '--format=%s', 'master']).trim()).toBe('someone else')
  })

  test('with every version inside its cooldown nothing is bumped', async () => {
    const f = fixture({ 'package.json': PKG, 'bun.lock': '{}\n', Makefile: MAKE_GREEN })
    const before = git(f.origin, ['rev-parse', 'master']).trim()
    const table = TABLE.replace('| left-pad | 1.0.0 | 1.0.1 | 2.0.0 |\n', '')
    expect(
      await fixDeps(withBun(table), f.checkout, {
        landing: 'push',
        ciWorkflow: 'ci.yml',
        released: released(1),
        now: NOW,
      }),
    ).toEqual([])
    expect(git(f.origin, ['rev-parse', 'master']).trim()).toBe(before)
  })

  test('a package.json without a tracked bun.lock is not ours', async () => {
    const f = fixture({ 'package.json': PKG, 'package-lock.json': '{}\n', Makefile: MAKE_GREEN })
    const before = git(f.origin, ['rev-parse', 'master']).trim()
    const [entry] = await fixDeps(withBun(), f.checkout, {
      landing: 'push',
      ciWorkflow: 'ci.yml',
      released: released(30),
      now: NOW,
    })
    expect(entry).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('not a bun repo') })
    expect(git(f.origin, ['rev-parse', 'master']).trim()).toBe(before)
  })

  test('a patch listed after more than 40 majors is still bumped', async () => {
    const f = fixture({ 'package.json': PKG, 'bun.lock': '{}\n', Makefile: MAKE_GREEN })
    const majors = Array.from({ length: 45 }, (_, i): [string, string, string, string] => [
      `major-${i}`,
      '1.0.0',
      '2.0.0',
      '',
    ])
    const [entry] = await fixDeps(withBun(recursiveTable(...majors, ['hono', '4.2.3', '4.2.9', ''])), f.checkout, {
      landing: 'push',
      ciWorkflow: 'ci.yml',
      released: released(30),
      now: NOW,
    })
    expect(entry).toMatchObject({ outcome: 'fixed', detail: expect.stringContaining('bumped 1 package (hono)') })
    expect(pushed(f.origin).dependencies?.hono).toBe('4.2.9')
  })

  test('a version with no release date is never bumped by script', async () => {
    const f = fixture({ 'package.json': PKG, 'bun.lock': '{}\n', Makefile: MAKE_GREEN })
    const entries = await fixDeps(withBun(), f.checkout, {
      landing: 'push',
      ciWorkflow: 'ci.yml',
      released: async () => undefined,
      now: NOW,
    })
    expect(entries).toEqual([])
  })
})

// ---- deps, workspaces and the basalt-server hold ---------------------------------------------------------------------------

const pkgText = (value: Record<string, unknown>): string => `${JSON.stringify(value, null, 2)}\n`
const WS_ROOT = {
  name: 'mono',
  private: true,
  workspaces: ['apps/*', 'packages/*'],
  dependencies: { hono: '4.2.3' },
  devDependencies: { typescript: '^5.8.0' },
}
const WS_API = { name: '@x/api', dependencies: { elysia: '1.4.32', zod: '^3.22.0' } }
const WS_LIB = { name: '@x/lib', dependencies: { kleur: '4.1.0', hono: '4.2.3' }, devDependencies: { ms: '^2.1.0' } }

/** `bun outdated --recursive` rows: package cell, current, latest, workspace. */
const recursiveTable = (...rows: [string, string, string, string][]): string =>
  [
    '| Package | Current | Update | Latest | Workspace |',
    '|--|',
    ...rows.map(
      ([name, current, latest, workspace]) => `| ${name} | ${current} | ${current} | ${latest} | ${workspace} |`,
    ),
    '',
  ].join('\n')

const WS_TABLE = recursiveTable(
  ['hono', '4.2.3', '4.2.9', 'mono'],
  ['hono', '4.2.3', '4.2.9', '@x/lib'],
  ['zod', '3.22.0', '3.23.8', '@x/api'],
  ['kleur', '4.1.0', '4.1.5', '@x/lib'],
  ['typescript (dev)', '5.8.0', '5.9.1', 'mono'],
  ['ms (dev)', '2.1.0', '2.1.3', '@x/lib'],
)

/** A workspace repo; `installed` puts files under the checkout's (untracked) `node_modules`. */
function monorepo(installed: Record<string, string> = {}) {
  const f = fixture({ 'bun.lock': '{}\n', Makefile: MAKE_GREEN, '.gitignore': 'node_modules\n' })
  const put = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(f.throwaway, file)), { recursive: true })
      writeFileSync(join(f.throwaway, file), text)
    }
  }
  put({
    'package.json': pkgText(WS_ROOT),
    'apps/api/package.json': pkgText(WS_API),
    'packages/lib/package.json': pkgText(WS_LIB),
  })
  git(f.throwaway, ['add', '-A'])
  git(f.throwaway, ['commit', '-q', '-m', 'workspaces'])
  git(f.throwaway, ['push', '-q', 'origin', 'HEAD:refs/heads/master'])
  put({ 'node_modules/.keep': '', ...installed })
  return f
}

const holds = (versions: unknown): Record<string, string> => ({
  'node_modules/basalt-server/versions.json': typeof versions === 'string' ? versions : JSON.stringify(versions),
})

const runWs = (f: ReturnType<typeof fixture>, table: string, dates: Released) =>
  fixDeps(withBun(table), f.checkout, { landing: 'push', ciWorkflow: 'ci.yml', released: dates, now: NOW })

const pushed = (origin: string, dir = ''): Record<string, Record<string, string>> =>
  JSON.parse(git(origin, ['show', `master:${dir}package.json`]))

const releasedByName =
  (ages: Record<string, number>, otherwise = 30): Released =>
  async ({ name, version }) =>
    released(ages[`${name}@${version}`] ?? otherwise)()

describe('fixDeps across workspaces', () => {
  test('bumps the patches of every workspace in one commit: exact stays exact, a caret keeps its caret', async () => {
    const f = monorepo()
    const before = git(f.origin, ['rev-parse', 'master']).trim()
    const [entry] = await runWs(f, WS_TABLE, released(30))
    expect(entry).toMatchObject({ outcome: 'fixed', detail: expect.stringContaining('bumped 3 packages') })
    expect(git(f.origin, ['rev-list', '--count', `${before}..master`]).trim()).toBe('1')
    expect(pushed(f.origin).dependencies).toEqual({ hono: '4.2.9' })
    // the minors (typescript, zod) stay with a lead
    expect(pushed(f.origin).devDependencies).toEqual({ typescript: '^5.8.0' })
    expect(pushed(f.origin, 'apps/api/').dependencies).toEqual({ elysia: '1.4.32', zod: '^3.22.0' })
    expect(pushed(f.origin, 'packages/lib/').dependencies).toEqual({ hono: '4.2.9', kleur: '4.1.5' })
    expect(pushed(f.origin, 'packages/lib/').devDependencies).toEqual({ ms: '^2.1.3' })
    // a package of two workspaces is one line of the message
    expect(git(f.origin, ['log', '-1', '--format=%b', 'master']).match(/- hono /g)).toHaveLength(1)
  })

  test("a root bun still calls by its lockfile's old name is bumped, a catalog row is a lead's", async () => {
    const f = monorepo()
    const table = recursiveTable(
      ['hono', '4.2.3', '4.2.9', 'old-name'],
      ['zod', '3.22.0', '3.23.8', 'catalog (@x/api)'],
    )
    const [entry] = await runWs(f, table, released(30))
    expect(entry).toMatchObject({ outcome: 'fixed', detail: expect.stringContaining('bumped 1 package') })
    expect(pushed(f.origin).dependencies).toEqual({ hono: '4.2.9' })
    expect(pushed(f.origin, 'apps/api/').dependencies?.zod).toBe('^3.22.0')
  })

  test('a version younger than seven days in a workspace is held', async () => {
    const f = monorepo()
    const [entry] = await runWs(f, WS_TABLE, releasedByName({ 'kleur@4.1.5': 6 }))
    expect(entry).toMatchObject({ outcome: 'fixed', detail: expect.stringContaining('bumped 2 packages') })
    expect(pushed(f.origin, 'packages/lib/').dependencies).toEqual({ hono: '4.2.9', kleur: '4.1.0' })
  })

  test('a basalt-server candidate, a minor and a major are never scripted, whatever their age; a patch beside them is', async () => {
    const f = monorepo(holds({ elysia: '2.0.0-rc.3', zod: '4.0.0' }))
    const table = recursiveTable(
      ['elysia', '1.4.32', '2.1.0', '@x/api'],
      ['kleur', '4.1.0', '5.0.0', '@x/lib'],
      ['zod', '3.22.0', '3.23.8', '@x/api'],
      ['hono', '4.2.3', '4.2.9', 'mono'],
    )
    const [entry] = await runWs(f, table, released(30))
    expect(entry).toMatchObject({ outcome: 'fixed', detail: expect.stringContaining('bumped 1 package (hono)') })
    expect(pushed(f.origin).dependencies?.hono).toBe('4.2.9')
    expect(pushed(f.origin, 'apps/api/').dependencies).toEqual({ elysia: '1.4.32', zod: '^3.22.0' })
    expect(pushed(f.origin, 'packages/lib/').dependencies?.kleur).toBe('4.1.0')
    expect(git(f.origin, ['log', '-1', '--format=%s', 'master']).trim()).toBe('chore(deps): bump 1 patch package')
  })

  test('a candidate bun lists no row for is no scripted bump either, at any age', async () => {
    const f = monorepo(holds({ elysia: '2.0.0-rc.3' }))
    const before = git(f.origin, ['rev-parse', 'master']).trim()
    expect(await runWs(f, recursiveTable(), released(6))).toEqual([])
    expect(await runWs(f, recursiveTable(), released(30))).toEqual([])
    expect(git(f.origin, ['rev-parse', 'master']).trim()).toBe(before)
  })

  test('a package past its held version is left alone, never moved to latest or back', async () => {
    const f = monorepo({
      ...holds({ elysia: '2.0.0-rc.3' }),
      'node_modules/elysia/package.json': '{"version":"2.0.0-rc.5"}',
    })
    expect(await runWs(f, recursiveTable(['elysia', '2.0.0-rc.5', '2.1.0', '@x/api']), released(30))).toEqual([])
  })

  test('without a usable versions.json the run is byte for byte the same', async () => {
    const table = recursiveTable(['elysia', '1.4.32', '1.4.40', '@x/api'], ['zod', '3.22.0', '3.23.8', '@x/api'])
    const run = async (installed: Record<string, string>) => {
      const f = monorepo(installed)
      const entries = await runWs(f, table, released(30))
      return JSON.stringify({
        entries: entries.map((e) => e.detail.replace(/in \d+s, pushed \w+/, '')),
        message: git(f.origin, ['log', '-1', '--format=%B', 'master']),
        diff: git(f.origin, ['diff', 'master~1', 'master']).replace(/^index .*$/gm, ''),
      })
    }
    const without = await run({})
    expect(without).toContain('bump 1 patch package')
    for (const versions of ['not json', '[]', '{}', { react: '19.0.0' }, { elysia: 'latest' }, { elysia: 2 }])
      expect(await run(holds(versions))).toBe(without)
  }, 60_000) // seven whole runs against real git
})

// ---- deps, by pull request -------------------------------------------------------------------------------------------------

const FAST: CiWait = { everyMs: 5, noChecksMs: 100, maxMs: 1500, queueMs: 60_000 }
const GREEN = '[{"name":"ci","bucket":"pass"},{"name":"lint","bucket":"skipping"}]'
const PASSTHROUGH = ['sh', '-c', 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"', 'sh']

/**
 * A gh that keeps its state in a directory: the repo allows squash, `pr create` answers a URL, `pr checks` prints `checks.json`
 * (and the first `pending` calls of it print a running check), `pr merge` lands the branch on origin's master, `pr close`
 * deletes the branch. Every call is a line of `calls.log`.
 */
function fakeGh(
  options: {
    checks?: string
    pending?: number
    queued?: boolean
    repoView?: string
    runs?: string
    merge?: string
    view?: string
  } = {},
): {
  gh: string
  dir: string
} {
  const dir = mkdtempSync(join(base, 'gh-'))
  writeFileSync(join(dir, 'checks.json'), options.checks ?? GREEN)
  writeFileSync(join(dir, 'pending'), String(options.pending ?? 0))
  const script = join(dir, 'gh')
  writeFileSync(
    script,
    `#!/bin/sh
d="${dir}"
echo "$*" >> "$d/calls.log"
case "$1 $2" in
  "repo view") ${options.repoView === undefined ? 'echo \'{"squashMergeAllowed":true,"rebaseMergeAllowed":true,"mergeCommitAllowed":false}\'' : options.repoView} ;;
  "pr list") echo '[]' ;;
  "pr create") echo "https://github.com/o/r/pull/7" ;;
  "pr checks")
    n=$(cat "$d/pending")
    if [ "$n" -gt 0 ]; then echo $((n - 1)) > "$d/pending"; echo '[{"name":"ci","bucket":"pending"${options.queued ? ',"state":"QUEUED"' : ''}}]'; exit 8; fi
    cat "$d/checks.json" ;;
  "run list") echo '${options.runs ?? '[{"status":"completed","conclusion":"success"}]'}' ;;
  "pr merge") ${options.merge ?? 'git push -q origin HEAD:refs/heads/master'} ;;
  "pr view") ${options.view ?? 'exit 1'} ;;
  "pr close") git push -q origin :refs/heads/factory/hygiene-deps ;;
esac
`,
  )
  chmodSync(script, 0o755)
  return { gh: script, dir }
}

const byPr = (gh: string, mergeLock = PASSTHROUGH): Tools => ({ ...withBun(), gh, mergeLock })
const prInput = {
  landing: 'pr' as const,
  project: 'demo',
  ciWorkflow: 'ci.yml',
  released: released(30),
  now: NOW,
  wait: FAST,
}
const callsOf = (dir: string): string => readFileSync(join(dir, 'calls.log'), 'utf8')

/** A gh that opens the pull request, reads its checks green and merges nothing, so the bump branch stays on origin to be read. */
function greenGh(): string {
  const script = join(base, `gh-${++counter}`)
  writeFileSync(
    script,
    `#!/bin/sh
case "$1 $2" in
  "repo view") echo '{"squashMergeAllowed":true,"rebaseMergeAllowed":true,"mergeCommitAllowed":false}' ;;
  "pr list") echo '[]' ;;
  "pr create") echo "https://github.com/o/r/pull/7" ;;
  "pr checks") echo '${GREEN}' ;;
  "run list") echo '[{"status":"completed","conclusion":"success"}]' ;;
esac
`,
  )
  chmodSync(script, 0o755)
  return script
}

describe('fixDeps for a repo that ships by pull request', () => {
  const files = { 'package.json': PKG, 'bun.lock': '{}\n', Makefile: MAKE_GREEN }

  test('a pre-push hook that commits: the bump branch takes the checked sha alone', async () => {
    const f = fixture(files)
    const marker = committingPrePush(f.work, f.n)
    const { git: logging, log } = loggingGit()
    await fixDeps({ ...byPr(greenGh()), git: logging }, f.checkout, prInput)
    const bump = git(f.throwaway, ['rev-parse', 'HEAD~1']).trim()
    expect(existsSync(marker)).toBe(true)
    expect(readFileSync(log, 'utf8')).toContain(`push -q --force origin ${bump}:refs/heads/factory/hygiene-deps`)
    expect(git(f.origin, ['log', '--format=%s', 'factory/hygiene-deps'])).not.toContain('notes')
  })

  test('opens the pull request on its branch, waits for green CI and merges it by the allowed method', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh({ pending: 2 })
    const entries = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      key: 'deps',
      outcome: 'fixed',
      detail: expect.stringContaining('pull request #7 (squash)'),
    })
    const calls = callsOf(dir)
    expect(calls).toContain(
      'pr create --base master --head factory/hygiene-deps --title chore(deps): bump 1 patch package',
    )
    expect(calls).toContain('pr merge 7 --squash --delete-branch')
    expect(calls.match(/pr checks/g)).toHaveLength(4)
    expect(JSON.parse(git(f.origin, ['show', 'master:package.json'])).dependencies.hono).toBe('4.2.9')
    expect(remoteBranches(f.origin)).toEqual(['factory/hygiene-deps', 'master'])
  })

  test('checks that only queue for a runner past the CI wait are not abandoned', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh({ pending: 10, queued: true })
    const queuedWait: CiWait = { everyMs: 50, noChecksMs: 1e9, maxMs: 300, queueMs: 60_000 }
    const [entry] = await fixDeps(byPr(gh), f.checkout, { ...prInput, wait: queuedWait })
    expect(entry).toMatchObject({ outcome: 'fixed' })
    expect(callsOf(dir)).toContain('pr merge 7 --squash --delete-branch')
    expect(callsOf(dir)).not.toContain('pr close')
  })

  test('checks queued for a runner past the queue cap are abandoned', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh({ pending: 1_000_000, queued: true })
    const capped: CiWait = { everyMs: 50, noChecksMs: 1e9, maxMs: 1e9, queueMs: 300 }
    const [entry] = await fixDeps(byPr(gh), f.checkout, { ...prInput, wait: capped })
    expect(entry).not.toMatchObject({ outcome: 'fixed' })
    expect(callsOf(dir)).not.toContain('pr merge')
    expect(callsOf(dir)).toContain('pr close')
  })

  const GATEWAY = 'echo "HTTP 504: 504 Gateway Timeout" >&2; exit 1'
  const viewAs = (state: string): string => `printf '{"state":"${state}","headRefOid":"%s"}' "$(git rev-parse HEAD)"`

  test('a merge that answers 504 with the pull request merged at its head counts as merged', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh({
      merge: `git push -q origin HEAD:refs/heads/master; ${GATEWAY}`,
      view: viewAs('MERGED'),
    })
    const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entry).toMatchObject({ outcome: 'fixed', detail: expect.stringContaining('pull request #7 (squash)') })
    expect(callsOf(dir)).not.toContain('pr close')
    expect(remoteBranches(f.origin)).toEqual(['master'])
  })

  test('a merge that answers 504 with the pull request still open is refused after its reads', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh({ merge: GATEWAY, view: viewAs('OPEN') })
    const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entry).toMatchObject({ outcome: 'failed', detail: expect.stringContaining('gh pr merge refused') })
    expect(callsOf(dir).match(/pr view/g)).toHaveLength(5)
    expect(callsOf(dir)).toContain('pr close 7')
  })

  test('master moved while the check ran: the bump is rebased onto it inside the window', async () => {
    const f = fixture(files)
    writeFileSync(join(f.work, 'other.txt'), 'later')
    git(f.work, ['add', '-A'])
    git(f.work, ['commit', '-q', '-m', 'later work'])
    git(f.work, ['push', '-q', 'origin', 'master'])
    const { gh } = fakeGh()
    const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entry).toMatchObject({ outcome: 'fixed' })
    expect(git(f.origin, ['show', 'master:other.txt'])).toBe('later')
    expect(JSON.parse(git(f.origin, ['show', 'master:package.json'])).dependencies.hono).toBe('4.2.9')
  })

  test('red CI closes the pull request and merges nothing; the failing check is on the failure', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh({ checks: '[{"name":"unit","bucket":"fail"},{"name":"lint","bucket":"pass"}]' })
    const before = git(f.origin, ['rev-parse', 'master']).trim()
    const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entry).toMatchObject({
      outcome: 'failed',
      detail: expect.stringContaining('#7 is red'),
      output: ['failed: unit'],
    })
    expect(callsOf(dir)).toContain('pr close 7 --delete-branch')
    expect(callsOf(dir)).not.toContain('pr merge')
    expect(git(f.origin, ['rev-parse', 'master']).trim()).toBe(before)
    expect(remoteBranches(f.origin)).toEqual(['master'])
  })

  test('a pull request that gets no CI check at all is closed, not merged', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh({ checks: '[]' })
    const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entry).toMatchObject({ outcome: 'failed', detail: expect.stringContaining('no CI check appeared') })
    expect(callsOf(dir)).not.toContain('pr merge')
  })

  test('checks that were all skipped are no CI: the pull request is closed, not merged', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh({ checks: '[{"name":"ci","bucket":"skipping"}]' })
    const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entry).toMatchObject({ outcome: 'failed', detail: expect.stringContaining('no CI check appeared') })
    expect(callsOf(dir)).not.toContain('pr merge')
  })

  test('a merge window that is not free in time is deferred before anything is pushed', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh()
    const [entry] = await fixDeps(byPr(gh, ['sh', '-c', 'exit 75', 'sh']), f.checkout, prInput)
    expect(entry).toMatchObject({ outcome: 'deferred', detail: expect.stringContaining('merge window') })
    expect(callsOf(dir)).not.toContain('pr create')
    expect(remoteBranches(f.origin)).toEqual(['master'])
  })

  test('the guard counts a red run only of a workflow on the default branch: a deleted workflow judges nothing', async () => {
    const f = fixture({ ...files, '.github/workflows/ci.yml': 'name: build\non: push\n' })
    const { gh, dir } = fakeGh({
      runs: '[{"status":"completed","conclusion":"failure","workflowName":"retired"},{"status":"completed","conclusion":"success","workflowName":"build"}]',
    })
    const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entry).toMatchObject({ outcome: 'fixed' })
    expect(callsOf(dir)).toContain('pr merge 7 --squash --delete-branch')
  })

  test('a red run of a workflow on the default branch, or one with no workflow name, still defers the merge', async () => {
    for (const runs of [
      '[{"status":"completed","conclusion":"failure","workflowName":"build"}]',
      '[{"status":"completed","conclusion":"failure"}]',
    ]) {
      const f = fixture({ ...files, '.github/workflows/ci.yml': 'name: build\non: push\n' })
      const { gh, dir } = fakeGh({ runs })
      const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
      expect(entry).toMatchObject({ outcome: 'deferred', detail: expect.stringContaining('merge guard refused') })
      expect(callsOf(dir)).not.toContain('pr merge')
    }
  })

  test('with a batch a red full run defers the merge only once it is 2 hours old', async () => {
    const batch = {
      ...files,
      'project.yaml': 'batch: { changes: 10 }\n',
      '.github/workflows/full.yml': 'on: workflow_dispatch\n',
    }
    for (const [minutes, outcome] of [
      [119, 'fixed'],
      [121, 'deferred'],
    ] as const) {
      const updatedAt = new Date(Date.now() - minutes * 60_000).toISOString()
      const { gh } = fakeGh({ runs: JSON.stringify([{ status: 'completed', conclusion: 'failure', updatedAt }]) })
      const [entry] = await fixDeps(byPr(gh), fixture(batch).checkout, prInput)
      expect(entry).toMatchObject({ outcome })
    }
  })

  test("the repo's own merge guard is run when the Makefile has one, and its refusal defers the merge", async () => {
    const f = fixture({ ...files, Makefile: `${MAKE_GREEN}merge-guard:\n\t@echo master-is-red >&2\n\t@exit 1\n` })
    const { gh, dir } = fakeGh()
    const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entry).toMatchObject({ outcome: 'deferred', detail: expect.stringContaining('merge guard refused') })
    expect(callsOf(dir)).toContain('pr close 7')
    expect(callsOf(dir)).not.toContain('pr merge')
  })

  test('a merge guard declared in a GNUmakefile is run too, and a broken include defers instead of reading as no guard', async () => {
    const guarded = fixture({ ...files, GNUmakefile: 'include Makefile\nmerge-guard:\n\t@echo red >&2\n\t@exit 1\n' })
    const first = fakeGh()
    const [refused] = await fixDeps(byPr(first.gh), guarded.checkout, prInput)
    expect(refused).toMatchObject({ outcome: 'deferred', detail: expect.stringContaining('merge guard refused') })
    expect(callsOf(first.dir)).not.toContain('pr merge')

    const broken = fixture({ ...files, GNUmakefile: 'include Makefile\nmerge-guard: missing.stamp\n\t@true\n' })
    const second = fakeGh()
    const [deferred] = await fixDeps(byPr(second.gh), broken.checkout, prInput)
    expect(deferred).toMatchObject({ outcome: 'deferred', detail: expect.stringContaining('merge guard refused') })
    expect(callsOf(second.dir)).not.toContain('pr merge')
  })

  test("the merge guard is told the branch it lands on and the project's CI workflow", async () => {
    const guard =
      'merge-guard:\n\t@test "$$MERGE_GUARD_WORKFLOW" = build.yml || { echo "guard saw $$MERGE_GUARD_WORKFLOW" >&2; exit 1; }\n\t@test "$$MERGE_GUARD_BASE" = master || { echo "guard base $$MERGE_GUARD_BASE" >&2; exit 1; }\n'
    const judgedAsCi = fixture({ ...files, Makefile: `${MAKE_GREEN}${guard}` })
    const first = fakeGh()
    const [refused] = await fixDeps(byPr(first.gh), judgedAsCi.checkout, prInput)
    expect(refused).toMatchObject({ outcome: 'deferred', detail: expect.stringContaining('merge guard refused') })
    expect(callsOf(first.dir)).not.toContain('pr merge')

    const right = fixture({ ...files, Makefile: `${MAKE_GREEN}${guard}` })
    const second = fakeGh()
    const [landed] = await fixDeps(byPr(second.gh), right.checkout, { ...prInput, ciWorkflow: 'build.yml' })
    expect(landed).toMatchObject({ outcome: 'fixed' })
  })

  /** Starts the landing as a loop pass does and stops it once `ready` holds; resolves how long the pass took to end. */
  async function stopped(run: () => Promise<unknown>, ready: () => boolean): Promise<number> {
    const draining = new AbortController()
    const pass = withPassStop(draining.signal, run)
    pass.catch(() => {})
    const deadline = Date.now() + 30_000
    while (!ready() && Date.now() < deadline) await Bun.sleep(10)
    expect(ready()).toBe(true)
    const started = Date.now()
    draining.abort()
    expect(await pass.catch((error: unknown) => error)).toBeInstanceOf(PassStopped)
    return Date.now() - started
  }

  test('a stop during the CI wait lets the merge window go and leaves the pull request to the next pass', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh({ pending: 100_000 })
    const released = join(dir, 'released')
    const lock = ['sh', '-c', `while [ "$1" != -- ]; do shift; done; shift; "$@"; echo yes > ${released}`, 'sh']
    const took = await stopped(
      () =>
        fixDeps(byPr(gh, lock), f.checkout, {
          ...prInput,
          wait: { everyMs: 60_000, noChecksMs: 1, maxMs: 1e9, queueMs: 1e9 },
        }),
      () => existsSync(join(dir, 'calls.log')) && callsOf(dir).includes('pr checks'),
    )
    expect(took).toBeLessThan(5_000)
    expect(readFileSync(released, 'utf8').trim()).toBe('yes')
    expect(callsOf(dir)).not.toContain('pr merge')
    expect(callsOf(dir)).not.toContain('pr close')
    expect(remoteBranches(f.origin)).toEqual(['factory/hygiene-deps', 'master'])
  })

  test('a stop while the pass waits in line for the merge window ends the wait and its child', async () => {
    const f = fixture(files)
    const { gh, dir } = fakeGh()
    const waiting = join(dir, 'waiting')
    const lock = ['sh', '-c', `echo $$ > ${waiting}; exec sleep 300`, 'sh']
    const took = await stopped(
      () => fixDeps(byPr(gh, lock), f.checkout, prInput),
      () => existsSync(waiting) && readFileSync(waiting, 'utf8').trim() !== '',
    )
    expect(took).toBeLessThan(5_000)
    expect(() => process.kill(Number(readFileSync(waiting, 'utf8')), 0)).toThrow()
    expect(callsOf(dir)).not.toContain('pr create')
  })

  test('a gh that cannot read the repo skips the fix before any work', async () => {
    const f = fixture(files)
    const { gh } = fakeGh({ repoView: 'exit 1' })
    const before = git(f.origin, ['rev-parse', 'master']).trim()
    const [entry] = await fixDeps(byPr(gh), f.checkout, prInput)
    expect(entry).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('gh cannot read') })
    expect(git(f.origin, ['rev-parse', 'master']).trim()).toBe(before)
  })
})

// ---- deps, exact peer pins and recorded holds -------------------------------------------------------------------------------

const peers = (by: string, version: string, peerDependencies: Record<string, string>): Record<string, string> => ({
  [`node_modules/${by}/package.json`]: JSON.stringify({ name: by, version, peerDependencies }),
})
/** `zod` (a workspace's dependency) pins `kleur` exactly where it is installed, and a range pins nothing. */
const PINNING = peers('zod', '3.22.0', { kleur: '4.1.0', hono: '^4.0.0' })

describe('exact peer pins and recorded holds', () => {
  test('a stale minor past an exact peer pin files nothing', async () => {
    const f = monorepo(peers('zod', '3.22.0', { kleur: '4.1.0' }))
    const outcome = await depsProbe(
      withBun(recursiveTable(['kleur', '4.1.0', '4.2.0', '@x/lib'])),
      f.throwaway,
      async () => undefined,
      released(45),
    )
    const folded = foldDependencies({
      findings: outcome.findings,
      runs: [{ probe: 'deps', outcome: outcome.outcome, detail: outcome.detail, covers: 'deps' }],
      thresholds: HYGIENE_DEFAULTS.deps,
      now: NOW,
    })
    expect(folded.findings).toEqual([])
    expect(folded.runs[0]?.detail).toContain('1 held by a pin or a recorded hold (kleur)')
  })

  test('the script leaves a pinned package and takes the rest', async () => {
    const f = monorepo(PINNING)
    const table = recursiveTable(['kleur', '4.1.0', '4.1.5', '@x/lib'], ['hono', '4.2.3', '4.2.9', 'mono'])
    const [entry] = await runWs(f, table, released(30))
    expect(entry).toMatchObject({ outcome: 'fixed', detail: expect.stringContaining('bumped 1 package (hono)') })
    expect(pushed(f.origin, 'packages/lib/').dependencies?.kleur).toBe('4.1.0')
  })

  test('with a newer pinner ready both move, and never the pinned one without it', async () => {
    const table = (zod: string) =>
      recursiveTable(['kleur', '4.1.0', '4.1.5', '@x/lib'], ['zod', '3.22.0', zod, '@x/api'])
    const both = monorepo(PINNING)
    const [entry] = await runWs(both, table('3.22.4'), released(30))
    expect(entry).toMatchObject({ outcome: 'fixed', detail: expect.stringContaining('bumped 2 packages') })
    // a major or a minor of the pinner is a lead's, so what it pins is too
    const minor = monorepo(PINNING)
    expect(await runWs(minor, table('3.23.8'), released(30))).toEqual([])
    const alone = monorepo(PINNING)
    expect(await runWs(alone, table('4.0.0'), released(30))).toEqual([])
  })

  test("a row bun marks optional is matched by its package's name: bumped, and a hold keeps it", async () => {
    const table = recursiveTable(['hono (optional)', '4.2.3', '4.2.9', 'mono'])
    const bumped = monorepo()
    const [entry] = await runWs(bumped, table, released(30))
    expect(entry).toMatchObject({ outcome: 'fixed' })
    expect(pushed(bumped.origin).dependencies?.hono).toBe('4.2.9')
    const held = await fixDeps(withBun(table), monorepo().checkout, {
      landing: 'push',
      ciWorkflow: 'ci.yml',
      released: released(30),
      now: NOW,
      holds: [{ name: 'hono', version: '4', reason: 'r', ecosystem: 'npm' }],
    })
    expect(held).toEqual([])
  })

  test('a package installed below its pin is offered exactly the pinned version', async () => {
    const f = monorepo(peers('zod', '3.22.0', { kleur: '4.1.5' }))
    const [entry] = await runWs(f, recursiveTable(['kleur', '4.1.0', '4.3.0', '@x/lib']), released(30))
    expect(entry).toMatchObject({ outcome: 'fixed' })
    expect(pushed(f.origin, 'packages/lib/').dependencies?.kleur).toBe('4.1.5')
  })

  test('the script leaves a version the project holds, handed in with the sweep it fixes', async () => {
    const f = monorepo()
    const report = {
      ref: f.checkout.ref,
      scope: 'full' as const,
      runs: [],
      findings: [{ probe: 'deps' as const, key: 'deps', title: 't', lines: [], count: 1 }],
      stale: [],
      slop: [],
    }
    const { fixes } = await runFixes({
      tools: withBun(recursiveTable(['hono', '4.2.3', '4.2.9', 'mono'])),
      checkout: f.checkout,
      report,
      options: {
        sweep: { holds: [{ name: 'hono', version: '4.2', reason: 'a regression', ecosystem: 'npm' }] },
        landing: 'push',
        project: 'mono',
        ciWorkflow: 'ci.yml',
      },
      released: released(30),
      now: NOW,
      sweepAgain: async () => report,
    })
    expect(fixes).toEqual([])
  })
})

describe('fixPlan', () => {
  const ROW = 'docs/plan/demo/shut.yaml'
  const DONE = 'docs/plan/demo/done/shut.yaml'
  const key = 'project:docs/plan'
  const report = (
    f: ReturnType<typeof fixture>,
    findings = [{ probe: 'project' as const, key, title: 't', lines: [], count: 1 }],
  ) => ({
    ref: f.checkout.ref,
    scope: 'full' as const,
    runs: findings.length
      ? []
      : [{ probe: 'project' as const, outcome: 'clean' as const, detail: 'ok', covers: 'project' }],
    findings,
    stale: [],
    slop: [],
  })

  function script(body: string): string {
    const path = join(base, `plan-tool-${++counter}`)
    writeFileSync(path, `#!/bin/sh\n${body}\n`)
    chmodSync(path, 0o755)
    return path
  }

  const tidy = () => [script(`mkdir -p ${dirname(DONE)} && git mv ${ROW} ${DONE}`)]
  const green = () => [script('exit 0')]

  async function run(f: ReturnType<typeof fixture>, extra: Partial<Tools>) {
    return runFixes({
      tools: { ...tools, tidy: tidy(), planCheck: green(), ...extra },
      checkout: f.checkout,
      report: report(f),
      options: { sweep: { holds: [] }, landing: 'pr', project: 'demo', ciWorkflow: 'ci.yml' },
      released: released(30),
      now: NOW,
      sweepAgain: async () => ({ ...report(f, []), runs: report(f, []).runs }),
    })
  }

  const head = (origin: string): string => git(origin, ['rev-parse', 'master']).trim()

  test('moves the closed rows, commits, pushes to the default branch and the rerun finding is gone', async () => {
    const f = fixture({ [ROW]: 'title: shut\n' })
    const result = await run(f, {})
    expect(result.fixes).toEqual([
      { key, outcome: 'fixed', detail: expect.stringContaining('moved 1 closed row to done/') },
    ])
    expect(result.report.findings).toEqual([])
    expect(git(f.origin, ['log', '-1', '--format=%s', 'master']).trim()).toBe('chore(plan): move closed rows to done/')
    expect(git(f.origin, ['ls-tree', '-r', '--name-only', 'master']).trim()).toBe(DONE)
  })

  test('a red plan check pushes nothing, keeps the finding with the output and takes the move back', async () => {
    const f = fixture({ [ROW]: 'title: shut\n' })
    const before = head(f.origin)
    const result = await run(f, { planCheck: [script('echo boom-in-plan >&2; exit 1')] })
    expect(result.fixes).toMatchObject([{ key, outcome: 'failed' }])
    expect(result.report.findings[0]?.plan?.join('\n')).toContain('boom-in-plan')
    expect(head(f.origin)).toBe(before)
    expect(git(f.throwaway, ['status', '--porcelain'])).toBe('')
    expect(existsSync(join(f.throwaway, ROW))).toBe(true)
  })

  test('a push the branch moved under is deferred, and the commit leaves the checkout', async () => {
    const f = fixture({ [ROW]: 'title: shut\n' })
    git(f.work, ['commit', '-q', '--allow-empty', '-m', 'newer'])
    git(f.work, ['push', '-q', 'origin', 'master'])
    const before = head(f.origin)
    const result = await run(f, {})
    expect(result.fixes).toMatchObject([{ key, outcome: 'deferred' }])
    expect(head(f.origin)).toBe(before)
    expect(git(f.throwaway, ['rev-parse', 'HEAD']).trim()).toBe(f.checkout.ref)
  })

  test('nothing to move makes no commit and no entry', async () => {
    const f = fixture({ [ROW]: 'title: shut\n' })
    const before = head(f.origin)
    const result = await run(f, { tidy: green() })
    expect(result.fixes).toEqual([])
    expect(head(f.origin)).toBe(before)
  })
})
