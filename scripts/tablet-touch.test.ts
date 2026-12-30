import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const script = join(import.meta.dir, 'tablet-touch.sh')
let dir = ''
let repo = ''

const git = (...args: string[]) => {
  const done = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo })
  if (done.exitCode !== 0) throw new Error(done.stderr.toString())
}

const put = (file: string, text: string) => {
  mkdirSync(join(repo, file, '..'), { recursive: true })
  writeFileSync(join(repo, file), text)
}

/** Runs the script with a fake make that records its call, prints `says` and exits `code`. */
function run(code = 0, says = '', env: Record<string, string> = {}) {
  const make = join(dir, 'make')
  writeFileSync(make, `#!/bin/sh\necho "$@" >>'${dir}/calls'\necho '${says}'\nexit ${code}\n`)
  chmodSync(make, 0o755)
  const { CI: _, ...own } = process.env
  const done = Bun.spawnSync(['bash', script, make], { cwd: repo, env: { ...own, ...env } })
  return { exit: done.exitCode, out: done.stdout.toString() }
}

const calls = () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : [])

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'tablet-touch-'))
  repo = join(dir, 'repo')
  mkdirSync(repo)
  git('init', '-q')
  put('package.json', '{\n  "basalt-ui": "1.0.0"\n}\n')
  put('apps/console/src/page.ts', 'one\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  git('update-ref', 'refs/remotes/origin/master', 'HEAD')
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('tablet-touch.sh', () => {
  test('a change elsewhere runs nothing', () => {
    put('docs/a.md', 'text\n')
    expect(run()).toEqual({ exit: 0, out: '' })
    expect(calls()).toEqual([])
  })

  test('a Console change runs once per tree and a red one only reports', () => {
    put('apps/console/src/page.ts', 'two\n')
    const red = run(2, '  1 failed')
    expect(red.exit).toBe(0)
    expect(red.out).toContain('RED')
    expect(run(0).out).toContain('already run on this tree')
    expect(calls()).toEqual([
      '--no-print-directory e2e E2E_FILES=phone-fit-tablet-lying phone-fit-tablet-standing E2E_TEST=every control of the places that stay',
    ])
  })

  test('a run with no verdict is asked again', () => {
    put('apps/console/src/page.ts', 'three\n')
    const before = calls().length
    expect(run(2, 'e2e-files] Error 137').out).toContain('not judged')
    expect(run(0).out).toContain('every control is 44 px')
    expect(calls().length).toBe(before + 2)
  })

  test('a new basalt-ui version counts, and CI runs its own', () => {
    git('checkout', '-q', 'apps/console/src/page.ts')
    put('package.json', '{\n  "basalt-ui": "1.1.0"\n}\n')
    const before = calls().length
    expect(run(0, '', { CI: '1' }).out).toBe('')
    run(0)
    expect(calls().length).toBe(before + 1)
  })
})
