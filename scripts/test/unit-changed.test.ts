// scans: scripts/unit-changed.sh scripts/unit-since.sh
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const SCRIPT = join(import.meta.dir, '..', 'unit-changed.sh')
const SINCE = join(import.meta.dir, '..', 'unit-since.sh')

let repo = ''

beforeEach(async () => {
  repo = await mkdtemp('/tmp/factory-unit-changed-')
  for (const args of [
    ['init', '-q'],
    ['config', 'user.email', 't@example.com'],
    ['config', 'user.name', 't'],
  ])
    Bun.spawnSync(['git', ...args], { cwd: repo })
  await put('apps/lib/dep.ts', 'export const dep = 1\n')
  await put(
    'apps/lib/a.test.ts',
    "import { test, expect } from 'bun:test'\nimport { dep } from './dep.ts'\ntest('a', () => expect(dep).toBe(1))\n",
  )
  Bun.spawnSync(['git', 'add', '.'], { cwd: repo })
  Bun.spawnSync(['git', 'commit', '-q', '-m', 'base'], { cwd: repo })
})

afterEach(() => rm(repo, { recursive: true, force: true }))

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(repo, path)), { recursive: true })
  await writeFile(join(repo, path), text)
}

/** Runs the script in the scratch repo against its first commit, as a lead's check-fast does. */
async function run(flags: string[] = ['--bail'], since = '', base = 'HEAD'): Promise<{ code: number; out: string }> {
  return bash([SCRIPT, base, ...flags], { FACTORY_JUNIT_DIR: '', UNIT_SINCE: since })
}

async function bash(args: string[], env: Record<string, string>): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(['bash', ...args], {
    cwd: repo,
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out: out + err }
}

describe('unit-changed.sh', () => {
  test('a failing test file the branch added runs first and stops the run before the rest', async () => {
    await put('apps/lib/dep.ts', 'export const dep = 2\n') // makes a.test.ts affected: it would fail too
    await put('apps/lib/own.test.ts', "import { test, expect } from 'bun:test'\ntest('own', () => expect(1).toBe(2))\n")
    const { code, out } = await run()
    expect(code).not.toBe(0)
    expect(out).toContain('the branch itself changed (1 files)')
    expect(out).toContain('own.test.ts')
    expect(out).not.toContain('a.test.ts')
  })

  test('a test that names the tree it scans runs when a file under it changed or was added, and not otherwise', async () => {
    await put(
      'apps/lib/scan.test.ts',
      "// scans: apps/app/src/\nimport { test, expect } from 'bun:test'\ntest('scan', () => expect(1).toBe(2))\n",
    )
    Bun.spawnSync(['git', 'add', '.'], { cwd: repo })
    Bun.spawnSync(['git', 'commit', '-q', '-m', 'scanner'], { cwd: repo })
    await put('apps/lib/dep.ts', 'export const dep = 1 // edited\n')
    expect((await run()).code).toBe(0)
    await put('apps/app/src/new.ts', 'export {}\n') // untracked
    const { code, out } = await run()
    expect(code).not.toBe(0)
    expect(out).toContain('(fail) scan')
  })

  test('a heavy test is left to CI unless a path of its list changed, and an edited one runs', async () => {
    const heavy =
      "// heavy: apps/lib/heavy.paths\nimport { test, expect } from 'bun:test'\nimport { dep } from './dep.ts'\ntest('heavy', () => expect(dep).toBe(0))\n"
    await put('apps/lib/heavy.test.ts', heavy)
    await put('apps/lib/heavy.paths', 'apps/land/*.ts\n')
    Bun.spawnSync(['git', 'add', '.'], { cwd: repo })
    Bun.spawnSync(['git', 'commit', '-q', '-m', 'heavy'], { cwd: repo })
    await put('apps/lib/dep.ts', 'export const dep = 1 // edited\n')
    const left = await run()
    expect(left.code).toBe(0)
    expect(left.out).toContain('1 heavy test files are left to CI')
    expect(left.out).toContain('Ran 1 test across 1 file') // a.test.ts still runs
    await put('apps/land/new.ts', 'export {}\n') // untracked, on the list
    expect((await run()).out).toContain('(fail) heavy')
    await rm(join(repo, 'apps/land/new.ts'))
    await put('apps/lib/heavy.test.ts', `${heavy}// edited\n`)
    expect((await run()).out).toContain('(fail) heavy')
  })

  test('a heavy test whose list does not exist stops the run', async () => {
    await put(
      'apps/lib/heavy.test.ts',
      "// heavy: apps/lib/none.paths\nimport { test } from 'bun:test'\ntest('heavy', () => {})\n",
    )
    Bun.spawnSync(['git', 'add', '.'], { cwd: repo })
    Bun.spawnSync(['git', 'commit', '-q', '-m', 'heavy'], { cwd: repo })
    await put('apps/lib/dep.ts', 'export const dep = 1 // edited\n')
    const { code, out } = await run()
    expect(code).toBe(2)
    expect(out).toContain('which does not exist')
  })

  test('green: the branch’s own file runs first, then the dependents, each file once', async () => {
    await put('apps/lib/dep.ts', 'export const dep = 1 // edited\n')
    await put('apps/lib/own.test.ts', "import { test, expect } from 'bun:test'\ntest('own', () => expect(1).toBe(1))\n")
    const { code, out } = await run()
    expect(code).toBe(0)
    expect(out).toContain('the branch itself changed (1 files)')
    expect(out.match(/Ran 1 test across 1 file/g)?.length).toBe(2) // own.test.ts, then a.test.ts: not own.test.ts again
  })

  test('without --bail a failing own file does not hide the failures of the rest, and the run stays red', async () => {
    await put('apps/lib/dep.ts', 'export const dep = 2\n') // a.test.ts fails too
    await put('apps/lib/own.test.ts', "import { test, expect } from 'bun:test'\ntest('own', () => expect(1).toBe(2))\n")
    const { code, out } = await run([])
    expect(code).not.toBe(0)
    expect(out).toContain('(fail) own')
    expect(out).toContain('(fail) a')
  })

  test('a changed .test.tsx file goes first like a .test.ts one', async () => {
    await put('apps/lib/dep.ts', 'export const dep = 2\n')
    await put(
      'apps/lib/own.test.tsx',
      "import { test, expect } from 'bun:test'\ntest('own', () => expect(1).toBe(2))\n",
    )
    const { code, out } = await run()
    expect(code).not.toBe(0)
    expect(out).toContain('the branch itself changed (1 files)')
    expect(out).not.toContain('(fail) a')
  })

  test('without --bail a failing own file keeps the run red when the rest is green', async () => {
    await put('apps/lib/own.test.ts', "import { test, expect } from 'bun:test'\ntest('own', () => expect(1).toBe(2))\n")
    const { code, out } = await run([])
    expect(code).not.toBe(0)
    expect(out).toContain('(fail) own')
  })

  test('a changed .spec.ts file goes first like a .test.ts one', async () => {
    await put('apps/lib/dep.ts', 'export const dep = 2\n')
    await put('apps/lib/own.spec.ts', "import { test, expect } from 'bun:test'\ntest('own', () => expect(1).toBe(2))\n")
    const { code, out } = await run()
    expect(code).not.toBe(0)
    expect(out).toContain('the branch itself changed (1 files)')
    expect(out).not.toContain('(fail) a')
  })

  test('no changed test file: only the affected set runs', async () => {
    await put('apps/lib/dep.ts', 'export const dep = 1 // edited\n')
    const { code, out } = await run()
    expect(code).toBe(0)
    expect(out).not.toContain('the branch itself changed')
    expect(out.match(/Ran 1 test across 1 file/g)?.length).toBe(1)
  })
})

describe('unit-since.sh: only what changed since the last green check-fast', () => {
  const git = (...args: string[]) =>
    Bun.spawnSync(['git', ...args], { cwd: repo })
      .stdout.toString()
      .trim()
  // not CI's: the script stores and reads nothing there, and these tests run in CI
  const since = async (verb: string, env: Record<string, string> = {}) => {
    const { code, out } = await bash([SINCE, verb], { CI: '', UNIT_SHARD: '', ...env })
    expect({ code, verb }).toEqual({ code: 0, verb })
    return out.trim()
  }
  const green = async () => {
    await since('take')
    await since('keep')
  }

  beforeEach(async () => {
    git('update-ref', 'refs/remotes/origin/master', 'HEAD')
    await put('apps/lib/other.ts', 'export const other = 1\n')
    await put(
      'apps/lib/b.test.ts',
      "import { test, expect } from 'bun:test'\nimport { other } from './other.ts'\ntest('b', () => expect(other).toBe(1))\n",
    )
    git('add', '.')
    git('commit', '-q', '-m', 'the branch')
  })

  test('after a green run, an edit of one file runs only its tests, not all the branch changed', async () => {
    await put('apps/lib/c.test.ts', "import { test, expect } from 'bun:test'\ntest('c', () => expect(1).toBe(1))\n")
    git('add', '.')
    git('commit', '-q', '-m', 'a second test of the branch')
    await green()
    await put('apps/lib/other.ts', 'export const other = 1 // edited\n')
    const stored = await since('read')
    expect(stored).not.toBe('')
    const whole = await run(['--bail'], '', 'origin/master')
    expect(whole.out).toContain('the branch itself changed (2 files)')
    const { code, out } = await run(['--bail'], stored, 'origin/master')
    expect(code).toBe(0)
    expect(out).toContain('the tree the last green check-fast')
    expect(out).not.toContain('the branch itself changed')
    expect(out.match(/Ran 1 test across 1 file/g)?.length).toBe(1)
  })

  test('a tree edited between take and keep is not stored', async () => {
    await green()
    const before = await since('read')
    await put('apps/lib/other.ts', 'export const other = 2\n')
    await since('take')
    await put('apps/lib/other.ts', 'export const other = 1\n') // the edit is taken back while the run waits
    await since('keep')
    expect(await since('read')).toBe(before)
  })

  test('the real index and the worktree stay as they were', async () => {
    await put('apps/lib/new.ts', 'export {}\n')
    const before = git('status', '--porcelain')
    await green()
    expect(git('status', '--porcelain')).toBe(before)
  })

  test('a run that never reached keep, as a red one does not, stores nothing', async () => {
    await since('take')
    expect(await since('read')).toBe('')
  })

  test('a run that left the unit tests out stores nothing', async () => {
    await since('take')
    await since('keep', { UNIT_SHARD: 'none' })
    expect(await since('read')).toBe('')
  })

  test('CI stores and reads nothing', async () => {
    await since('take', { CI: '1' })
    await since('keep', { CI: '1' })
    expect(await since('read')).toBe('')
    await green()
    expect(await since('read', { CI: '1' })).toBe('')
  })

  test('after a rebase onto a new merge base the whole branch runs', async () => {
    await green()
    git('update-ref', 'refs/remotes/origin/master', 'HEAD')
    expect(await since('read')).toBe('')
  })

  test('an object this repository does not hold falls back to the merge base', async () => {
    const { code, out } = await run(['--bail'], '0123456789012345678901234567890123456789')
    expect(code).toBe(0)
    expect(out).toContain('is no commit here')
  })
})
