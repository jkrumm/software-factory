import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { rootedRepos } from '../../src/adapters/git/repos.ts'
import { HYGIENE_CATALOGUE } from '@software-factory/contract'
import type { HygienePage } from '@software-factory/contract/project'
import { createHygieneChecker } from '../../src/adapters/hygiene/index.ts'
import { brokenLinks } from '../../src/adapters/hygiene/probes/links.ts'
import { sections } from '../../src/adapters/hygiene/probes/context.ts'
import { type Released, parseOutdated, severity } from '../../src/adapters/hygiene/probes/deps.ts'
import { MAX_SIGNAL_TEXT_CHARS, signalLines } from '../../src/domains/leads/brief.ts'
import { FINDING_PREFIX } from '../../src/domains/hygiene/finding-lines.ts'
import {
  batchSignalText,
  judgmentSection,
  probeSection,
  requestOf,
  withClaims,
} from '../../src/domains/hygiene/hygiene.ts'
import { retiredScope } from '../../src/adapters/hygiene/probes/retired.ts'
import { publishedHost } from '../../src/adapters/hygiene/probes/runrules.ts'
import { staleProbe } from '../../src/adapters/hygiene/probes/stale.ts'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'
import { lentTrees } from '../../src/kernel/lent-trees.ts'
import {
  type DeclaredProbe,
  PROBES,
  type SkippedProbe,
  type SweepReport,
} from '../../src/domains/hygiene/hygiene-model.ts'

const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..')
const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
}

let base: string
let fake: string
let counter = 0

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  const result = Bun.spawnSync(['git', ...args], { cwd, env: { ...process.env, ...ID, ...env } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

/** Writes files, commits them, and pushes to origin. */
function commit(work: string, files: Record<string, string>, message = 'c', date?: string): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, file)), { recursive: true })
    writeFileSync(join(work, file), text)
  }
  git(work, ['add', '-A'])
  const env: Record<string, string> = date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}
  git(work, ['commit', '-q', '-m', message], env)
}

/** A repo named `repoN` under the allowed root whose origin is a bare repo next to it. */
function makeRepo(files: Record<string, string>, date?: string): { name: string; work: string } {
  const name = `repo${++counter}`
  const origin = join(base, 'origins', `${name}.git`)
  const work = join(base, 'repos', name)
  mkdirSync(origin, { recursive: true })
  mkdirSync(work, { recursive: true })
  git(origin, ['init', '-q', '--bare', '-b', 'master'])
  git(work, ['init', '-q', '-b', 'master'])
  // a fixture adds a worktree: git's auto maintenance would prune its record mid-add (see stale.test.ts)
  git(work, ['config', 'maintenance.auto', 'false'])
  git(work, ['remote', 'add', 'origin', origin])
  commit(work, files, 'init', date)
  git(work, ['push', '-q', 'origin', 'master'])
  git(work, ['remote', 'set-head', 'origin', 'master'])
  return { name, work }
}

function push(work: string): void {
  git(work, ['push', '-q', '-f', 'origin', 'master'])
}

/** A `bun` that answers `install`, `outdated` and `audit` from files in `fake` and runs everything else on the real bun. */
function fakeBun(table: string, installExit = 0, audit = '{}'): string {
  const dir = mkdtempSync(join(fake, 'bun-'))
  writeFileSync(join(dir, 'outdated.txt'), table)
  writeFileSync(join(dir, 'audit.txt'), audit)
  const script = join(dir, 'bun')
  writeFileSync(
    script,
    `#!/bin/sh\ncase "$1" in\n  outdated) cat "${dir}/outdated.txt" ;;\n  audit) cat "${dir}/audit.txt" ;;\n  install) exit ${installExit} ;;\n  pm) echo '["4.0.6","4.0.7"]' ;;\n  *) exec "${process.execPath}" "$@" ;;\nesac\n`,
  )
  chmodSync(script, 0o755)
  return script
}

const checker = (
  options: {
    make?: string
    bun?: string
    released?: Released
    slot?: string[]
    gh?: string
    hostServices?: string
  } = {},
) =>
  createHygieneChecker({
    // the probe runs the gate in a test slot: `env` stands for the host's `factory slot run` and runs what follows
    slot: ['env'],
    repos: rootedRepos([join(base, 'repos')]),
    workDir: join(base, 'data'),
    bun: fakeBun(''),
    released: async () => undefined,
    ...options,
  })

async function sweep(
  name: string,
  options: {
    make?: string
    bun?: string
    slot?: string[]
    trees?: ReturnType<typeof lentTrees>
    released?: Released
    skipCheck?: string
    probes?: DeclaredProbe[]
    skip?: SkippedProbe[]
    scope?: 'full' | 'steady' | 'daily'
    deps?: { runtimeStaleDays: number; behindRows: number }
    idleAfterDays?: number
    pages?: HygienePage[]
    hostServices?: string
  } = {},
): Promise<SweepReport> {
  const { skipCheck, probes, skip, scope, deps, idleAfterDays, pages, hostServices, ...tools } = options
  const c = checker({ ...tools, hostServices })
  const result = await c.withCheckout(name, null, (checkout) =>
    c.sweep(checkout, { skipCheck, probes, skip, scope, deps, idleAfterDays, pages }),
  )
  if (!result.ok) throw new Error(result.error.detail)
  return result.value
}

const run = (report: SweepReport, probe: string) => report.runs.find((r) => r.probe === probe)
const findings = (report: SweepReport, probe: string) => report.findings.filter((f) => f.probe === probe)

const RETIRED_SCRIPT = {
  'scripts/retired-words.ts': readFileSync(join(REPO_ROOT, 'scripts/retired-words.ts'), 'utf8'),
  'scripts/retired-words.allow': '',
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'factory-hygiene-test-'))
  fake = mkdtempSync(join(tmpdir(), 'factory-hygiene-fake-'))
})
afterAll(() => {
  rmSync(base, { recursive: true, force: true })
  rmSync(fake, { recursive: true, force: true })
})

describe('withCheckout', () => {
  test('worktrees abandoned for over 6 hours are removed, fresh ones stay', async () => {
    const { name } = makeRepo({ 'a.txt': 'one\n' })
    const hygiene = join(base, 'data', 'hygiene')
    mkdirSync(join(hygiene, 'stale-x'), { recursive: true })
    mkdirSync(join(hygiene, 'fresh-x'), { recursive: true })
    const old = new Date(Date.now() - 7 * 3_600_000)
    utimesSync(join(hygiene, 'stale-x'), old, old)
    expect((await checker().withCheckout(name, null, async () => 'x')).ok).toBe(true)
    expect(existsSync(join(hygiene, 'stale-x'))).toBe(false)
    expect(existsSync(join(hygiene, 'fresh-x'))).toBe(true)
  })

  test('a detached worktree of origin default at a full sha, removed afterwards', async () => {
    const { name, work } = makeRepo({ 'a.txt': 'one\n' })
    const c = checker()
    let seen = ''
    const result = await c.withCheckout(name, null, async (checkout) => {
      seen = checkout.path
      expect(checkout.ref).toBe(git(work, ['rev-parse', 'HEAD']).trim())
      expect(git(checkout.path, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe('HEAD')
      expect(readFileSync(join(checkout.path, 'a.txt'), 'utf8')).toBe('one\n')
      // the canonical name: agw allows reads below a directory by it, and the temp directory is a link on macOS
      expect(checkout.path).toBe(realpathSync(checkout.path))
      expect(checkout.path.startsWith(`${join(realpathSync(join(base, 'data')), 'hygiene')}/`)).toBe(true)
      expect(checkout.path.startsWith(`${join(realpathSync(tmpdir()), 'factory-hygiene')}/`)).toBe(false)
      expect(realpathSync(checkout.source)).toBe(realpathSync(work))
      return 'used'
    })
    expect(result).toEqual({ ok: true, value: 'used' })
    expect(existsSync(seen)).toBe(false)
    expect(git(work, ['worktree', 'list', '--porcelain'])).not.toContain('/factory-hygiene/')
  })

  test('removed when use throws, which is a gone', async () => {
    const { name, work } = makeRepo({ 'a.txt': 'one\n' })
    let seen = ''
    const result = await checker().withCheckout(name, null, async (checkout) => {
      seen = checkout.path
      throw new Error('boom')
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('gone')
    expect(existsSync(seen)).toBe(false)
    expect(git(work, ['worktree', 'list', '--porcelain'])).not.toContain('/factory-hygiene/')
  })

  test('fetches first: a commit pushed from elsewhere is what gets checked out; a stored sha is used as given', async () => {
    const { name, work } = makeRepo({ 'a.txt': 'one\n' })
    const first = git(work, ['rev-parse', 'HEAD']).trim()
    const other = join(base, 'other-clone')
    git(base, ['clone', '-q', join(base, 'origins', `${name}.git`), other])
    commit(other, { 'b.txt': 'two\n' })
    git(other, ['push', '-q', 'origin', 'master'])
    const c = checker()
    const latest = await c.withCheckout(name, null, async (checkout) => existsSync(join(checkout.path, 'b.txt')))
    expect(latest).toEqual({ ok: true, value: true })
    const pinned = await c.withCheckout(name, first, async (checkout) => existsSync(join(checkout.path, 'b.txt')))
    expect(pinned).toEqual({ ok: true, value: false })
  })

  test('prunes: a branch deleted on origin but still tracked here yields no stale:branches finding', async () => {
    const { name, work } = makeRepo({ 'a.txt': 'one\n' })
    git(work, ['checkout', '-q', '-b', 'feat/gone'])
    commit(work, { 'b.txt': 'two\n' }, 'feat', new Date(Date.now() - 90 * 86_400_000).toISOString())
    git(work, ['push', '-q', 'origin', 'feat/gone'])
    git(work, ['checkout', '-q', 'master'])
    git(work, ['fetch', '-q', 'origin'])
    // deleted on the remote only, as GitHub does at merge: the local tracking ref stays until a fetch prunes it
    git(join(base, 'origins', `${name}.git`), ['update-ref', '-d', 'refs/heads/feat/gone'])
    expect(git(work, ['branch', '-r'])).toContain('origin/feat/gone')
    const seen = await checker().withCheckout(name, null, async (checkout) =>
      staleProbe({ ...defaultTools(), gh: 'false' }, checkout.path),
    )
    expect(seen.ok).toBe(true)
    if (!seen.ok) return
    expect(seen.value.findings.find((f) => f.key === 'stale:branches')).toBeUndefined()
    expect(git(work, ['branch', '-r'])).not.toContain('origin/feat/gone')
  })

  test('a ref that no longer resolves, and a repo outside the roots, are port errors', async () => {
    const { name } = makeRepo({ 'a.txt': 'one\n' })
    const c = checker()
    const missing = await c.withCheckout(name, 'f'.repeat(40), async () => 'x')
    expect(missing.ok).toBe(false)
    const outside = await c.withCheckout('/etc', null, async () => 'x')
    expect(outside.ok).toBe(false)
  })
})

/**
 * A probe here runs make in a throwaway repo: a parent make's flags (`MAKEFLAGS` without --no-print-directory, `MAKELEVEL`)
 * would add "Entering/Leaving directory" lines to its output, so a tail or a line number depends on which job runs the test.
 */
function withoutParentMake(): void {
  const MAKE_ENV = ['MAKEFLAGS', 'MFLAGS', 'MAKELEVEL', 'MAKEOVERRIDES']
  const saved: Record<string, string | undefined> = {}
  beforeAll(() => {
    for (const name of MAKE_ENV) {
      saved[name] = process.env[name]
      delete process.env[name]
    }
  })
  afterAll(() => {
    for (const name of MAKE_ENV) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  })
}

describe('check probe', () => {
  withoutParentMake()

  test('a project that says its check needs a lab gets no check run and no finding, and the sweep names why', async () => {
    const marker = join(base, `ran-${++counter}`)
    const makefile = `check:\n\t@touch ${marker}; exit 1\n`
    const skipped = await sweep(makeRepo({ Makefile: makefile }).name, { skipCheck: 'needs the owner photo library' })
    expect(run(skipped, 'check')?.outcome).toBe('skipped')
    expect(run(skipped, 'check')?.detail).toContain('needs the owner photo library')
    expect(findings(skipped, 'check')).toEqual([])
    expect(existsSync(marker)).toBe(false)
    // the default stays on: the same red Makefile is a finding without the setting
    const on = await sweep(makeRepo({ Makefile: makefile }).name)
    expect(run(on, 'check')?.outcome).toBe('found')
    expect(findings(on, 'check')).toHaveLength(1)
  })

  test('the gate runs inside a test slot: the slot command wraps make, and no slot or no slot in time is failed, never a finding', async () => {
    const marker = join(base, `slot-ran-${++counter}`)
    const slot = join(fake, `slot-ok-${counter}`)
    writeFileSync(slot, `#!/bin/sh\necho "$@" >> "${marker}"\nexec "$@"\n`)
    chmodSync(slot, 0o755)
    const red = await sweep(makeRepo({ Makefile: 'check:\n\t@exit 1\n' }).name, { slot: [slot] })
    expect(run(red, 'check')?.outcome).toBe('found')
    // the throwaway checkout and the confirmation in the project's own checkout both ran in a slot
    expect(readFileSync(marker, 'utf8').trim().split('\n')).toEqual(['make check', 'make check'])

    const none = await sweep(makeRepo({ Makefile: 'check:\n\t@exit 1\n' }).name, { slot: ['/nonexistent/slot'] })
    expect(run(none, 'check')?.outcome).toBe('failed')
    expect(run(none, 'check')?.detail).toContain('needs a test slot')
    expect(findings(none, 'check')).toEqual([])

    const full = join(fake, `slot-full-${counter}`)
    writeFileSync(full, '#!/bin/sh\nexit 75\n')
    chmodSync(full, 0o755)
    const late = await sweep(makeRepo({ Makefile: 'check:\n\t@exit 1\n' }).name, { slot: [full] })
    expect(run(late, 'check')?.outcome).toBe('failed')
    expect(run(late, 'check')?.detail).toContain('no test slot came in time')
    expect(findings(late, 'check')).toEqual([])
  })

  test("the checkout is lent to its repo while its check runs, as the repo's `make check` step", async () => {
    const marker = join(base, `slot-named-${++counter}`)
    const named = join(fake, `slot-named-${counter}`)
    writeFileSync(named, `#!/bin/sh\necho "run $2 $(pwd -P)" >> "${marker}"\nshift 3\nexec "$@"\n`)
    chmodSync(named, 0o755)
    const trees = {
      lend: (tree: string, repo: string) => {
        appendFileSync(marker, `lent ${tree} ${repo}\n`)
        return () => appendFileSync(marker, `back ${tree}\n`)
      },
    }
    const repo = makeRepo({ Makefile: 'check:\n\t@exit 1\n' })
    await sweep(repo.name, { slot: [named, '--name', 'hygiene-fix', '--'], trees: { ...lentTrees(), ...trees } })

    const lines = readFileSync(marker, 'utf8').trim().split('\n')
    const tree = lines[0]?.split(' ')[1] ?? ''
    expect(tree).toContain('/hygiene/')
    // the first run is lent and handed back; the confirmation in the project's own checkout stays the mini's
    expect(lines.slice(0, 3)).toEqual([
      expect.stringMatching(`^lent ${tree} `),
      `run make check ${tree}`,
      `back ${tree}`,
    ])
    expect(lines[3]).toStartWith('run hygiene-fix ')
  })

  test('clean, found with the tail of the output, skipped, failed', async () => {
    const green = await sweep(makeRepo({ Makefile: 'check:\n\t@exit 0\n' }).name)
    expect(run(green, 'check')?.outcome).toBe('clean')
    expect(run(green, 'check')?.detail).toMatch(/^make check, \d+s, exit 0$/)

    const noisy = Array.from({ length: 12 }, (_, i) => `\t@echo line${i + 1}`).join('\n')
    const red = await sweep(makeRepo({ Makefile: `check:\n${noisy}\n\t@echo oops >&2; exit 1\n` }).name)
    expect(run(red, 'check')?.outcome).toBe('found')
    const [item] = findings(red, 'check')
    expect(item?.key).toBe('check')
    expect(item?.title).toBe('Hygiene: make check is red on the default branch')
    expect(item?.count).toBe(1)
    expect(item?.lines.at(-2)).toBe('oops')
    expect(item?.lines).toHaveLength(8)
    expect(item?.lines[0]).toBe('line7')

    expect(run(await sweep(makeRepo({ 'a.txt': 'x' }).name), 'check')?.outcome).toBe('skipped')
    const broken = await sweep(makeRepo({ Makefile: 'check:\n\t@exit 0\n' }).name, { make: '/nonexistent/make' })
    expect(run(broken, 'check')?.outcome).toBe('failed')
  })

  // red only where the path contains /hygiene/, as a gate that cannot run under the throwaway location
  const PATH_BOUND = `check:\n\t@case "$$(pwd)" in */hygiene/*) exit 1 ;; esac\n`

  test('red only in the throwaway checkout, green in the project own checkout: failed, no finding', async () => {
    const report = await sweep(makeRepo({ Makefile: PATH_BOUND }).name)
    expect(run(report, 'check')?.outcome).toBe('failed')
    expect(run(report, 'check')?.detail).toContain("green in the project's own checkout")
    expect(findings(report, 'check')).toEqual([])
  })

  test('red everywhere is a finding confirmed in the own checkout', async () => {
    const report = await sweep(makeRepo({ Makefile: 'check:\n\t@exit 1\n' }).name)
    expect(run(report, 'check')?.outcome).toBe('found')
    expect(run(report, 'check')?.detail).toContain("confirmed in the project's own checkout")
    expect(findings(report, 'check')).toHaveLength(1)
  })

  test('a dirty own checkout never hides a red: the finding is filed, not confirmed', async () => {
    const { name, work } = makeRepo({ Makefile: PATH_BOUND })
    writeFileSync(join(work, 'untracked.txt'), 'x')
    const report = await sweep(name)
    expect(run(report, 'check')?.outcome).toBe('found')
    expect(run(report, 'check')?.detail).toContain('not confirmed')
    expect(findings(report, 'check')).toHaveLength(1)
  })

  test('a make that cannot run in the own checkout is failed, never a finding', async () => {
    const make = join(fake, 'make-own-127')
    writeFileSync(make, '#!/bin/sh\ncase "$(pwd)" in */hygiene/*) exit 1 ;; esac\nexit 127\n')
    chmodSync(make, 0o755)
    const report = await sweep(makeRepo({ Makefile: 'check:\n\t@exit 1\n' }).name, { make })
    expect(run(report, 'check')?.outcome).toBe('failed')
    expect(run(report, 'check')?.detail).toContain('cannot run')
    expect(findings(report, 'check')).toEqual([])
  })

  test('the throwaway checkout installs its packages when the deps probe does not run: a gate that needs them is green', async () => {
    const installing = join(fake, `bun-install-${++counter}`)
    writeFileSync(
      installing,
      `#!/bin/sh\ncase "$1" in\n  install) mkdir -p node_modules ;;\n  *) exec "${process.execPath}" "$@" ;;\nesac\n`,
    )
    chmodSync(installing, 0o755)
    const { name } = makeRepo({ 'package.json': '{}', Makefile: 'check:\n\t@test -d node_modules\n' })
    const report = await sweep(name, { bun: installing, skip: [{ probe: 'deps', reason: 'opted out for this test' }] })
    expect(run(report, 'check')?.outcome).toBe('clean')
  })

  test('a daily sweep runs only the probes the catalogue marks daily, no check, no declared probe, no documents to judge', async () => {
    const repo = makeRepo({ 'a.txt': 'x', 'docs/guide.md': '[x](missing.md)\n' })
    const report = await sweep(repo.name, { scope: 'daily', probes: [{ name: 'first', target: 'one' }] })
    const daily: readonly string[] = HYGIENE_CATALOGUE.filter((entry) => entry.cadence === 'daily').map(
      (entry) => entry.name,
    )
    expect(report.scope).toBe('daily')
    expect(report.runs.map((r) => r.probe)).toEqual(
      PROBES.filter((probe) => daily.includes(probe) && probe !== 'dependabot'),
    )
    expect(report.runs.some((r) => r.probe === 'check' || r.probe === 'probe')).toBe(false)
    expect(report.stale).toEqual([])
    expect(report.slop).toEqual([])
    expect(findings(report, 'links').map((f) => f.key)).toEqual(['links:docs/guide.md'])
  })

  test('commitsSince counts the commits after a ref, and is null for a ref the history lacks', async () => {
    const repo = makeRepo({ 'a.txt': '1' })
    const c = checker()
    const first = git(repo.work, ['rev-parse', 'HEAD']).trim()
    commit(repo.work, { 'a.txt': '2' })
    git(repo.work, ['push', '-q', 'origin', 'HEAD'])
    commit(repo.work, { 'a.txt': '3' })
    git(repo.work, ['push', '-q', 'origin', 'HEAD'])
    const counted = await c.withCheckout(repo.name, null, async (checkout) => [
      await c.commitsSince(checkout, first),
      await c.commitsSince(checkout, checkout.ref),
      await c.commitsSince(checkout, '0'.repeat(40)),
    ])
    expect(counted.ok && counted.value).toEqual([2, 0, null])
  })

  test('the sweep runs the probes in PROBES order, one run each', async () => {
    const report = await sweep(makeRepo({ 'a.txt': 'x' }).name)
    // an opt-in probe runs only where a project names it (`hygiene.only`)
    expect(report.runs.map((r) => r.probe)).toEqual(
      PROBES.filter((probe) => probe !== 'probe' && probe !== 'dependabot'),
    )
    // each run names the keys it speaks for: its own probe
    expect(report.runs.map((r) => r.covers)).toEqual(report.runs.map((r) => r.probe))
  })
})

describe('a repo archived on GitHub', () => {
  /** A `gh` that answers the archived question with `answer`, and nothing else. */
  function fakeGh(answer: string | null): string {
    const script = join(fake, `gh-${++counter}`)
    const reply = answer === null ? 'exit 1' : `echo '${answer}'; exit 0`
    writeFileSync(script, `#!/bin/sh\ncase "$*" in *"o/r --json isArchived") ${reply} ;; esac\nexit 1\n`)
    chmodSync(script, 0o755)
    return script
  }

  async function sweptWith(answer: string | null): Promise<SweepReport> {
    const { work } = makeRepo({ 'a.txt': 'x', 'docs/guide.md': '[x](missing.md)\n' })
    git(work, ['remote', 'set-url', 'origin', 'https://github.com/o/r.git'])
    const ref = git(work, ['rev-parse', 'HEAD']).trim()
    return checker({ gh: fakeGh(answer) }).sweep(
      { path: work, ref, source: work },
      { probes: [{ name: 'demo', target: 'demo-check' }] },
    )
  }

  const outcomes = (report: SweepReport) => report.runs.map((r) => [r.covers, r.outcome])

  test('every probe that would run is skipped, with no finding and no document to judge', async () => {
    const archived = await sweptWith('{"isArchived":true}')
    const open = await sweptWith('{"isArchived":false}')
    expect(archived.runs.map((r) => r.covers)).toEqual(open.runs.map((r) => r.covers))
    expect(archived.runs.every((r) => r.outcome === 'skipped' && r.detail === 'archived on GitHub')).toBe(true)
    expect([archived.findings, archived.stale, archived.slop]).toEqual([[], [], []])
    expect(findings(open, 'links')).toHaveLength(1)
  })

  test('not archived and no answer run the same', async () => {
    const open = await sweptWith('{"isArchived":false}')
    const unanswered = await sweptWith(null)
    expect(outcomes(unanswered)).toEqual(outcomes(open))
    expect(run(unanswered, 'links')?.outcome).toBe('found')
  })
})

describe('declared probes', () => {
  const demo = [{ name: 'demo', target: 'demo-check' }]
  const runs = (report: SweepReport) => report.runs.filter((r) => r.probe === 'probe')

  test('a red target is one probe:<name> finding with the tail of its output; green is clean', async () => {
    const noisy = Array.from({ length: 12 }, (_, i) => `\t@echo line${i + 1}`).join('\n')
    const red = await sweep(makeRepo({ Makefile: `demo-check:\n${noisy}\n\t@echo oops >&2; exit 1\n` }).name, {
      probes: demo,
    })
    expect(runs(red)).toHaveLength(1)
    expect(runs(red)[0]).toMatchObject({ outcome: 'found' })
    expect(runs(red)[0]?.detail).toMatch(/^demo: make demo-check, \d+s, exit 2$/)
    const [item] = findings(red, 'probe')
    expect(findings(red, 'probe')).toHaveLength(1)
    expect(item).toMatchObject({ key: 'probe:demo', count: 1, reproduce: 'make demo-check' })
    expect(item?.lines.length).toBe(8)
    expect(item?.lines).toContain('oops')
    expect(item?.lines).not.toContain('line1')
    const green = await sweep(makeRepo({ Makefile: 'demo-check:\n\t@exit 0\n' }).name, { probes: demo })
    expect(runs(green)[0]?.outcome).toBe('clean')
    expect(findings(green, 'probe')).toEqual([])
  })

  test('a target the Makefile lacks is skipped with the reason, and never run', async () => {
    const marker = join(base, `ran-${++counter}`)
    const none = await sweep(makeRepo({ Makefile: `other:\n\t@touch ${marker}; exit 1\n` }).name, { probes: demo })
    expect(runs(none)[0]).toMatchObject({ outcome: 'skipped', detail: 'demo: no demo-check target in the Makefile' })
    expect(findings(none, 'probe')).toEqual([])
    expect(existsSync(marker)).toBe(false)
    const bare = await sweep(makeRepo({ 'a.txt': 'x' }).name, { probes: demo })
    expect(runs(bare)[0]?.outcome).toBe('skipped')
    // a longer target name is not the target
    const longer = await sweep(makeRepo({ Makefile: 'demo-check-all:\n\t@exit 1\n' }).name, { probes: demo })
    expect(runs(longer)[0]?.outcome).toBe('skipped')
    // a target named among several on one line is
    const shared = await sweep(makeRepo({ Makefile: 'a demo-check b:\n\t@exit 1\n' }).name, { probes: demo })
    expect(runs(shared)[0]?.outcome).toBe('found')
  })

  test('a make that cannot run is failed, not a finding; one run per declared probe, after the built-in ones', async () => {
    const broken = await sweep(makeRepo({ Makefile: 'demo-check:\n\t@exit 1\n' }).name, {
      make: '/nonexistent/make',
      probes: demo,
    })
    expect(runs(broken)[0]?.outcome).toBe('failed')
    expect(findings(broken, 'probe')).toEqual([])
    const two = await sweep(makeRepo({ Makefile: 'one:\n\t@exit 1\n\ntwo:\n\t@exit 0\n' }).name, {
      probes: [
        { name: 'first', target: 'one' },
        { name: 'second', target: 'two' },
      ],
    })
    expect(two.runs.map((r) => r.probe)).toEqual([
      ...PROBES.filter((probe) => probe !== 'probe' && probe !== 'dependabot'),
      'probe',
      'probe',
    ])
    expect(two.runs.slice(-2).map((r) => r.covers)).toEqual(['probe:first', 'probe:second'])
    expect(two.runs.slice(-2).map((r) => r.outcome)).toEqual(['found', 'clean'])
  })
})

describe('declared probes that print finding lines', () => {
  withoutParentMake()
  const demo = [{ name: 'demo', target: 'demo-check' }]
  const runs = (report: SweepReport) => report.runs.filter((r) => r.probe === 'probe')
  const row = (key: string, repo: string, value: number) =>
    `${FINDING_PREFIX}${JSON.stringify({
      key,
      repo,
      figure: { value, unit: 'ms' },
      fixed: { op: '<=', value: 200 },
      evidence: `statement ${key} mean ${value} ms`,
    })}`
  /** a repo whose target prints `lines` and then `rest` (a make recipe line) */
  const printing = (lines: string[], rest = '') =>
    makeRepo({ Makefile: `demo-check:\n\t@cat findings.txt\n${rest}`, 'findings.txt': `${lines.join('\n')}\n` })

  test('each line that has not met its fixed value is a finding of its owner; one that has is green', async () => {
    const two = await sweep(printing([row('slow-a', 'alpha', 812), row('slow-b', 'beta', 450)]).name, { probes: demo })
    expect(runs(two)[0]).toMatchObject({ outcome: 'found', covers: 'probe:demo' })
    expect(runs(two)[0]?.detail).toContain('2 finding line(s), 0 at their fixed value')
    expect(findings(two, 'probe').map((f) => [f.key, f.owner, f.measure])).toEqual([
      ['probe:demo:slow-a', 'alpha', { value: 812, unit: 'ms', op: '<=', fixed: 200 }],
      ['probe:demo:slow-b', 'beta', { value: 450, unit: 'ms', op: '<=', fixed: 200 }],
    ])
    expect(findings(two, 'probe')[0]).toMatchObject({
      lines: ['statement slow-a mean 812 ms'],
      reproduce: 'make demo-check',
    })
    expect(runs(two)[0]?.unjudged).toBeUndefined()

    const half = await sweep(printing([row('slow-a', 'alpha', 150), row('slow-b', 'beta', 450)]).name, { probes: demo })
    expect(findings(half, 'probe').map((f) => f.key)).toEqual(['probe:demo:slow-b'])
    expect(runs(half)[0]?.detail).toContain('1 at their fixed value')

    const back = await sweep(printing([row('slow-a', 'alpha', 150)]).name, { probes: demo })
    expect(runs(back)[0]?.outcome).toBe('clean')
    expect(findings(back, 'probe')).toEqual([])
  })

  test('a target that exits non-zero is an error, not a verdict: its lines are not read and no key under it can heal', async () => {
    const died = await sweep(printing([row('slow-a', 'alpha', 812)], '\t@exit 1\n').name, { probes: demo })
    expect(runs(died)[0]).toMatchObject({ outcome: 'found', covers: 'probe:demo', unjudged: ['*'] })
    expect(findings(died, 'probe').map((f) => [f.key, f.owner, f.measure])).toEqual([
      ['probe:demo', undefined, undefined],
    ])
  })

  test('a line that does not parse fails the run: nothing is filed, nothing heals', async () => {
    const broken = await sweep(printing([row('slow-a', 'alpha', 812), 'FACTORY-FINDING {oops'].map((l) => l)).name, {
      probes: demo,
    })
    expect(runs(broken)[0]).toMatchObject({ outcome: 'failed' })
    expect(runs(broken)[0]?.detail).toMatch(/output line \d+: not JSON after the FACTORY-FINDING prefix/)
    expect(findings(broken, 'probe')).toEqual([])
  })

  test('a probe that prints no finding line is read as before, whatever else it prints', async () => {
    const noise = printing(['note: FACTORY-FINDING is a prefix', 'plain output'])
    const clean = await sweep(noise.name, { probes: demo })
    expect(runs(clean)[0]).toMatchObject({ outcome: 'clean' })
    expect(runs(clean)[0]?.detail).toMatch(/^demo: make demo-check, \d+s, exit 0$/)
    expect(findings(clean, 'probe')).toEqual([])
  })
})

describe('browser probe', () => {
  const keys = (report: SweepReport) => findings(report, 'browser').map((f) => f.key)
  // The fixtures are assembled so this file's own lines never spell what the probe reports (the sweep reads test files).
  const CHANNEL = ['channel', "'chrome'"].join(': ')
  const CHANNEL_DQ = ['channel', '"chrome"'].join(': ')
  const HEADED = ['headless', 'false'].join(': ')
  const GOOGLE = ['Google', 'Chrome'].join(' ')
  const CONFIG = (line: string) =>
    `import { defineConfig } from '@playwright/test'\nexport default defineConfig({\n  use: {\n${line}\n  },\n})\n`

  test('a config with a bare channel chrome is reported with its line and the rule', async () => {
    const report = await sweep(makeRepo({ 'playwright.config.ts': CONFIG(`    ${CHANNEL},`) }).name)
    expect(run(report, 'browser')?.outcome).toBe('found')
    const [one, ...rest] = findings(report, 'browser')
    expect(rest).toEqual([])
    expect(one).toMatchObject({
      key: 'browser:playwright.config.ts',
      title: 'Hygiene: browser rule in playwright.config.ts',
      count: 1,
    })
    expect(one?.lines).toHaveLength(1)
    expect(one?.lines[0]).toStartWith(`playwright.config.ts:4: ${CHANNEL},: no \`// chrome: <reason>\``)
    expect(one?.lines[0]).toContain('with the reason on the line')
    const double = await sweep(makeRepo({ 'playwright.config.ts': CONFIG(`    ${CHANNEL_DQ},`) }).name)
    expect(keys(double)).toEqual(['browser:playwright.config.ts'])
  })

  test('a chrome: reason on the line or the line above clears it, an empty one does not', async () => {
    const same = CONFIG(`    ${CHANNEL}, // chrome: pixel baselines recorded in Chrome`)
    const above = CONFIG(`    // chrome: pixel baselines recorded in Chrome\n    ${CHANNEL},`)
    const empty = CONFIG(`    ${CHANNEL}, // chrome:`)
    const far = CONFIG(`    // chrome: baselines\n    retries: 1,\n    ${CHANNEL},`)
    expect(keys(await sweep(makeRepo({ 'playwright.config.ts': same }).name))).toEqual([])
    expect(keys(await sweep(makeRepo({ 'playwright.config.ts': above }).name))).toEqual([])
    expect(keys(await sweep(makeRepo({ 'playwright.config.ts': empty }).name))).toEqual([
      'browser:playwright.config.ts',
    ])
    expect(keys(await sweep(makeRepo({ 'playwright.config.ts': far }).name))).toEqual(['browser:playwright.config.ts'])
  })

  test('an executablePath naming the installed Google browser is reported, one finding per file with every line', async () => {
    const spec = [
      `const path = '/Applications/${GOOGLE}.app/Contents/MacOS/${GOOGLE}'`,
      `const a = { executablePath: "/Applications/${GOOGLE}.app/Contents/MacOS/${GOOGLE}" }`,
      `const b = { ${HEADED} }`,
      `// ${CHANNEL} in a comment is nothing`,
      '',
    ].join('\n')
    const report = await sweep(makeRepo({ 'e2e/login.spec.ts': spec }).name)
    const [one] = findings(report, 'browser')
    expect(one?.key).toBe('browser:e2e/login.spec.ts')
    expect(one?.count).toBe(2)
    expect(one?.lines.map((l) => l.split(': ')[0])).toEqual(['e2e/login.spec.ts:2', 'e2e/login.spec.ts:3'])
  })

  test('headless false in a spec is reported, whatever its comments say', async () => {
    const spec = `import { chromium } from '@playwright/test'\nconst b = await chromium.launch({ ${HEADED} }) // chrome: because\n`
    const report = await sweep(makeRepo({ 'src/login.spec.ts': spec }).name)
    const [one] = findings(report, 'browser')
    expect(one?.key).toBe('browser:src/login.spec.ts')
    expect(one?.lines[0]).toContain(`never \`${HEADED}\` in a suite`)
  })

  test('files outside tests are not judged: scripts, product code, the archive, spikes', async () => {
    const shot = `const b = await chromium.launch({ ${CHANNEL}, ${HEADED} })\n`
    const report = await sweep(
      makeRepo({
        'scripts/shot.ts': shot,
        'src/browser.ts': shot,
        'docs/archive/run/probe.test.ts': shot,
        'tools/spikes/chrome/launch.spec.ts': shot,
        'node_modules/x/tests/a.ts': shot,
        'tests/notes.md': `${CHANNEL}\n`,
      }).name,
    )
    expect(run(report, 'browser')?.outcome).toBe('clean')
    expect(keys(report)).toEqual([])
  })

  test('a file under tests/ or named *.e2e.ts is judged', async () => {
    const shot = `const b = await chromium.launch({ ${CHANNEL} })\n`
    const report = await sweep(makeRepo({ 'apps/web/tests/harness/launch.ts': shot, 'a/x.e2e.ts': shot }).name)
    expect(keys(report).sort()).toEqual(['browser:a/x.e2e.ts', 'browser:apps/web/tests/harness/launch.ts'])
  })

  test('a checked-in .mcp.json, an mcpServers block in settings or an agent file is reported once per file', async () => {
    const report = await sweep(
      makeRepo({
        '.mcp.json': '{ "mcpServers": { "chrome-devtools": { "command": "x" } } }\n',
        '.claude/settings.json': '{\n  "mcpServers": { "a": { "command": "x" } }\n}\n',
        '.claude/agents/web.md': '---\nname: web\nmcpServers:\n  - a\n---\nbody\n',
      }).name,
    )
    expect(keys(report).sort()).toEqual([
      'browser:.claude/agents/web.md',
      'browser:.claude/settings.json',
      'browser:.mcp.json',
    ])
    expect(findings(report, 'browser').find((f) => f.key.endsWith('settings.json'))?.lines[0]).toStartWith(
      '.claude/settings.json:2:',
    )
    expect(findings(report, 'browser').find((f) => f.key.endsWith('web.md'))?.lines[0]).toStartWith(
      '.claude/agents/web.md:3:',
    )
    expect(findings(report, 'browser')[0]?.lines[0]).toContain('a command-line tool and a skill')
  })

  test('an MCP server a repo provides as a product, or settings and agents without one, are not findings', async () => {
    const report = await sweep(
      makeRepo({
        'packages/mcp/.mcp.json': '{ "mcpServers": { "x": {} } }\n',
        'packages/mcp/src/server.ts': "import { McpServer } from '@modelcontextprotocol/sdk'\n",
        '.claude/settings.json': '{ "permissions": { "deny": [] }, "mcpServers": {} }\n',
        '.claude/agents/web.md': '---\nname: web\n---\nmcpServers: in the body\n',
      }).name,
    )
    expect(run(report, 'browser')?.outcome).toBe('clean')
  })

  test('a project opts a built-in probe out with a reason: skipped, nothing reported', async () => {
    const files = { '.mcp.json': '{ "mcpServers": { "a": {} } }\n' }
    const report = await sweep(makeRepo(files).name, {
      skip: [{ probe: 'browser', reason: 'keeps the devtools server' }],
    })
    expect(run(report, 'browser')).toEqual({
      probe: 'browser',
      covers: 'browser',
      outcome: 'skipped',
      detail: 'the project opts out: keeps the devtools server',
    })
    expect(keys(report)).toEqual([])
    expect(run(report, 'links')?.outcome).not.toBe('skipped')
  })
})

describe('context probe', () => {
  /** An AGENTS.md of exactly `bytes` bytes: a `## ` section per entry of `parts` (heading, bytes of body), the padding in the preamble. */
  const sized = (bytes: number, parts: [string, number][] = [['Rules', 0]]): string => {
    const body = parts.map(([heading, size]) => `## ${heading}\n${'x'.repeat(size)}\n`).join('')
    const head = '# Title\n\n'
    const padding = 'p'.repeat(Math.max(bytes - Buffer.byteLength(head + body) - 1, 0))
    return `${head}${padding}\n${body}`
  }
  const keys = (report: SweepReport) => findings(report, 'context').map((f) => f.key)

  test('a root file of 12,001 bytes is one finding naming the file, its bytes and its five largest sections', async () => {
    const parts: [string, number][] = [
      ['Alpha', 3000],
      ['Beta', 2500],
      ['Gamma', 2000],
      ['Delta', 1500],
      ['Epsilon', 1000],
      ['Zeta', 100],
    ]
    const text = sized(12_001, parts)
    expect(Buffer.byteLength(text)).toBe(12_001)
    const report = await sweep(makeRepo({ 'AGENTS.md': text }).name)
    expect(run(report, 'context')?.outcome).toBe('found')
    const [one, ...rest] = findings(report, 'context')
    expect(rest).toEqual([])
    expect(one).toMatchObject({ key: 'context', count: 1 })
    const lines = one?.lines.join('\n') ?? ''
    expect(lines).toContain('AGENTS.md: 12001 bytes')
    expect(lines).toContain('writing-for-agents.md')
    expect(lines).toContain('not a shortening by deletion')
    for (const heading of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']) expect(lines).toContain(`## ${heading}:`)
    expect(lines).not.toContain('## Zeta:')
  })

  test('the sections are counted in bytes, in order of size, outside fenced code', () => {
    const text = '# T\n## A\nab\n```\n## fenced\n```\n## B\nabcdefgh\n'
    expect(sections(text)).toEqual([
      { heading: 'A', bytes: Buffer.byteLength('## A\nab\n```\n## fenced\n```\n') },
      { heading: 'B', bytes: Buffer.byteLength('## B\nabcdefgh\n') },
    ])
  })

  test('12,000 bytes is within the budget: clean, no finding', async () => {
    const report = await sweep(makeRepo({ 'AGENTS.md': sized(12_000) }).name)
    expect(run(report, 'context')?.outcome).toBe('clean')
    expect(keys(report)).toEqual([])
  })

  test('a nested file of 8,001 bytes is a finding, 8,000 is not; the root is under budget', async () => {
    const over = await sweep(makeRepo({ 'AGENTS.md': sized(500), 'apps/web/AGENTS.md': sized(8_001) }).name)
    expect(keys(over)).toEqual(['context'])
    const [one] = findings(over, 'context')
    expect(one?.title).toBe('Hygiene: a nested AGENTS.md is over its byte budget')
    expect(one?.lines.join('\n')).toContain('apps/web/AGENTS.md: 8001 bytes')
    expect(one?.lines.join('\n')).not.toContain('## ')
    const within = await sweep(makeRepo({ 'AGENTS.md': sized(500), 'apps/web/AGENTS.md': sized(8_000) }).name)
    expect(run(within, 'context')?.outcome).toBe('clean')
  })

  test('root and nested over budget are still one finding for the repo, every file named, at most 8 lines', async () => {
    const files: Record<string, string> = {
      'AGENTS.md': sized(13_000, [
        ['A', 100],
        ['B', 50],
      ]),
    }
    for (let i = 0; i < 10; i++) files[`pkg${i}/AGENTS.md`] = sized(9_000 + i)
    const report = await sweep(makeRepo(files).name)
    const [one, ...rest] = findings(report, 'context')
    expect(rest).toEqual([])
    expect(one?.count).toBe(11)
    expect(one?.lines.length).toBeLessThanOrEqual(8)
    const lines = one?.lines.join('\n') ?? ''
    expect(lines).toContain('pkg9/AGENTS.md: 9009 bytes')
    expect(lines).toMatch(/and \d+ more nested AGENTS.md/)
  })

  test('the same checkout twice gives the same key, title and lines', async () => {
    const files = { 'AGENTS.md': sized(12_500, [['A', 4000]]) }
    const one = findings(await sweep(makeRepo(files).name), 'context')
    const two = findings(await sweep(makeRepo(files).name), 'context')
    expect(one).toEqual(two)
    expect(one).toHaveLength(1)
  })

  test('no AGENTS.md is skipped, an untracked or non-AGENTS file does not count', async () => {
    const report = await sweep(makeRepo({ 'README.md': sized(20_000), 'docs/agents.md': sized(20_000) }).name)
    expect(run(report, 'context')).toEqual({
      probe: 'context',
      covers: 'context',
      outcome: 'skipped',
      detail: 'no AGENTS.md in the repo',
    })
    expect(keys(report)).toEqual([])
  })

  const withBudget = (name: string, bytes: number, path = 'docs/big.md'): Record<string, string> => ({
    'AGENTS.md': sized(500),
    'project.yaml': `apiVersion: factory/v2\nname: ${name}\nbudgets: { documents: { ${path}: 1KiB } }\n`,
    'docs/big.md': sized(bytes),
  })

  test('a document over its declared budget is a finding naming it, one at its budget is none', async () => {
    const over = await sweep(makeRepo(withBudget('demo', 1025)).name)
    expect(run(over, 'context')?.outcome).toBe('found')
    const [one, ...rest] = findings(over, 'context')
    expect(rest).toEqual([])
    expect(one).toMatchObject({ key: 'context', count: 1, title: 'Hygiene: a document is over its byte budget' })
    expect(one?.lines.join('\n')).toContain('docs/big.md: 1025 bytes, over its declared budget of 1024 by 1')
    const within = await sweep(makeRepo(withBudget('demo', 1024)).name)
    expect(run(within, 'context')?.outcome).toBe('clean')
    expect(keys(within)).toEqual([])
  })

  test('a declared path git does not track is a finding', async () => {
    const report = await sweep(makeRepo(withBudget('demo', 100, 'docs/gone.md')).name)
    expect(findings(report, 'context')[0]?.lines.join('\n')).toContain('docs/gone.md: declared')
  })

  test('a declared document is named beside a root AGENTS.md over its budget, within 8 lines', async () => {
    const sectionsOfRoot: [string, number][] = ['A', 'B', 'C', 'D', 'E'].map((heading) => [heading, 100])
    const report = await sweep(
      makeRepo({ ...withBudget('demo', 2000), 'AGENTS.md': sized(13_000, sectionsOfRoot) }).name,
    )
    const [one] = findings(report, 'context')
    expect(one?.count).toBe(2)
    expect(one?.lines.length).toBeLessThanOrEqual(8)
    expect(one?.lines.join('\n')).toContain('docs/big.md: 2000 bytes')
  })

  test('three declared documents beside a root over budget are each named: the sections give way', async () => {
    const paths = ['docs/a.md', 'docs/b.md', 'docs/c.md']
    const budgets = paths.map((path) => `${path}: 1KiB`).join(', ')
    const report = await sweep(
      makeRepo({
        'AGENTS.md': sized(
          13_000,
          ['A', 'B', 'C', 'D', 'E'].map((heading): [string, number] => [heading, 100]),
        ),
        'project.yaml': `apiVersion: factory/v2\nname: demo\nbudgets: { documents: { ${budgets} } }\n`,
        ...Object.fromEntries(paths.map((path) => [path, sized(2000)])),
      }).name,
    )
    const [one] = findings(report, 'context')
    expect(one?.lines.length).toBeLessThanOrEqual(8)
    for (const path of paths) expect(one?.lines.join('\n')).toContain(`${path}: 2000 bytes`)
  })

  test('a project opts out with a reason: skipped, nothing reported', async () => {
    const report = await sweep(makeRepo({ 'AGENTS.md': sized(20_000) }).name, {
      skip: [{ probe: 'context', reason: 'a generated file, split later' }],
    })
    expect(run(report, 'context')).toEqual({
      probe: 'context',
      covers: 'context',
      outcome: 'skipped',
      detail: 'the project opts out: a generated file, split later',
    })
    expect(keys(report)).toEqual([])
  })
})

describe('links probe', () => {
  test('one finding per file, ignoring code, schemes, anchors and absolute paths', async () => {
    const doc = [
      '# Doc',
      '[ok](other.md) [dir](sub/) [anchor](#top) [web](https://example.com/x) [mail](mailto:a@example.com)',
      '[abs](/etc/passwd) [frag](other.md#part) [query](other.md?x=1) [enc](my%20file.md)',
      '[gone](missing.md) and `[code](nope.md)`',
      '```',
      '[fenced](nope.md)',
      '```',
      '[also gone](sub/none.md#x "title")',
    ].join('\n')
    const { name } = makeRepo({
      'docs/a.md': doc,
      'docs/other.md': '# o',
      'docs/sub/x.md': '# x',
      'docs/my file.md': '# m',
      'docs/research/r.md': '[archived](nope.md)',
      'docs/history/h.md': '[archived](nope.md)',
      'README.md': '[fine](docs/a.md)',
    })
    const report = await sweep(name)
    expect(run(report, 'links')?.outcome).toBe('found')
    expect(findings(report, 'links')).toEqual([
      {
        probe: 'links',
        key: 'links:docs/a.md',
        title: 'Hygiene: broken links in docs/a.md',
        lines: ['4: missing.md', '8: sub/none.md#x'],
        count: 2,
      },
    ])
  })

  test('clean when every link resolves; escaping the checkout is broken', () => {
    const root = mkdtempSync(join(base, 'links-'))
    writeFileSync(join(root, 'a.md'), '')
    expect(brokenLinks(root, 'b.md', '[x](a.md)')).toEqual([])
    expect(brokenLinks(root, 'b.md', '[x](../../etc/passwd)')).toHaveLength(1)
    writeFileSync(join(root, 'foo(1).md'), '')
    expect(brokenLinks(root, 'b.md', '[x](foo(1).md)')).toEqual([])
  })

  test('a node_modules/ target is a consumer-root path and is not judged; a nested or lookalike one is', () => {
    const root = mkdtempSync(join(base, 'links-'))
    expect(brokenLinks(root, 'b.md', '[x](node_modules/pkg/docs/a.md)')).toEqual([])
    expect(brokenLinks(root, 'b.md', '[x](./node_modules/pkg/docs/a.md#h)')).toEqual([])
    expect(brokenLinks(root, 'b.md', '[x](sub/node_modules/pkg/a.md)')).toHaveLength(1)
    expect(brokenLinks(root, 'b.md', '[x](node_modules_old/a.md)')).toHaveLength(1)
  })

  test('a fence indented under a list item is code at the indent the item gives it, and closes at its own indent', () => {
    const root = mkdtempSync(join(base, 'links-'))
    const text = [
      '- item',
      '',
      '    ```',
      '    [see](./missing.md)',
      '    ```',
      '',
      '1. item',
      '',
      '        ~~~',
      '        [see](./missing.md)',
      '        ~~~',
      '',
      '- [gone](gone.md)',
    ].join('\n')
    expect(brokenLinks(root, 'README.md', text)).toEqual([{ line: 13, target: 'gone.md' }])
  })

  test('a line with an info string inside a fence does not close it', () => {
    const root = mkdtempSync(join(base, 'links-'))
    const text = ['```', '```js', '[b](missing.md)', '```', '[gone](gone.md)'].join('\n')
    expect(brokenLinks(root, 'README.md', text)).toEqual([{ line: 5, target: 'gone.md' }])
  })
})

describe('retired probe', () => {
  test('scope is AGENTS/README/REVIEW and the top of docs, minus the history documents', () => {
    expect(
      retiredScope([
        'AGENTS.md',
        'README.md',
        'docs/a.md',
        'docs/language.md',
        'docs/decisions.md',
        'docs/deep/b.md',
        'packages/x/README.md',
      ]),
    ).toEqual(['AGENTS.md', 'README.md', 'docs/a.md'])
  })

  test('found per file, clean, skipped without the script, failed on an unreadable exit', async () => {
    const dirty = await sweep(
      makeRepo({
        ...RETIRED_SCRIPT,
        'README.md': 'first\na wave of work\nanother wave\n',
        'docs/a.md': 'fine\n',
        'docs/language.md': 'wave is retired here\n',
      }).name,
    )
    expect(run(dirty, 'retired')?.outcome).toBe('found')
    const [item] = findings(dirty, 'retired')
    expect(findings(dirty, 'retired')).toHaveLength(1)
    expect(item?.key).toBe('retired:README.md')
    expect(item?.title).toBe('Hygiene: retired words in README.md')
    expect(item?.count).toBe(2)
    expect(item?.lines[0]).toBe('README.md:2: "wave" is retired (docs/language.md); say plan (rows of docs/plan.yaml)')

    const tidy = await sweep(makeRepo({ ...RETIRED_SCRIPT, 'README.md': 'fine\n' }).name)
    expect(run(tidy, 'retired')?.outcome).toBe('clean')
    expect(run(await sweep(makeRepo({ 'README.md': 'a wave\n' }).name), 'retired')?.outcome).toBe('skipped')
    const bad = await sweep(
      makeRepo({ 'scripts/retired-words.ts': 'console.error("nope"); process.exit(1)\n', 'README.md': 'x\n' }).name,
    )
    expect(run(bad, 'retired')?.outcome).toBe('failed')
  })
})

const TABLE = `bun outdated v1.4.2 (744846f84)
|-----------------------------------------------------|
| Package                | Current | Update | Latest   |
|------------------------|---------|--------|----------|
| zod                    | 4.1.0   | 4.1.0  | 4.1.0 *  |
| oxlint (dev)           | 1.91.0  | 1.91.0 | 1.92.1 * |
| left-pad               | 1.0.0   | 1.0.1  | 2.0.0    |
| typescript (dev)       | 5.8.0   | 5.8.3  | 5.9.1    |
| hono                   | 4.2.3   | 4.2.9  | 4.2.9    |
|-----------------------------------------------------|
Note: The * indicates that version isn't true latest due to minimum release age
`

describe('deps probe', () => {
  test('parses the table: names without (dev), Latest without *', () => {
    expect(parseOutdated(TABLE)).toEqual([
      { name: 'zod', current: '4.1.0', latest: '4.1.0', heldBack: true, dev: false },
      { name: 'oxlint', current: '1.91.0', latest: '1.92.1', heldBack: true, dev: true },
      { name: 'left-pad', current: '1.0.0', latest: '2.0.0', heldBack: false, dev: false },
      { name: 'typescript', current: '5.8.0', latest: '5.9.1', heldBack: false, dev: true },
      { name: 'hono', current: '4.2.3', latest: '4.2.9', heldBack: false, dev: false },
    ])
    expect(severity('1.0.0', '2.0.0')).toBe('major')
    expect(severity('5.8.0', '5.9.1')).toBe('minor')
    expect(severity('4.2.3', '4.2.9')).toBe('patch')
  })

  test('one finding, runtime first, held back left out; clean; skipped; failed', async () => {
    const found = await sweep(makeRepo({ 'package.json': '{}' }).name, { bun: fakeBun(TABLE) })
    expect(run(found, 'deps')?.outcome).toBe('found')
    expect(run(found, 'deps')?.detail).toContain('filed as one refresh: 1 runtime major behind (left-pad)')
    expect(findings(found, 'deps')).toEqual([
      {
        probe: 'deps',
        key: 'deps',
        title: 'Hygiene: dependency refresh',
        lines: [
          'Why filed: 1 runtime major behind (left-pad)',
          'npm: left-pad 1.0.0 -> 2.0.0 (major)',
          'npm: hono 4.2.3 -> 4.2.9 (patch)',
          'npm: typescript 5.8.0 -> 5.9.1 (minor, dev)',
        ],
        // the held oxlint is in the plan, not in the count
        count: 3,
        plan: expect.any(Array),
        // no advisory named: not a security finding
        security: false,
      },
    ])
    // what the sweep stores holds no rows: they are folded into the finding
    expect(JSON.stringify(found)).not.toContain('"rows"')

    const tidy = await sweep(makeRepo({ 'package.json': '{}' }).name, {
      bun: fakeBun('|--|\n| Package | Current | Update | Latest |\n|--|\n| zod | 1.0.0 | 1.0.0 | 1.0.0 * |\n'),
    })
    expect(run(tidy, 'deps')?.outcome).toBe('clean')
    expect(run(await sweep(makeRepo({ 'a.txt': 'x' }).name), 'deps')?.outcome).toBe('skipped')
    const noInstall = await sweep(makeRepo({ 'package.json': '{}' }).name, { bun: fakeBun(TABLE, 1) })
    expect(run(noInstall, 'deps')?.outcome).toBe('failed')
    // a gate that could not get its dependencies is not a red gate
    const withGate = makeRepo({ 'package.json': '{}', Makefile: 'check:\n\texit 1\n' })
    const gated = await sweep(withGate.name, { bun: fakeBun(TABLE, 1) })
    expect(run(gated, 'check')?.outcome).toBe('failed')
    expect(findings(gated, 'check')).toEqual([])
  })
})

const outdated = (...rows: string[]): string =>
  `bun outdated v1.4.2\n|------|\n| Package | Current | Update | Latest |\n|------|\n${rows.join('\n')}\n|------|\n`
const AUDIT_FIXED = JSON.stringify({
  minimist: [
    {
      id: 1,
      url: 'https://github.com/advisories/GHSA-xvch-5gv4-984h',
      title: 't',
      severity: 'critical',
      vulnerable_versions: '>=1.0.0 <1.2.6',
    },
  ],
})
const AUDIT_UNFIXED = JSON.stringify({
  picomatch: [
    {
      id: 2,
      url: 'https://github.com/advisories/GHSA-fc5q-39xc-vjpf',
      title: 't',
      severity: 'high',
      vulnerable_versions: '<=4.0.7',
    },
  ],
})
const LOCKED = { 'package.json': '{}', 'bun.lock': '' }

describe('the dependency refresh: one finding per repo, only past the bar', () => {
  test('a dev dependency one patch behind files nothing and the tab says why', async () => {
    const report = await sweep(makeRepo(LOCKED).name, {
      bun: fakeBun(outdated('| typescript (dev) | 5.8.0 | 5.8.3 | 5.8.3 |')),
    })
    expect(findings(report, 'deps')).toEqual([])
    expect(run(report, 'deps')).toMatchObject({ outcome: 'clean' })
    expect(run(report, 'deps')?.detail).toContain('below the bar, not filed: 1 of 10 behind (0 runtime)')
  })

  test('a high advisory with a fixed version files the one deps finding, and no finding of the advisories probe', async () => {
    const report = await sweep(makeRepo(LOCKED).name, { bun: fakeBun(outdated(), 0, AUDIT_FIXED) })
    expect(report.findings.map((f) => f.key)).toEqual(['deps'])
    expect(report.findings[0]?.lines[0]).toBe('Why filed: 1 high or critical advisory with a fixed version (minimist)')
    expect(report.findings[0]?.lines[1]).toBe('minimist >=1.0.0 <1.2.6: GHSA-xvch-5gv4-984h critical (fixed in 1.2.6)')
    expect(report.findings[0]?.plan?.join('\n')).toContain('## Advisories with a fixed version')
    expect(JSON.stringify(report)).not.toContain('"advisories":[{')
  })

  test('an advisory with no fixed version files nothing and stays named on the tab', async () => {
    const report = await sweep(makeRepo(LOCKED).name, { bun: fakeBun(outdated(), 0, AUDIT_UNFIXED) })
    expect(report.findings).toEqual([])
    expect(run(report, 'advisories')?.detail).toContain(
      'picomatch <=4.0.7: GHSA-fc5q-39xc-vjpf high (no fixed version)',
    )
  })

  test('an advisories run that could not judge keeps a green deps from closing its Issue', async () => {
    const report = await sweep(makeRepo(LOCKED).name, { bun: fakeBun(outdated(), 0, 'not json') })
    expect(run(report, 'advisories')?.outcome).toBe('failed')
    expect(run(report, 'deps')?.unjudged).toEqual(['deps'])
  })

  test("the project's own bar: ten rows by default, two when it says so", async () => {
    const rows = outdated('| a | 1.0.0 | 1.0.1 | 1.0.1 |', '| b | 1.0.0 | 1.0.1 | 1.0.1 |')
    const repo = makeRepo(LOCKED)
    expect((await sweep(repo.name, { bun: fakeBun(rows) })).findings).toEqual([])
    const lower = await sweep(repo.name, { bun: fakeBun(rows), deps: { runtimeStaleDays: 30, behindRows: 2 } })
    expect(lower.findings[0]?.lines[0]).toBe('Why filed: 2 dependencies behind, the bar is 2')
  })
})

describe('cadence by activity: a steady pass of an idle repo leaves the monthly probes out', () => {
  const OLD = '2026-01-01T00:00:00Z'

  test('an idle repo: no deps run, no judgment candidates, the rest as ever; the pass records when it was last committed to', async () => {
    const report = await sweep(makeRepo({ ...LOCKED, 'docs/a.md': '# a\n' }, OLD).name, {
      bun: fakeBun(outdated('| left-pad | 1.0.0 | 2.0.0 | 2.0.0 |')),
      scope: 'steady',
    })
    expect(report.scope).toBe('steady')
    expect(report.lastCommitAt).toBe(new Date(OLD).toISOString())
    expect(run(report, 'deps')).toBeUndefined()
    expect(run(report, 'advisories')).toBeDefined()
    expect(run(report, 'stale')).toBeDefined()
    expect(report.stale).toEqual([])
  })

  test('a steady pass installs the packages itself before the gate reads them', async () => {
    const report = await sweep(makeRepo({ ...LOCKED, Makefile: 'check:\n\ttest -d node_modules\n' }, OLD).name, {
      bun: fakeBun(outdated(), 1),
      scope: 'steady',
    })
    expect(run(report, 'deps')).toBeUndefined()
    expect(run(report, 'check')).toMatchObject({
      outcome: 'failed',
      detail: 'not run: bun install --frozen-lockfile failed (exit 1)',
    })
  })

  test('a repo with a fresh commit is swept in full whatever was planned; so is one whose project says never idle', async () => {
    const fresh = await sweep(makeRepo(LOCKED).name, { bun: fakeBun(outdated()), scope: 'steady' })
    expect(fresh.scope).toBe('full')
    expect(run(fresh, 'deps')).toBeDefined()
    const never = await sweep(makeRepo(LOCKED, OLD).name, {
      bun: fakeBun(outdated()),
      scope: 'steady',
      idleAfterDays: 0,
    })
    expect(never.scope).toBe('full')
  })
})

describe('deps probe: the Issue carries the upgrade procedure', () => {
  const day = 86_400_000
  const OUTDATED = `bun outdated v1.4.2
|------|
| Package | Current | Update | Latest |
|------|
| @mantine/core | 8.0.0 | 8.0.0 | 9.0.0 |
| @mantine/hooks | 8.0.0 | 8.0.0 | 9.0.0 |
| left-pad | 1.0.0 | 1.0.1 | 2.0.0 |
| young-major | 1.0.0 | 1.0.0 | 2.0.0 |
| young-patch | 1.0.0 | 1.0.1 | 1.0.1 |
| @tanstack/query | 5.1.0 | 5.2.0 | 5.2.0 |
| @tanstack/router | 1.1.0 | 1.2.0 | 1.2.0 |
| hono | 4.2.3 | 4.2.9 | 4.2.9 |
| typescript (dev) | 5.8.0 | 5.8.3 | 5.9.1 |
|------|
`
  const ages: Record<string, number> = {
    '@mantine/core': 30,
    '@mantine/hooks': 30,
    'left-pad': 20,
    'young-major': 10,
    'young-patch': 2,
  }
  const released: Released = async ({ name }) =>
    ages[name] === undefined ? undefined : new Date(Date.now() - ages[name] * day)

  test('batches: patches and minors together, a group together, each major alone, young versions held back', async () => {
    const report = await sweep(makeRepo({ 'package.json': '{}' }).name, { bun: fakeBun(OUTDATED), released })
    const plan = findings(report, 'deps')[0]?.plan ?? []
    const text = plan.join('\n')
    // one batch of the unrelated patches and minors, one of the @tanstack group, the @mantine majors together, left-pad alone
    expect(text).toMatch(/Batch 1 \(patches and minors; one batch\):\n {2}hono .*\n {2}typescript /)
    expect(text).toMatch(/\(@tanstack; move together\):\n {2}@tanstack\/query .*\n {2}@tanstack\/router /)
    expect(text).toMatch(
      /\(@mantine, majors that move together; one batch, apart from every other\):\n {2}@mantine\/core .*\n {2}@mantine\/hooks /,
    )
    expect(text).toMatch(/\(left-pad; alone\):\n {2}left-pad 1\.0\.0 -> 2\.0\.0 \(major\)/)
    // a major of 10 days and a patch of 2 days are inside the 14- and 7-day cooldowns: held, in no batch
    const held = text.slice(text.indexOf('Held back'), text.indexOf('Batch 1'))
    expect(text.slice(text.indexOf('Batch 1'), text.indexOf('Procedure'))).not.toContain('young-')
    expect(held).toMatch(/until \d{4}-\d\d-\d\d \(14-day cooldown\): young-major 1\.0\.0 -> 2\.0\.0 \(major\)/)
    expect(held).toMatch(/\(7-day cooldown\): young-patch 1\.0\.0 -> 1\.0\.1 \(patch\)/)
    // a version whose date is unknown is not held, and says so
    expect(text).toContain('hono 4.2.3 -> 4.2.9 (patch), release date unknown')
    // the procedure
    for (const part of [
      '1. Cooldown',
      '2. Batches',
      '3. Read before you edit',
      '4. Prove it',
      '5. Never leave half done',
      '6. Stay inside the runtime pins',
      '7. Report',
    ])
      expect(text).toContain(part)
    // no bump is blind: research for minors, majors and every runtime pin, one call per batch; a deployed service ends in verify
    for (const rule of [
      'for every minor and every major, and for every runtime-pin bump (Bun, Node, a base image) at any level, a patch included',
      'one call per batch',
      'each with a source link',
      'scan each release',
      "the dependency ship ends in deploy and the repo's verify",
      'A red verify reverts the batch',
    ])
      expect(text).toContain(rule)
  })

  test('the signal text the lead reads carries the plan after the evidence', async () => {
    const report = await sweep(makeRepo({ 'package.json': '{}' }).name, { bun: fakeBun(OUTDATED), released })
    const f = findings(report, 'deps')[0]
    if (!f) throw new Error('no deps finding')
    const text = batchSignalText([probeSection(f)], { repo: 'app', ref: '0123456789' })
    expect(text.indexOf('Evidence (')).toBeLessThan(text.indexOf('Upgrade plan as of'))
    expect(text).toContain('Procedure (light seat')
    expect(text).toContain('Seat: light')
    expect(text.length).toBeLessThan(MAX_SIGNAL_TEXT_CHARS)
    // what the lead's brief quotes of the signal still ends in the procedure's last rule
    const quoted = signalLines({ source: 'agent:app', at: new Date(), title: f.title, text, facts: null })
    expect(quoted).toContain('7. Report')
    expect(quoted).toContain('Held back, do not upgrade yet:')
  })
})

describe('runrules probe', () => {
  const PROJECT_MINI =
    'apiVersion: factory/v2\nname: x\ndeploy:\n  mode: make\n  targets:\n    - { name: mini, host: mini, verify: make verify }\n'
  const PROJECT_VPS = PROJECT_MINI.replace('host: mini', 'host: vps')
  const COMPOSE = [
    'services:',
    '  cache:',
    '    image: ghcr.io/example/app:1',
    '    container_name: app-cache',
    '    restart: unless-stopped',
    '    ports:',
    '      - "8080:80"',
    '      - "127.0.0.1:8081:81"',
    '',
  ].join('\n')
  const entry = (extra = '') =>
    `services:\n  - { name: app-cache, repo: x, kind: compose, tier: manual, container: app-cache, memory_mib: 100${extra} }\n`
  const PLIST = (label: string, body: string) =>
    `<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n  <key>Label</key>\n  <string>${label}</string>\n${body}</dict>\n</plist>\n`
  const JOB = (label: string) =>
    `${entry()}  - { name: job, repo: x, kind: launchd, tier: core, label: ${label}, memory_mib: 50 }\n`

  const rules = (report: SweepReport) => findings(report, 'runrules').map((f) => f.key)

  test('a mini compose service with restart unless-stopped and no memory limit names both rules; the open port and the missing healthcheck too', async () => {
    const report = await sweep(makeRepo({ 'mini-services.yaml': entry(), 'compose.yml': COMPOSE }).name)
    expect(run(report, 'runrules')?.outcome).toBe('found')
    expect(rules(report).sort()).toEqual([
      'runrules:no-healthcheck:compose.yml',
      'runrules:no-memory-limit:compose.yml',
      'runrules:port-binding:compose.yml',
      'runrules:restart-policy:compose.yml',
    ])
    expect(findings(report, 'runrules').find((f) => f.key.includes('restart-policy'))).toMatchObject({
      title: 'Hygiene: run rule restart-policy in compose.yml',
      lines: ['compose.yml:5: cache: restart unless-stopped on a manual service: only a core service restarts itself'],
    })
    expect(findings(report, 'runrules').find((f) => f.key.includes('port-binding'))?.lines[0]).toStartWith(
      'compose.yml:7:',
    )
  })

  test('debt and exception fields excuse their rule, and only it', async () => {
    const excused = entry(
      ', debt: { restart-policy: "plan row", no-memory-limit: "plan row", port-binding: x, no-healthcheck: x }',
    )
    expect(rules(await sweep(makeRepo({ 'mini-services.yaml': excused, 'compose.yml': COMPOSE }).name))).toEqual([])
    const partial = entry(
      ', debt: { restart-policy: "plan row" }, exception: { no-memory-limit: dev stack, port-binding: x }',
    )
    expect(rules(await sweep(makeRepo({ 'mini-services.yaml': partial, 'compose.yml': COMPOSE }).name))).toEqual([
      'runrules:no-healthcheck:compose.yml',
    ])
  })

  test('a repo that deploys only to the VPS is not checked', async () => {
    const report = await sweep(makeRepo({ 'project.yaml': PROJECT_VPS, 'compose.yml': COMPOSE }).name)
    expect(run(report, 'runrules')?.outcome).toBe('skipped')
    expect(rules(report)).toEqual([])
  })

  test('a compose service no entry names is not checked, a core service may restart, memory and a healthcheck satisfy', async () => {
    const compose = COMPOSE.replace(
      '    ports:',
      '    mem_limit: 128m\n    healthcheck: { test: ["CMD", "true"] }\n    ports:',
    ).replace('      - "8080:80"\n', '')
    const core = entry().replace('tier: manual', 'tier: core')
    expect(rules(await sweep(makeRepo({ 'mini-services.yaml': core, 'compose.yml': compose }).name))).toEqual([])
    const other = entry().replace('container: app-cache', 'container: other').replace('name: app-cache', 'name: other')
    expect(rules(await sweep(makeRepo({ 'mini-services.yaml': other, 'compose.yml': COMPOSE }).name))).toEqual([])
  })

  test('a shared-infrastructure image is a finding unless excused', async () => {
    const compose =
      'services:\n  db:\n    image: postgres:18\n    mem_limit: 1g\n    healthcheck: { test: ["CMD", "true"] }\n'
    const services = 'services:\n  - { name: db, repo: x, kind: compose, tier: core, memory_mib: 100 }\n'
    const report = await sweep(makeRepo({ 'mini-services.yaml': services, 'compose.yml': compose }).name)
    expect(rules(report)).toEqual(['runrules:shared-infrastructure:compose.yml'])
    const excused = services.replace(
      'memory_mib: 100',
      'memory_mib: 100, exception: { shared-infrastructure: the one }',
    )
    expect(rules(await sweep(makeRepo({ 'mini-services.yaml': excused, 'compose.yml': compose }).name))).toEqual([])
  })

  test('a plist template no entry names is a finding; a named one is not', async () => {
    const plist = PLIST(
      'com.jkrumm.x-job',
      '  <key>ProgramArguments</key>\n  <array>\n    <string>/usr/local/bin/jobrun</string>\n  </array>\n',
    )
    const none = await sweep(
      makeRepo({ 'mini-services.yaml': entry(), 'deploy/com.jkrumm.x-job.plist.template': plist }).name,
    )
    expect(findings(none, 'runrules')).toMatchObject([
      {
        key: 'runrules:unregistered-job:deploy/com.jkrumm.x-job.plist.template',
        title: 'Hygiene: run rule unregistered-job in deploy/com.jkrumm.x-job.plist.template',
      },
    ])
    const named = await sweep(
      makeRepo({ 'mini-services.yaml': JOB('com.jkrumm.x-job'), 'deploy/com.jkrumm.x-job.plist.template': plist }).name,
    )
    expect(rules(named)).toEqual([])
    // a repo with no services file of its own is registered in the host's file, which a checkout cannot see
    const host = await sweep(
      makeRepo({ 'project.yaml': PROJECT_MINI, 'deploy/com.jkrumm.x-job.plist.template': plist }).name,
    )
    expect(rules(host)).toEqual([])
  })

  test('a job the host registry names is registered for any repo; one neither file names is still a finding', async () => {
    const hostFile = join(base, 'host-services.yaml')
    writeFileSync(hostFile, JOB('com.jkrumm.hermes-backup'))
    const body = '  <key>ProgramArguments</key>\n  <array>\n    <string>/usr/local/bin/jobrun</string>\n  </array>\n'
    const hermes = {
      'mini-services.yaml': entry(),
      'deploy/com.jkrumm.hermes-backup.plist.template': PLIST('com.jkrumm.hermes-backup', body),
    }
    expect(rules(await sweep(makeRepo(hermes).name, { hostServices: hostFile }))).toEqual([])
    expect(rules(await sweep(makeRepo(hermes).name))).toEqual([
      'runrules:unregistered-job:deploy/com.jkrumm.hermes-backup.plist.template',
    ])
    const stray = {
      'mini-services.yaml': entry(),
      'deploy/com.jkrumm.stray.plist.template': PLIST('com.jkrumm.stray', body),
    }
    expect(rules(await sweep(makeRepo(stray).name, { hostServices: hostFile }))).toEqual([
      'runrules:unregistered-job:deploy/com.jkrumm.stray.plist.template',
    ])
    // a host registry that cannot be read, or does not parse, is a failed probe, not an empty registry that finds every job unregistered
    const unread = await sweep(makeRepo(hermes).name, { hostServices: join(base, 'no-such-services.yaml') })
    expect(run(unread, 'runrules')?.outcome).toBe('failed')
    writeFileSync(join(base, 'broken-services.yaml'), 'services:\n  - { name: x, label: \n')
    const broken = await sweep(makeRepo(hermes).name, { hostServices: join(base, 'broken-services.yaml') })
    expect(run(broken, 'runrules')?.outcome).toBe('failed')
  })

  test('a KeepAlive job whose program is a shell loop is a finding; a server or a schedule is not', async () => {
    const loop = PLIST(
      'com.jkrumm.x-poll',
      '  <key>ProgramArguments</key>\n  <array>\n    <string>/bin/sh</string>\n    <string>-c</string>\n    <string>while true; do check; sleep 30; done</string>\n  </array>\n  <key>KeepAlive</key>\n  <true/>\n',
    )
    const server = PLIST(
      'com.jkrumm.x-srv',
      '  <key>ProgramArguments</key>\n  <array>\n    <string>/usr/local/bin/bun</string>\n    <string>server.ts</string>\n  </array>\n  <key>KeepAlive</key>\n  <true/>\n',
    )
    const scheduled = loop.replace(
      '<key>KeepAlive</key>\n  <true/>',
      '<key>StartInterval</key>\n  <integer>60</integer>',
    )
    const services = `services:\n  - { name: a, repo: x, kind: launchd, tier: core, label: com.jkrumm.x-poll, memory_mib: 50 }\n  - { name: b, repo: x, kind: launchd, tier: core, label: com.jkrumm.x-srv, memory_mib: 50 }\n`
    const report = await sweep(
      makeRepo({
        'project.yaml': PROJECT_MINI,
        'mini-services.yaml': services,
        'l/poll.plist': loop,
        'l/srv.plist': server,
        'l/sched.plist': scheduled,
      }).name,
    )
    expect(rules(report).filter((key) => key.includes('keepalive-poll'))).toEqual([
      'runrules:keepalive-poll:l/poll.plist',
    ])
    expect(findings(report, 'runrules').find((f) => f.key.includes('keepalive-poll'))?.lines[0]).toStartWith(
      'l/poll.plist:10:',
    )
    // without a services file the loop is still a finding
    const bare = await sweep(makeRepo({ 'project.yaml': PROJECT_MINI, 'l/poll.plist': loop }).name)
    expect(rules(bare)).toEqual(['runrules:keepalive-poll:l/poll.plist'])
    const debt = services.replace(
      'label: com.jkrumm.x-poll',
      'label: com.jkrumm.x-poll, debt: { keepalive-poll: plan }',
    )
    expect(rules(await sweep(makeRepo({ 'mini-services.yaml': debt, 'l/poll.plist': loop }).name))).toEqual([])
  })

  test('a services entry with no memory budget is a finding, a static site or a oneshot is not', async () => {
    const services = [
      'services:',
      '  - { name: a, repo: x, kind: launchd, tier: core, label: com.jkrumm.a }',
      '  - { name: b, repo: x, kind: static, tier: core }',
      '  - { name: c, repo: x, kind: launchd, tier: core, oneshot: true, memory_mib: 0 }',
      '  - { name: d, repo: x, kind: launchd, tier: core, memory_mib: 0, debt: { no-budget: plan } }',
      '',
    ].join('\n')
    const report = await sweep(makeRepo({ 'mini-services.yaml': services }).name)
    expect(findings(report, 'runrules')).toMatchObject([
      {
        key: 'runrules:no-budget:mini-services.yaml',
        lines: ['mini-services.yaml:2: a: no memory_mib (set 1.5 times the footprint after an hour of use)'],
      },
    ])
  })

  test('published ports: only a loopback host is closed', () => {
    expect(publishedHost('127.0.0.1:80:80')).toBe('127.0.0.1')
    expect(publishedHost('[::1]:80:80')).toBe('::1')
    expect(publishedHost('8080:80/tcp')).toBe('')
    expect(publishedHost(8080)).toBe('')
    expect(publishedHost('0.0.0.0:80:80')).toBe('0.0.0.0')
    expect(publishedHost(['$', '{BIND:-127.0.0.1}:80:80'].join(''))).toBeNull()
    expect(publishedHost({ target: 80, published: 8080 })).toBe('')
    expect(publishedHost({ target: 80, published: 8080, host_ip: '127.0.0.1' })).toBe('127.0.0.1')
    expect(publishedHost({ target: 80 })).toBeUndefined()
  })
})

describe('stale and slop candidates', () => {
  test('stale: old doc, 20 code commits since; slop: a doc with 15 lines edited lately', async () => {
    const old = '2020-01-01T00:00:00Z'
    const { name, work } = makeRepo({ 'README.md': 'old\n', 'code.ts': '0' })
    git(work, ['commit', '-q', '--amend', '--no-edit', '--date', old], { GIT_COMMITTER_DATE: old })
    for (let i = 1; i <= 20; i++) commit(work, { 'code.ts': `${i}` }, `c${i}`, old)
    commit(work, { 'docs/notes.md': Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') })
    commit(work, { 'docs/research/r.md': Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') })
    push(work)
    const report = await sweep(name)
    expect(report.stale).toEqual([{ path: 'README.md', why: 'last edited 2020-01-01; 20 commits to code since' }])
    expect(report.slop).toEqual([{ path: 'docs/notes.md', why: 'edited 0 days ago; 20 lines' }])
  })
})

describe('pages beyond the Markdown documents', () => {
  const old = '2020-01-01T00:00:00Z'
  const aged = () => {
    const repo = makeRepo(
      { 'README.md': 'old\n', 'llms.txt': 'old\n', 'docs/llms-full.txt': 'old\n', 'src/facts.ts': 'old\n' },
      old,
    )
    for (let i = 1; i <= 20; i++) commit(repo.work, { 'code.ts': `${i}` }, `c${i}`, old)
    push(repo.work)
    return repo
  }
  const paths = (report: SweepReport) => report.stale.map((c) => c.path).sort()

  test('an llms.txt and an llms-full.txt join without a declaration, a page only when a glob matches it', async () => {
    const { name } = aged()
    expect(paths(await sweep(name))).toEqual(['README.md', 'docs/llms-full.txt', 'llms.txt'])
    const report = await sweep(name, { pages: [{ glob: 'src/*.ts', against: 'other' }] })
    expect(paths(report)).toEqual(['README.md', 'docs/llms-full.txt', 'llms.txt', 'src/facts.ts'])
    expect(report.stale.find((c) => c.path === 'src/facts.ts')).toMatchObject({
      why: 'last edited 2020-01-01; 20 commits to code since',
      against: 'other',
    })
  })

  test('a page edited lately is read for filler', async () => {
    const { name, work } = makeRepo({ 'code.ts': '0' })
    commit(work, { 'site/index.html': Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') })
    push(work)
    expect((await sweep(name, { pages: [{ glob: 'site/**' }] })).slop).toEqual([
      { path: 'site/index.html', why: 'edited 0 days ago; 20 lines' },
    ])
  })

  test("another project's tracked files are exported into the checkout as plain files, no link among them", async () => {
    const own = makeRepo({ 'README.md': 'x\n' })
    const other = makeRepo({ 'src/code.ts': 'export const port = 1\n' })
    symlinkSync('/etc/hosts', join(other.work, 'out'))
    git(other.work, ['add', '-A'])
    git(other.work, ['commit', '-q', '-m', 'link'])
    push(other.work)
    const c = checker()
    const result = await c.withCheckout(own.name, null, async (checkout) => {
      const exported = await c.exportTree(checkout, other.name, 'against-other')
      const again = await c.exportTree(checkout, other.name, 'against-other')
      return {
        exported: exported.ok,
        again: again.ok,
        code: readFileSync(join(checkout.path, 'against-other/src/code.ts'), 'utf8'),
        link: readdirSync(join(checkout.path, 'against-other')),
        leftover: existsSync(`${checkout.path}-against-other.tar`),
      }
    })
    if (!result.ok) throw new Error(result.error.detail)
    expect(result.value).toEqual({
      exported: true,
      again: false,
      code: 'export const port = 1\n',
      link: ['src'],
      leftover: false,
    })
  })

  test('a claim about another project says where its code is, and is not asked about without it; the export is no candidate', () => {
    const report = {
      stale: [
        { path: 'src/facts.ts', why: 'old', against: 'other' },
        { path: 'README.md', why: 'old' },
      ],
      slop: [],
    }
    expect(withClaims(report, new Set(['other'])).stale).toEqual([
      { path: 'src/facts.ts', why: 'old; claims about other: its code is under against-other/' },
      { path: 'README.md', why: 'old' },
    ])
    expect(withClaims(report, new Set()).stale).toEqual([{ path: 'README.md', why: 'old' }])
    // with no page declared the request is what it was: path and why alone
    expect(requestOf({ repo: 'a', cwd: '/c', ref: 'abcdef1', report, max: 5 })?.stale).toEqual([
      { path: 'src/facts.ts', why: 'old' },
      { path: 'README.md', why: 'old' },
    ])
  })

  test('a finding on an llms.txt says to regenerate it, never to rewrite it', () => {
    const of = (path: string) =>
      judgmentSection(
        { kind: 'stale', path, title: 't', evidence: 'e', fix: 'name the new flag' },
        { repo: 'a', ref: 'abcdef1234' },
      ).lines
    expect(of('docs/llms.txt')).toContain(
      "Fix: regenerate it with the repo's generator; where none exists, edit the false claim only, never rewrite the file",
    )
    expect(of('docs/llms.txt')).toContain('To fix: name the new flag')
    expect(of('docs/a.md')).toContain('Fix: name the new flag')
  })
})
