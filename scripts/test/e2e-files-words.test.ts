import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')

let dir = ''
let log = ''

beforeEach(async () => {
  dir = await mkdtemp('/tmp/factory-e2e-files-words-')
  log = join(dir, 'factory.log')
  // a stub factory that records its arguments and answers green, so no Playwright run starts
  await writeFile(join(dir, 'factory'), `#!/bin/bash\nprintf '%s\\n' "$*" >> "$LOG_FILE"\nexit 0\n`)
  await chmod(join(dir, 'factory'), 0o755)
})

afterEach(() => rm(dir, { recursive: true, force: true }))

async function makeE2e(make: string[], env: Record<string, string>): Promise<number> {
  const proc = Bun.spawn(['make', '--no-print-directory', ...make], {
    cwd: ROOT,
    env: { HOME: process.env.HOME ?? '', PATH: `${dir}:${process.env.PATH ?? '/usr/bin:/bin'}`, LOG_FILE: log, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return proc.exited
}

describe('make e2e with E2E_FILES from a lead', () => {
  test('is handed to the factory as the step e2e-files, with its files', async () => {
    expect(await makeE2e(['e2e', 'E2E_FILES=work'], {})).toBe(0)
    const calls = (await readFile(log, 'utf8')).trim().split('\n')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(
      /^slot run --name software-factory e2e-files -- \S+ --no-print-directory e2e-files E2E_FILES=work$/,
    )
  })

  test('runs a named wide walk from its folder, with the folder switched on', async () => {
    const proc = Bun.spawn(['make', '-n', 'e2e-files', 'E2E_FILES=work wide/screenshots-tablet-dark'], {
      cwd: ROOT,
      stdout: 'pipe',
    })
    const recipe = await new Response(proc.stdout).text()
    expect(recipe).toMatch(
      /E2E_WIDE=1 .*playwright test .* tests\/e2e\/work tests\/e2e\/wide\/screenshots-tablet-dark$/m,
    )
  })

  test('keeps several files as one argument', async () => {
    expect(await makeE2e(['e2e', 'E2E_FILES=work phone-fit'], {})).toBe(0)
    expect(await readFile(log, 'utf8')).toContain('E2E_FILES=work phone-fit')
  })

  test('a named file that writes to /tmp gets one line that names the folder, any other file none', async () => {
    const [bad, good] = [join(dir, 'shot.e2e.ts'), join(dir, 'work.e2e.ts')]
    await writeFile(bad, "await page.screenshot({ path: '/tmp/a.png' })\n")
    await writeFile(
      good,
      "const flag = join(tmpdir(), 'x')\nawait page.screenshot({ path: 'tests/e2e/out/look/a.png' })\n",
    )
    const proc = Bun.spawn(['sh', 'scripts/e2e-tmp-line.sh', bad, good], { cwd: ROOT, stderr: 'pipe' })
    const said = await new Response(proc.stderr).text()
    expect(await proc.exited).toBe(0)
    expect(said).toBe(
      `e2e: ${bad} writes to /tmp, which does not come back from another machine: write pictures to tests/e2e/out/look/\n`,
    )
  })

  test("hands one test's words to the step e2e-files as one argument", async () => {
    // the stub writes each argument on a line of its own, so a split argument shows
    await writeFile(join(dir, 'factory'), `#!/bin/bash\nprintf '%s\\n' "$@" >> "$LOG_FILE"\n`)
    expect(await makeE2e(['e2e', 'E2E_FILES=work', "E2E_TEST=the owner's list"], {})).toBe(0)
    expect((await readFile(log, 'utf8')).split('\n')).toContain("E2E_TEST=the owner's list")
  })

  test("refuses one test's words without a file", async () => {
    expect(await makeE2e(['e2e', 'E2E_TEST=the list'], {})).toBe(2)
    expect(await Bun.file(log).exists()).toBe(false)
  })
})

describe('make e2e outside CI and a held slot takes one slot', () => {
  test('a bare make e2e is one slot run named e2e', async () => {
    expect(await makeE2e(['e2e'], {})).toBe(0)
    const calls = (await readFile(log, 'utf8')).trim().split('\n')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(
      /^slot run --name software-factory e2e -- \S+ --no-print-directory e2e FACTORY_SLOT_ACTIVE=1 E2E_SHARD= E2E_FILES=$/,
    )
  })

  test('the wide walks from a lead take the slot e2e-files too, as any files run does', async () => {
    expect(await makeE2e(['e2e-walks'], {})).toBe(0)
    const calls = (await readFile(log, 'utf8')).trim().split('\n')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(
      /^slot run --name software-factory e2e-files -- \S+ --no-print-directory e2e-files E2E_FILES=wide\/.* E2E_WORKERS=1$/,
    )
  })

  test('a shard without files is the slot e2e too, with the shard', async () => {
    expect(await makeE2e(['e2e', 'E2E_SHARD=2/4'], {})).toBe(0)
    expect(await readFile(log, 'utf8')).toMatch(
      /^slot run --name software-factory e2e -- \S+ --no-print-directory e2e FACTORY_SLOT_ACTIVE=1 E2E_SHARD=2\/4 E2E_FILES=\n$/,
    )
  })

  test('files with a shard are the slot e2e, and the run inside it is the shard of those files', async () => {
    expect(await makeE2e(['e2e', 'E2E_FILES=work', 'E2E_SHARD=1/4'], {})).toBe(0)
    expect(await readFile(log, 'utf8')).toMatch(
      /^slot run --name software-factory e2e -- \S+ --no-print-directory e2e FACTORY_SLOT_ACTIVE=1 E2E_SHARD=1\/4 E2E_FILES=work\n$/,
    )
  })
})

describe('make e2e without a slot: the Playwright run is here, with no slot of its own', () => {
  // bun and bunx are stubs: the run prints what it would start and the test starts no browser
  beforeEach(async () => {
    await writeFile(join(dir, 'bun'), `#!/bin/bash\nprintf 'bun %s\\n' "$*" >> "$LOG_FILE"\nexit 0\n`)
    await writeFile(join(dir, 'bunx'), `#!/bin/bash\nprintf 'bunx %s\\n' "$*" >> "$LOG_FILE"\nexit 0\n`)
    await chmod(join(dir, 'bun'), 0o755)
    await chmod(join(dir, 'bunx'), 0o755)
  })

  test('in CI the Playwright run starts with no slot', async () => {
    expect(await makeE2e(['e2e', 'E2E_FILES=work'], { CI: '1' })).toBe(0)
    const lines = (await readFile(log, 'utf8')).trim().split('\n')
    expect(lines.some((line) => line.startsWith('slot run'))).toBe(false)
    expect(lines.some((line) => line.startsWith('bunx --bun playwright test'))).toBe(true)
  })

  test('inside a held slot the Playwright run starts with no slot of its own', async () => {
    expect(await makeE2e(['e2e', 'E2E_FILES=work'], { FACTORY_SLOT_ACTIVE: '1' })).toBe(0)
    const lines = (await readFile(log, 'utf8')).trim().split('\n')
    expect(lines.some((line) => line.startsWith('slot run'))).toBe(false)
    expect(lines.some((line) => line.startsWith('bunx --bun playwright test'))).toBe(true)
  })
})
