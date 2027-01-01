// scans: scripts/static-steps.sh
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

/** Runs the script with a fake `factory` that exits `slot` (null: none installed) and a fake make for a run where they are. */
async function run(input: { slot: number | null; env?: Record<string, string> }) {
  const calls = join(dir, 'calls')
  await writeFile(calls, '')
  if (input.slot !== null) await program('factory', `echo "factory $*" >> '${calls}'; exit ${input.slot}`)
  await program('home-make', `echo "home $*" >> '${calls}'`)
  const proc = Bun.spawn(['/bin/bash', SCRIPT, join(dir, 'home-make')], {
    env: { PATH: `${dir}:/usr/bin:/bin`, ...input.env },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  const code = await proc.exited
  return { code, calls: (await readFile(calls, 'utf8')).trim().split('\n') }
}

const ASKED = 'factory slot run --name software-factory static-steps -- make --no-print-directory check-static-steps'
const HOME = 'home --no-print-directory check-static-steps'

describe('the static checks of check-fast', () => {
  test('one call, which placement answers: its exit code is the script’s', async () => {
    for (const slot of [0, 2, 75]) expect(await run({ slot })).toEqual({ code: slot, calls: [ASKED] })
  })

  test('without the factory CLI they run where they are', async () => {
    expect(await run({ slot: null })).toEqual({ code: 0, calls: [HOME] })
  })

  test('in CI they run where they are', async () => {
    expect(await run({ slot: 0, env: { CI: 'true' } })).toEqual({ code: 0, calls: [HOME] })
  })
})
