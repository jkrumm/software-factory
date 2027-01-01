// scans: Makefile project.yaml
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const SLOT = 'factory slot run --name "software-factory check-fast" --'
const PLAIN = `${SLOT} make --no-print-directory check-fast-steps`

let dir = ''

beforeEach(async () => {
  dir = await mkdtemp('/tmp/factory-check-fast-words-')
  await writeFile(join(dir, 'factory'), '#!/bin/bash\nexit 0\n')
  await chmod(join(dir, 'factory'), 0o755)
})

afterEach(() => rm(dir, { recursive: true, force: true }))

/**
 * The slot command line of `make -n check-fast`, run as a lead runs it: a stub `factory` first on PATH, and without the
 * inherited MAKEFLAGS, CHECK_FAST_ALL, UNIT_BAIL or CI. Only `env` names what the caller sets. UNIT_SINCE is set empty: a
 * worktree with a green run of its own would name its tree (scripts/unit-since.sh).
 */
async function slotLine(env: Record<string, string> = {}): Promise<string> {
  const out = await dryRun(env)
  return out.split('\n').find((text) => text.includes('check-fast-steps')) ?? ''
}

async function dryRun(env: Record<string, string>): Promise<string> {
  const inherited = {
    HOME: process.env.HOME ?? '',
    PATH: `${dir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    UNIT_SINCE: '',
  }
  const proc = Bun.spawn(['make', '-n', 'check-fast'], {
    cwd: ROOT,
    env: { ...inherited, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  expect({ code, err }).toEqual({ code: 0, err: '' })
  return out
}

async function slotCommand(env: Record<string, string> = {}): Promise<string> {
  return (await slotLine(env)).trim().replace(/\s+/g, ' ')
}

/** The words the shell hands the slot's make: the command line's text after the target, read back by sh. */
async function wordsOf(env: Record<string, string>): Promise<string[]> {
  const line = await slotLine(env)
  const words = line.slice(line.indexOf('check-fast-steps') + 'check-fast-steps'.length)
  const proc = Bun.spawn(['sh', '-c', `for a; do printf '%s\\n' "$a"; done`, 'sh', ...(await shWords(words))], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const out = await new Response(proc.stdout).text()
  return out.split('\n').filter((word) => word !== '')
}

/** Splits the command's tail with the shell itself, so the test reads what the recipe really passes. */
async function shWords(tail: string): Promise<string[]> {
  const proc = Bun.spawn(['sh', '-c', `printf '%s\\0' ${tail}`], { stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  return out.split('\0').filter((word) => word !== '')
}

describe('check-fast hands its variables to the slot command', () => {
  test('unset: the command stays as it was', async () => {
    expect(await slotCommand()).toBe(PLAIN)
  })

  test('CHECK_FAST_ALL=1 is named on the command line', async () => {
    expect(await slotCommand({ CHECK_FAST_ALL: '1' })).toBe(`${PLAIN} 'CHECK_FAST_ALL=1'`)
  })

  test('an empty UNIT_BAIL is named, so the step host lists every failure', async () => {
    expect(await slotCommand({ UNIT_BAIL: '' })).toBe(`${PLAIN} 'UNIT_BAIL='`)
  })

  test('both together, in the order CHECK_FAST_ALL then UNIT_BAIL', async () => {
    expect(await slotCommand({ CHECK_FAST_ALL: '1', UNIT_BAIL: '' })).toBe(`${PLAIN} 'CHECK_FAST_ALL=1' 'UNIT_BAIL='`)
  })

  test('a UNIT_BAIL value is named as it was set', async () => {
    expect(await slotCommand({ UNIT_BAIL: '--bail=1' })).toBe(`${PLAIN} 'UNIT_BAIL=--bail=1'`)
  })

  test('a UNIT_SINCE is named, so the step host reads its changes against it too', async () => {
    expect(await slotCommand({ UNIT_SINCE: 'abc123' })).toBe(`${PLAIN} 'UNIT_SINCE=abc123'`)
  })

  // make reaches the line after the slot only when the slot ended green: a red run stores nothing
  test('the tree is taken before the slot and kept after it, on lines of their own', async () => {
    const lines = (await dryRun({})).split('\n').map((line) => line.trim())
    const at = (part: string) => lines.findIndex((line) => line.includes(part))
    expect(lines).toContain('bash scripts/unit-since.sh take')
    expect(lines).toContain('bash scripts/unit-since.sh keep')
    expect(at('unit-since.sh take')).toBeLessThan(at('check-fast-steps'))
    expect(at('unit-since.sh keep')).toBeGreaterThan(at('check-fast-steps'))
  })

  test('the Makefile default --bail is not named when nothing sets it', async () => {
    expect(await slotCommand({ CHECK_FAST_ALL: '' })).toBe(PLAIN)
  })

  test('a UNIT_BAIL of several words reaches the slot as one word', async () => {
    expect(await wordsOf({ UNIT_BAIL: '--bail --parallel=2' })).toEqual(['UNIT_BAIL=--bail --parallel=2'])
  })

  test('quotes, spaces and backticks in a value reach the slot unchanged', async () => {
    const value = '--grep a b\'s "c" `y`'
    expect(await wordsOf({ UNIT_BAIL: value })).toEqual([`UNIT_BAIL=${value}`])
  })
})

describe('project.yaml hands the check-fast variables to the step', () => {
  test('steps.check-fast declares them in vars', async () => {
    const text = await readFile(join(ROOT, 'project.yaml'), 'utf8')
    expect(text).toMatch(
      /^ {2}check-fast: \{[^}]*remote: true, vars: \[CHECK_FAST_ALL, UNIT_BAIL, UNIT_SINCE, TEST_TIMEOUT_MS\]/m,
    )
  })
})
