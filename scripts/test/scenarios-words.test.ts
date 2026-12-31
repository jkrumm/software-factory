import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')

let dir = ''
let log = ''

beforeEach(async () => {
  dir = await mkdtemp('/tmp/factory-scenarios-words-')
  log = join(dir, 'calls.log')
  // a stub factory that records its arguments and answers green, so no slot runs a suite
  await writeFile(join(dir, 'factory'), `#!/bin/bash\nprintf '%s\\n' "$*" >> "$LOG_FILE"\nexit 0\n`)
  // a stub bun records what the scenario script asks of it, and lists no file to run
  await writeFile(join(dir, 'bun'), `#!/bin/bash\nprintf 'bun %s\\n' "$*" >> "$LOG_FILE"\nexit 0\n`)
  await chmod(join(dir, 'factory'), 0o755)
  await chmod(join(dir, 'bun'), 0o755)
})

afterEach(() => rm(dir, { recursive: true, force: true }))

async function makeTarget(args: string[], env: Record<string, string> = {}): Promise<number> {
  const proc = Bun.spawn(['make', '--no-print-directory', ...args], {
    cwd: ROOT,
    env: { HOME: process.env.HOME ?? '', PATH: `${dir}:${process.env.PATH ?? '/usr/bin:/bin'}`, LOG_FILE: log, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return proc.exited
}

async function calls(): Promise<string[]> {
  if (!(await Bun.file(log).exists())) return []
  return (await readFile(log, 'utf8')).trim().split('\n')
}

describe('make test-scenarios takes the slot scenarios outside CI and a held slot', () => {
  test('with a shard, one slot run named scenarios hands the shard and the bail word to the make inside it', async () => {
    expect(await makeTarget(['test-scenarios', 'SHARD=1/3'])).toBe(0)
    const lines = await calls()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(
      /^slot run --name software-factory scenarios -- \S+ --no-print-directory test-scenarios FACTORY_SLOT_ACTIVE=1 SHARD=1\/3 UNIT_BAIL=--bail$/,
    )
  })

  test('without a shard, the slot run names no SHARD', async () => {
    expect(await makeTarget(['test-scenarios'])).toBe(0)
    expect(await calls()).toEqual([
      expect.stringMatching(
        /^slot run --name software-factory scenarios -- \S+ --no-print-directory test-scenarios FACTORY_SLOT_ACTIVE=1 UNIT_BAIL=--bail$/,
      ),
    ])
  })

  test('UNIT_BAIL= on the command line reaches the slot as an empty word, so the run lists every failure', async () => {
    expect(await makeTarget(['test-scenarios', 'SHARD=1/3', 'UNIT_BAIL='])).toBe(0)
    expect(await calls()).toEqual([expect.stringMatching(/ UNIT_BAIL=$/)])
  })

  test('in CI there is no slot: the script runs here', async () => {
    expect(await makeTarget(['test-scenarios', 'SHARD=1/3'], { CI: '1' })).toBe(0)
    const lines = await calls()
    expect(lines.some((line) => line.startsWith('slot run'))).toBe(false)
    expect(lines).toContain('bun scripts/shard.ts scenarios 1/3')
  })

  test('inside a held slot there is no second slot: the script runs here', async () => {
    expect(await makeTarget(['test-scenarios', 'SHARD=1/3'], { FACTORY_SLOT_ACTIVE: '1' })).toBe(0)
    const lines = await calls()
    expect(lines.some((line) => line.startsWith('slot run'))).toBe(false)
    expect(lines).toContain('bun scripts/shard.ts scenarios 1/3')
  })
})
