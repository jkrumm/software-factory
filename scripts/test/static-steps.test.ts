import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const SCRIPT = join(import.meta.dir, '..', 'static-steps.sh')

let dir = ''

beforeEach(async () => {
  dir = await mkdtemp('/tmp/factory-static-steps-')
})

afterEach(() => rm(dir, { recursive: true, force: true }))

async function program(name: string, body: string): Promise<void> {
  await writeFile(join(dir, name), `#!/bin/bash\n${body}\n`)
  await chmod(join(dir, name), 0o755)
}

/** Runs the script with a fake `factory` that exits `host` (null: none installed) and a fake make for the home run. */
async function run(input: { host: number | null; home?: number; env?: Record<string, string> }) {
  const calls = join(dir, 'calls')
  await writeFile(calls, '')
  const waits = '$FACTORY_SLOT_WAIT_MS/$FACTORY_RESTART_WAIT_MS/$FACTORY_DEPLOY_WAIT_MS'
  if (input.host !== null) await program('factory', `echo "factory ${waits} $*" >> '${calls}'; exit ${input.host}`)
  await program('home-make', `echo "home $*" >> '${calls}'; exit ${input.home ?? 0}`)
  const proc = Bun.spawn(['/bin/bash', SCRIPT, join(dir, 'home-make')], {
    env: { PATH: `${dir}:/usr/bin:/bin`, ...input.env },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  const code = await proc.exited
  return { code, calls: (await readFile(calls, 'utf8')).trim().split('\n') }
}

const ASKED =
  'factory 0/0/0 slot run --off-mini --name software-factory static-steps -- make --no-print-directory check-static-steps'
const HOME = 'home --no-print-directory check-static-steps'

describe('the static checks of check-fast', () => {
  test('a step host takes them: nothing runs at home', async () => {
    expect(await run({ host: 0 })).toEqual({ code: 0, calls: [ASKED] })
  })

  test('red on the host is the answer', async () => {
    expect(await run({ host: 2 })).toEqual({ code: 2, calls: [ASKED] })
  })

  test('exit 75 (all hosts busy, or none judged them) runs them at home, asked with no wait', async () => {
    expect(await run({ host: 75 })).toEqual({ code: 0, calls: [ASKED, HOME] })
    expect(await run({ host: 75, home: 2 })).toEqual({ code: 2, calls: [ASKED, HOME] })
  })

  test('without the factory CLI they run at home', async () => {
    expect(await run({ host: null })).toEqual({ code: 0, calls: [HOME] })
  })

  test('in CI they run where they are', async () => {
    expect(await run({ host: 0, env: { CI: 'true' } })).toEqual({ code: 0, calls: [HOME] })
  })
})
