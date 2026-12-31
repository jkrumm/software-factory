import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')

let dir = ''
let log = ''

beforeEach(async () => {
  dir = await mkdtemp('/tmp/factory-check-words-')
  log = join(dir, 'calls.log')
  // a stub factory records each slot it is asked for and answers green, red for the step named in RED_STEP
  await writeFile(
    join(dir, 'factory'),
    `#!/bin/bash\nprintf '%s\\n' "$*" >> "$LOG_FILE"\n[ -z "$RED_STEP" ] || [ "$4" != "software-factory $RED_STEP" ]\n`,
  )
  // the static checks before the suites need the whole tree and its history (CI's unit job has neither): the make that
  // `check` calls answers them green and runs every other target itself
  await writeFile(join(dir, 'submake'), '#!/bin/bash\n[[ " $* " == *" check-static "* ]] && exit 0\nexec make "$@"\n')
  for (const stub of ['factory', 'submake']) await chmod(join(dir, stub), 0o755)
})

afterEach(() => rm(dir, { recursive: true, force: true }))

async function check(args: string[] = [], env: Record<string, string> = {}): Promise<number> {
  const proc = Bun.spawn(['make', '--no-print-directory', 'check', `MAKE=${join(dir, 'submake')}`, ...args], {
    cwd: ROOT,
    env: { HOME: process.env.HOME ?? '', PATH: `${dir}:${process.env.PATH ?? '/usr/bin:/bin'}`, LOG_FILE: log, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return proc.exited
}

const calls = async (): Promise<string[]> => (await readFile(log, 'utf8')).trim().split('\n')

const slot = (step: string, words: string) =>
  expect.stringMatching(new RegExp(`^slot run --name software-factory ${step} -- \\S+ --no-print-directory ${words}$`))

describe('make check outside CI asks for one slot per suite and none of its own', () => {
  test('the slots are unit, scenarios and e2e, in that order', async () => {
    expect(await check()).toBe(0)
    expect(await calls()).toEqual([
      slot('unit', 'test-unit FACTORY_SLOT_ACTIVE=1 UNIT_BAIL=--bail'),
      slot('scenarios', 'test-scenarios FACTORY_SLOT_ACTIVE=1 UNIT_BAIL=--bail'),
      slot('e2e', 'e2e FACTORY_SLOT_ACTIVE=1 E2E_SHARD= E2E_FILES='),
    ])
  })

  test('UNIT_BAIL= on the command line reaches the unit tests and the scenarios', async () => {
    expect(await check(['UNIT_BAIL='])).toBe(0)
    expect((await calls()).slice(0, 2)).toEqual([
      slot('unit', 'test-unit FACTORY_SLOT_ACTIVE=1 UNIT_BAIL='),
      slot('scenarios', 'test-scenarios FACTORY_SLOT_ACTIVE=1 UNIT_BAIL='),
    ])
  })

  test('a red suite ends make check red', async () => {
    for (const step of ['unit', 'scenarios', 'e2e']) {
      await rm(log, { force: true })
      expect(await check([], { RED_STEP: step })).not.toBe(0)
      expect((await calls()).at(-1)).toContain(`software-factory ${step} --`)
    }
  })
})
