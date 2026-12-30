#!/usr/bin/env bun
/**
 * Which test files one CI shard runs, planned by seconds. Playwright's `--shard` and bun's both cut the file list by
 * COUNT, so the shards of the scenarios ran 227, 111, 132 and 133 s, and one e2e file of 36 slow tests left the last
 * shard at 5 min against 2.5. Here each file's weight is in the suite's `shard-weights.json`; the files go heaviest
 * first onto the lightest shard (deterministic, ties by name), and the shard's files are printed one path per line for
 * `make e2e` (E2E_SHARD) and `make test-scenarios` (SHARD). A weight is the seconds a file took in a CI run, the server
 * and Postgres it boots included: a scenarios file from its own header line in the job log to the next one (the median of
 * three green runs); an e2e file from the list reporter's test times, plus about 4 s.
 *
 * The unit tests (`unit`, weights in scripts/unit-shard-weights.json, measured from one full run) are planned the same way.
 * Their first shard also carries `head`: the checks CI's `static` job runs beside it, in the same seconds.
 *
 * `bun scripts/shard.ts scenarios 2/3` prints shard 2 of 3. A file with no weight (a new one) counts as the median of
 * the suite, so a lead adding a test file touches nothing here; the weights are refreshed from a CI log now and then.
 * `bun scripts/shard.ts --check` (in `make check`) exits 1 when a weight names a file that does not exist, and names
 * the files with no weight in a notice that fails nothing.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface Suite {
  /** the directory the file names are relative to (the weights' keys too), from the repo root */
  dir: string
  /** the subtrees of dir the files are found under; the whole of dir when unset */
  within?: string[]
  match: RegExp
  /** the path of a file as the runner takes it, from the repo root */
  runPath(file: string): string
  weightsFile: string
  /** the shards CI's matrix splits the suite into */
  shards: number
  /** seconds (in the weights' units) the first shard also runs: the checks beside it in CI's `static` job */
  head?: number
}

export const SUITES = {
  e2e: {
    dir: 'tests/e2e',
    // wide/ is the nightly's (make e2e-walks): no pull request shard runs it
    match: /^(?!wide\/).*\.e2e\.ts$/,
    runPath: (file) => join('tests/e2e', file),
    weightsFile: 'tests/e2e/shard-weights.json',
    shards: 4,
  },
  scenarios: {
    dir: 'tests',
    match: /\.test\.ts$/,
    runPath: (file) => `./${join('tests', file)}`,
    weightsFile: 'tests/scenarios/shard-weights.json',
    shards: 3,
  },
  // Bun's test discovery: `*.test.*`, `*_test.*`, `*.spec.*`, `*_spec.*`. The first shard carries the checks of CI's static job:
  // 45 s of wall time, which is 180 s of file time at the four workers of UNIT_PARALLEL.
  unit: {
    dir: '.',
    within: ['apps', 'packages', 'scripts', 'integrations'],
    match: /[._](test|spec)\.[jt]sx?$/,
    runPath: (file) => `./${file}`,
    weightsFile: 'scripts/unit-shard-weights.json',
    shards: 2,
    head: 180,
  },
} satisfies Record<string, Suite>

export type SuiteName = keyof typeof SUITES

export async function suiteFiles({ root, suite }: { root: string; suite: Suite }): Promise<string[]> {
  const found = await Promise.all(
    (suite.within ?? ['.']).map(async (within) => {
      const names = await readdir(join(root, suite.dir, within), { recursive: true })
      return names.map((name) => join(within, name))
    }),
  )
  const own = found.flat().filter((name) => suite.match.test(name) && !/(^|\/)(node_modules|out)\//.test(name))
  return own.sort()
}

export async function readWeights({ root, suite }: { root: string; suite: Suite }): Promise<Record<string, number>> {
  const raw = JSON.parse(await readFile(join(root, suite.weightsFile), 'utf8')) as Record<string, unknown>
  const weights: Record<string, number> = {}
  for (const [name, seconds] of Object.entries(raw)) {
    if (typeof seconds !== 'number' || !(seconds > 0))
      throw new Error(`${suite.weightsFile}: ${name} must be a positive number of seconds`)
    weights[name] = seconds
  }
  return weights
}

/** The weights that name no file of the suite: the only thing that is wrong, a missing weight is the median. */
export function staleWeights({ files, weights }: { files: string[]; weights: Record<string, number> }): string[] {
  return Object.keys(weights).filter((name) => !files.includes(name))
}

/** The files with no weight of their own: planned at the median, a notice and never a failure. */
export function unweightedFiles({ files, weights }: { files: string[]; weights: Record<string, number> }): string[] {
  return files.filter((name) => !(name in weights))
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 10
}

/** The files of each of `total` shards: heaviest first onto the lightest shard so far. */
export function planShards({
  files,
  weights,
  total,
  head = 0,
}: {
  files: string[]
  weights: Record<string, number>
  total: number
  /** seconds the first shard starts with */
  head?: number
}): string[][] {
  const fallback = median(Object.values(weights))
  const weightOf = (file: string) => weights[file] ?? fallback
  const shards = Array.from({ length: total }, (_, i) => ({ load: i === 0 ? head : 0, files: [] as string[] }))
  const ordered = [...files].sort((a, b) => weightOf(b) - weightOf(a) || a.localeCompare(b))
  for (const file of ordered) {
    const lightest = shards.reduce((best, shard) => (shard.load < best.load ? shard : best))
    lightest.load += weightOf(file)
    lightest.files.push(file)
  }
  return shards.map((shard) => shard.files.sort())
}

export function parseShard(value: string | undefined): { current: number; total: number } {
  const match = /^(\d+)\/(\d+)$/.exec(value ?? '')
  const current = Number(match?.[1])
  const total = Number(match?.[2])
  if (!match || current < 1 || current > total)
    throw new Error(`usage: shard.ts <suite> <i>/<n> | --check (got "${value ?? ''}")`)
  return { current, total }
}

if (import.meta.main) {
  const root = join(import.meta.dir, '..')
  if (process.argv[2] === '--check') {
    let failed = false
    for (const [name, suite] of Object.entries<Suite>(SUITES)) {
      const files = await suiteFiles({ root, suite })
      const weights = await readWeights({ root, suite })
      for (const file of staleWeights({ files, weights })) {
        console.error(`shard: ${suite.weightsFile} weighs ${file} (${name}), which does not exist: remove the line`)
        failed = true
      }
      const unweighted = unweightedFiles({ files, weights })
      if (unweighted.length > 0)
        console.error(
          `shard: notice: ${suite.weightsFile} has no weight for ${unweighted.join(', ')} (${name}): planned at the median`,
        )
    }
    process.exit(failed ? 1 : 0)
  }
  const suite: Suite | undefined = SUITES[process.argv[2] as SuiteName]
  if (!suite) throw new Error(`usage: shard.ts <${Object.keys(SUITES).join('|')}> <i>/<n> | --check`)
  const { current, total } = parseShard(process.argv[3])
  const files = await suiteFiles({ root, suite })
  const mine =
    planShards({ files, weights: await readWeights({ root, suite }), total, head: suite.head })[current - 1] ?? []
  console.log(mine.map((file) => suite.runPath(file)).join('\n'))
}
