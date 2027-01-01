#!/usr/bin/env bun
/**
 * The tests of `make quick`: what scripts/affected.ts picks for this tree. `quick.ts tests` runs the unit tests and the
 * scenarios (its caller holds the test slot), `quick.ts e2e` the browser tests through `make e2e`: inside the quick step's
 * slot, or in its own where it runs alone.
 */
import { affectedHere, counts, type Suite } from './affected.ts'

const part = process.argv[2]
if (part !== 'tests' && part !== 'e2e') throw new Error('usage: quick.ts tests|e2e')
const result = affectedHere()
const { picked, all } = result

function run(command: string[], env: Record<string, string> = {}): void {
  const done = Bun.spawnSync(command, { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, ...env } })
  if (!done.success) process.exit(done.exitCode || 1)
}
const ran = (suite: Suite): string => `${picked[suite].length} of ${all[suite].length}`

if (part === 'tests') {
  for (const why of result.everything) console.log(`==> every test: ${why}`)
  console.log(`==> picked: ${counts(result)} test files`)
  const junit = (name: string): string[] =>
    process.env.FACTORY_JUNIT_DIR
      ? ['--reporter=junit', `--reporter-outfile=${process.env.FACTORY_JUNIT_DIR}/${name}.xml`]
      : []
  if (picked.unit.length > 0)
    run(['bun', 'test', '--bail', '--parallel=4', ...junit('unit'), ...picked.unit.map((f) => `./${f}`)])
  console.log(`==> unit: ran ${ran('unit')} test files`)
  if (picked.scenarios.length > 0)
    run(['bash', 'scripts/test-scenarios.sh'], {
      FILES: picked.scenarios.map((f) => `./${f}`).join('\n'),
      BAIL: '--bail',
    })
  console.log(`==> scenarios: ran ${ran('scenarios')} test files`)
} else {
  if (picked.e2e.length > 0)
    run(
      picked.e2e.length === all.e2e.length
        ? ['make', '--no-print-directory', 'e2e']
        : [
            'make',
            '--no-print-directory',
            'e2e',
            `E2E_FILES=${picked.e2e.map((f) => f.replace('tests/e2e/', '')).join(' ')}`,
          ],
    )
  console.log(`==> e2e: ran ${ran('e2e')} test files`)
}
