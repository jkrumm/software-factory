/**
 * Which jobs of ci.yml's matrix a pull request needs for the test files its change can break (scripts/affected.ts), and
 * which files each runs. A suite takes as few of its jobs as keep each one's recorded seconds under the budget, so a job
 * ends within about 4 minutes; the jobs left over run no step and end green under their own names.
 *
 * A run has a budget of runner seconds over all its jobs (RUNNER_SECONDS): 14 minutes. Replayed over the red pull request
 * runs of 19 December to 2 January, the picks within it hold a failing file for 74 % of the changes with a fault of their
 * own (no budget: 84 %; 8 minutes: 59 %; test files red on six or more branches left out). Where the picks cost more, the nearest run
 * first until it is full, at least one scenario and one browser file among them, and the rest is the batch's
 * (.github/workflows/full.yml). A change to CI, the test setup or a migration is never trimmed.
 */
import type { Affected, Suite as SuiteName } from './affected.ts'
import { planShards, readWeights, SUITES } from './shard.ts'

/**
 * Recorded seconds (shard-weights) one job takes on. A job's workers make its wall time shorter than the sum: about 4
 * times for the unit files, 1.5 for the scenarios and the browser files (one full run of 13 jobs, 1 January 2027).
 */
export const BUDGET: Record<SuiteName, number> = { unit: 600, scenarios: 240, e2e: 260 }

/** The runner seconds a pull request run may cost, setup included. */
export const RUNNER_SECONDS = 14 * 60
/** What every run costs: `proven`, `static` and the jobs that run no step (measured on 8 runs of 2 January 2027). */
const FIXED_SECONDS = 115
/** A job's setup (and the build its first file waits for), then its seconds for each recorded second of a file. */
const COST: Record<SuiteName, { start: number; perWeight: number }> = {
  unit: { start: 17, perWeight: 0.25 },
  scenarios: { start: 32, perWeight: 0.65 },
  e2e: { start: 53, perWeight: 0.65 },
}
const CONTRACT_SECONDS = 50

/** The job that also runs the terminal contract against Herdr Core, and the test file that holds it. */
const CONTRACT_JOB = 'scenarios (3/3)'
const CONTRACT_TEST = 'apps/server/test/leads/terminal-contract.hc.test.ts'
/** A job that runs a later step and no test file. */
export const NO_FILES = 'none'

const NAMES = Object.keys(BUDGET) as SuiteName[]

type Pick = { suite: SuiteName; test: string; weight: number; distance: number }

/** How many of a suite's jobs its picks take. */
const jobsOf = (suite: SuiteName, seconds: number): number =>
  Math.min(SUITES[suite].shards, Math.max(1, Math.ceil(seconds / BUDGET[suite])))

/** The runner seconds of a run: each suite with files in `jobs` jobs. */
function runnerSeconds(picks: readonly Pick[], jobs: (suite: SuiteName, weight: number) => number): number {
  let total = FIXED_SECONDS
  for (const suite of NAMES) {
    const own = picks.filter((pick) => pick.suite === suite)
    if (own.length === 0) continue
    const weight = own.reduce((sum, pick) => sum + pick.weight, 0)
    total += jobs(suite, weight) * COST[suite].start + weight * COST[suite].perWeight
  }
  if (picks.some((pick) => pick.test === CONTRACT_TEST)) total += CONTRACT_SECONDS
  return total
}

/** The picks that fit the budget, nearest first and among those the cheapest; one job a suite. */
function nearest(picks: readonly Pick[]): Pick[] {
  const ordered = picks.toSorted(
    (a, b) => a.distance - b.distance || a.weight - b.weight || a.test.localeCompare(b.test),
  )
  const held = new Set(
    (['scenarios', 'e2e'] as const).flatMap((suite) => ordered.find((pick) => pick.suite === suite) ?? []),
  )
  for (const pick of ordered) if (runnerSeconds([...held, pick], () => 1) <= RUNNER_SECONDS) held.add(pick)
  return [...held]
}

export type Plan = {
  /** job name to the files it runs, space separated; a job that is not named runs no step */
  jobs: Record<string, string>
  /** the picked files the budget leaves to the batch */
  left: Record<SuiteName, number>
}

export const leftWords = (left: Plan['left']): string => {
  const total = NAMES.reduce((sum, suite) => sum + left[suite], 0)
  if (total === 0) return ''
  const each = NAMES.map((suite) => `${suite} ${left[suite]}`).join(', ')
  return `Over the CI budget of ${RUNNER_SECONDS / 60} runner minutes: ${total} test files are left to the batch (${each}).`
}

export async function planJobs({
  root,
  picked,
  distance = {},
  whole = false,
}: {
  root: string
  picked: Affected['picked']
  distance?: Affected['distance']
  whole?: boolean
}): Promise<Plan> {
  const picks: Pick[] = []
  const weights: Partial<Record<SuiteName, Record<string, number>>> = {}
  for (const suite of NAMES) {
    const { dir } = SUITES[suite]
    const own = await readWeights({ root, suite: SUITES[suite] })
    weights[suite] = own
    const known = Object.values(own).sort((a, b) => a - b)
    const median = known[Math.floor(known.length / 2)] ?? 10
    for (const test of picked[suite]) {
      const weight = own[dir === '.' ? test : test.slice(dir.length + 1)] ?? median
      picks.push({ suite, test, weight, distance: distance[test] ?? Number.MAX_SAFE_INTEGER })
    }
  }
  const trimmed = !whole && runnerSeconds(picks, jobsOf) > RUNNER_SECONDS
  const run = trimmed ? nearest(picks) : picks

  const jobs: Record<string, string> = {}
  const left = { unit: 0, scenarios: 0, e2e: 0 }
  const contract = run.some((pick) => pick.test === CONTRACT_TEST)
  for (const name of NAMES) {
    const suite = SUITES[name]
    const own = run.filter((pick) => pick.suite === name)
    left[name] = picked[name].length - own.length
    const files = own.map((pick) => (suite.dir === '.' ? pick.test : pick.test.slice(suite.dir.length + 1)))
    if (files.length === 0) continue
    const seconds = own.reduce((sum, pick) => sum + pick.weight, 0)
    const total = trimmed ? 1 : jobsOf(name, seconds)
    // a trimmed suite has one job: where the contract runs, the scenarios ride in the job that holds it
    const at = trimmed && contract && name === 'scenarios' ? suite.shards : 1
    planShards({ files, weights: weights[name] ?? {}, total }).forEach((shard, i) => {
      if (shard.length > 0)
        jobs[`${name} (${i + at}/${suite.shards})`] = shard.map((file) => suite.runPath(file)).join(' ')
    })
  }
  if (contract) jobs[CONTRACT_JOB] ??= NO_FILES
  return { jobs, left }
}
