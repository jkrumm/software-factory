/**
 * Which jobs of ci.yml's matrix a pull request needs for the test files its change can break (scripts/affected.ts), and
 * which files each runs. A suite takes as few of its jobs as keep each one's recorded seconds under the budget, so a job
 * ends within about 4 minutes; the jobs left over run no step and end green under their own names.
 */
import type { Affected, Suite as SuiteName } from './affected.ts'
import { planShards, readWeights, SUITES } from './shard.ts'

/**
 * Recorded seconds (shard-weights) one job takes on. A job's workers make its wall time shorter than the sum: about 4
 * times for the unit files, 1.5 for the scenarios and the browser files (one full run of 13 jobs, 1 January 2027).
 */
export const BUDGET: Record<SuiteName, number> = { unit: 600, scenarios: 240, e2e: 260 }

/** The job that also runs the terminal contract against Herdr Core, and the test file that holds it. */
const CONTRACT_JOB = 'scenarios (3/3)'
const CONTRACT_TEST = 'apps/server/test/leads/terminal-contract.hc.test.ts'
/** A job that runs a later step and no test file. */
export const NO_FILES = 'none'

/** Job name to the files it runs, space separated; a job that is not named runs no step. */
export async function planJobs({
  root,
  picked,
}: {
  root: string
  picked: Affected['picked']
}): Promise<Record<string, string>> {
  const jobs: Record<string, string> = {}
  for (const name of Object.keys(BUDGET) as SuiteName[]) {
    const suite = SUITES[name]
    const files = picked[name].map((file) => (suite.dir === '.' ? file : file.slice(suite.dir.length + 1)))
    if (files.length === 0) continue
    const weights = await readWeights({ root, suite })
    const known = Object.values(weights).sort((a, b) => a - b)
    const median = known[Math.floor(known.length / 2)] ?? 10
    const seconds = files.reduce((sum, file) => sum + (weights[file] ?? median), 0)
    const total = Math.min(suite.shards, Math.max(1, Math.ceil(seconds / BUDGET[name])))
    planShards({ files, weights, total }).forEach((shard, i) => {
      if (shard.length > 0)
        jobs[`${name} (${i + 1}/${suite.shards})`] = shard.map((file) => suite.runPath(file)).join(' ')
    })
  }
  if (picked.unit.includes(CONTRACT_TEST)) jobs[CONTRACT_JOB] ??= NO_FILES
  return jobs
}
