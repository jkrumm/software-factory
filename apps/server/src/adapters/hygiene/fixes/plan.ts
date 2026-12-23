import type { Checkout, FixEntry } from '../../../domains/hygiene/hygiene-model.ts'
import { PLAN_TIDY_KEY } from '../../../kernel/recurring-findings.ts'
import { EXIT_TIMEOUT, withStderr } from '../../process.ts'
import { originDefault } from '../checkout.ts'
import { exec, gitOut, type Tools } from '../git.ts'

const TIDY_TIMEOUT_MS = 90_000
const GIT_TIMEOUT_MS = 90_000
const PLAN_DIR = 'docs/plan'
const MESSAGE = 'chore(plan): move closed rows to done/'
/** git's own words for a push the branch moved under: the next pass reads the new tip. */
const BEHIND = /! \[rejected\].*\((?:non-fast-forward|fetch first)\)/

const tailOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim().slice(0, 240))
    .filter(Boolean)
    .slice(-8)

const failed = (detail: string, output?: string): FixEntry[] => [
  { key: PLAN_TIDY_KEY, outcome: 'failed', detail, ...(output === undefined ? {} : { output: tailOf(output) }) },
]

const exitOf = (what: string, exitCode: number): string =>
  exitCode === EXIT_TIMEOUT ? `${what} did not finish` : `${what} failed (exit ${exitCode})`

async function moveAndPush(tools: Tools, path: string, project: string): Promise<FixEntry[]> {
  const tidy = await exec(withStderr([...tools.tidy, project, '--format', 'json']), TIDY_TIMEOUT_MS, path)
  if (tidy.exitCode !== 0) return failed(exitOf('factory plan tidy', tidy.exitCode), tidy.stdout)
  const moved = (
    await gitOut(tools, path, ['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=D'])
  ).trim()
  if (!moved) return []
  const rows = moved.split('\n').length
  const check = await exec(withStderr([...tools.planCheck, PLAN_DIR]), TIDY_TIMEOUT_MS, path)
  if (check.exitCode !== 0) return failed(exitOf('factory plan check of the moved rows', check.exitCode), check.stdout)
  const commit = await exec(withStderr([tools.git, 'commit', '-q', '--no-verify', '-m', MESSAGE]), GIT_TIMEOUT_MS, path)
  if (commit.exitCode !== 0) return failed(exitOf('git commit', commit.exitCode), commit.stdout)
  const branch = (await originDefault(tools, path))?.replace(/^origin\//, '')
  if (!branch) return failed('no origin default branch to push to')
  const head = (await gitOut(tools, path, ['rev-parse', 'HEAD'])).trim()
  const push = await exec(
    withStderr(['env', 'LC_ALL=C', tools.git, 'push', '-q', 'origin', `${head}:refs/heads/${branch}`]),
    GIT_TIMEOUT_MS,
    path,
  )
  if (push.exitCode !== 0) {
    if (BEHIND.test(push.stdout))
      return [{ key: PLAN_TIDY_KEY, outcome: 'deferred', detail: `${branch} moved: asked again at the next pass` }]
    return failed(exitOf(`git push to ${branch}`, push.exitCode), push.stdout)
  }
  return [
    {
      key: PLAN_TIDY_KEY,
      outcome: 'fixed',
      detail: `moved ${rows} closed row${rows === 1 ? '' : 's'} to done/, pushed ${head.slice(0, 9)} to ${branch}`,
    },
  ]
}

/**
 * The scripted fix of closed plan rows: `factory plan tidy` moves them in the throwaway checkout, `factory plan check`
 * reads the result, and a plan-only commit goes straight to the default branch, in a pull-request repo too (as a lead's
 * plan-only land does). Whatever did not land is taken back out of the checkout, so a later fix never pushes it along.
 */
export async function fixPlan(tools: Tools, checkout: Checkout, project: string): Promise<FixEntry[]> {
  let entries: FixEntry[] = []
  try {
    entries = await moveAndPush(tools, checkout.path, project)
    return entries
  } finally {
    if (entries[0]?.outcome !== 'fixed') {
      await gitOut(tools, checkout.path, ['reset', '-q', '--hard', checkout.ref])
      await gitOut(tools, checkout.path, ['clean', '-qfd', PLAN_DIR])
    }
  }
}
