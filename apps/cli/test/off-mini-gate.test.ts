import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from 'yaml'
import { gateOf } from '../src/land-steps.ts'

/**
 * This repo's `checks.offMini` stands for CI's whole matrix where a landing is proven on the step hosts, so a job added to
 * ci.yml without its step fails here.
 */
const root = resolve(import.meta.dir, '../../..')
const read = (path: string): unknown => parse(readFileSync(resolve(root, path), 'utf8'))

describe('checks.offMini of this repo', () => {
  test("covers every job of CI's matrix", () => {
    const gate = (gateOf(read('project.yaml')) ?? []).map(({ make, vars }) => [make, ...vars].join(' '))
    const ci = read('.github/workflows/ci.yml') as {
      jobs: {
        static: { steps: { run?: string }[] }
        ci: { strategy: { matrix: { include: { make: string; name: string }[] } } }
      }
    }
    // `static` is a job of its own beside the matrix: its `make` is the run step that names one
    const staticMakes = ci.jobs.static.steps.flatMap((step) =>
      step.run?.startsWith('make ') ? [step.run.slice(5)] : [],
    )
    const jobs = [...staticMakes, ...ci.jobs.ci.strategy.matrix.include.map((job) => job.make)]
    expect(jobs.length).toBeGreaterThan(0)

    // an entry's `jobs` are names of this workflow, and every job is named by one: a name that drifts would never prove
    const names = ['static', ...ci.jobs.ci.strategy.matrix.include.map((job) => job.name)]
    const named = (gateOf(read('project.yaml')) ?? []).flatMap((step) => step.jobs)
    expect([...new Set(named)].sort()).toEqual([...names].sort())
    for (const job of jobs) {
      // `static` runs the quick and static checks beside the first shard of the unit tests: off the mini two steps, the unit one
      // whole, plus the guide's where the job names it
      const needed = job.startsWith('check-fast ')
        ? ['check-static', 'test-unit', ...(job.split(' ').includes('guide-check') ? ['guide-check'] : [])]
        : job.startsWith('test-unit ')
          ? ['test-unit']
          : [job]
      for (const command of needed) expect(gate).toContain(command)
    }
  })
})
