// scans: project.yaml Makefile
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const PLAIN =
  'factory slot run --name "software-factory unit-changed" -- make --no-print-directory test-unit-changed-run'

let dir = ''

beforeEach(async () => {
  dir = await mkdtemp('/tmp/factory-unit-changed-words-')
  await writeFile(join(dir, 'factory'), '#!/bin/bash\nexit 0\n')
  await chmod(join(dir, 'factory'), 0o755)
})

afterEach(() => rm(dir, { recursive: true, force: true }))

/**
 * The recipe line of `make -n test-unit-changed` as a lead runs it: a stub `factory` first on PATH, and none of the
 * inherited MAKEFLAGS, CHECK_FAST_ALL, UNIT_BAIL or CI. Only `env` and the make arguments name what the caller sets.
 */
async function slotCommand(args: string[] = [], env: Record<string, string> = {}): Promise<string> {
  // empty: a worktree with a green check-fast of its own would name its tree (scripts/unit-since.sh)
  const inherited = {
    HOME: process.env.HOME ?? '',
    PATH: `${dir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    UNIT_SINCE: '',
  }
  const proc = Bun.spawn(['make', '-n', 'test-unit-changed', ...args], {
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
  const line = out.split('\n').find((text) => text.includes('test-unit-changed-run')) ?? ''
  return line.trim().replace(/\s+/g, ' ')
}

describe('a direct make test-unit-changed takes the unit-changed slot and hands over its variables', () => {
  test('unset: the slot command names no variable', async () => {
    expect(await slotCommand()).toBe(PLAIN)
  })

  test('UNIT_BAIL= on the command line is named, so a step host lists every failure', async () => {
    expect(await slotCommand(['UNIT_BAIL='])).toBe(`${PLAIN} 'UNIT_BAIL='`)
  })

  test('CHECK_FAST_ALL=1 on the command line is named', async () => {
    expect(await slotCommand(['CHECK_FAST_ALL=1'])).toBe(`${PLAIN} 'CHECK_FAST_ALL=1'`)
  })

  test('UNIT_BAIL set in the environment is named as it was set', async () => {
    expect(await slotCommand([], { UNIT_BAIL: '' })).toBe(`${PLAIN} 'UNIT_BAIL='`)
  })
})

describe('project.yaml declares the unit-changed step remote, with the variables it reads', () => {
  test('steps.unit-changed runs the run target, remote, with the three vars', async () => {
    const text = await readFile(join(ROOT, 'project.yaml'), 'utf8')
    expect(Bun.YAML.parse(text)).toMatchObject({
      steps: {
        'unit-changed': {
          make: 'test-unit-changed-run',
          remote: true,
          vars: ['CHECK_FAST_ALL', 'UNIT_BAIL', 'UNIT_SINCE', 'TEST_TIMEOUT_MS'],
        },
      },
    })
  })

  test('steps.shot stays at home: its pictures are written into the tree', async () => {
    const text = await readFile(join(ROOT, 'project.yaml'), 'utf8')
    expect(Bun.YAML.parse(text)).toMatchObject({ steps: { shot: { make: 'shot', where: 'mini' } } })
  })
})
