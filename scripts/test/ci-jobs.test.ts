import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { NO_FILES, planJobs } from '../ci-jobs.ts'
import { SUITES, suiteFiles } from '../shard.ts'

const root = join(import.meta.dir, '..', '..')
const none = { unit: [], scenarios: [], e2e: [] }

describe('planJobs', () => {
  test('no picked file names no job', async () => {
    expect(await planJobs({ root, picked: none })).toEqual({})
  })

  test('a few files take one job of their suite, each file as its runner takes it', async () => {
    const jobs = await planJobs({
      root,
      picked: {
        unit: ['scripts/test/ci-jobs.test.ts'],
        scenarios: ['tests/scenarios/ports.test.ts'],
        e2e: ['tests/e2e/agent.e2e.ts'],
      },
    })
    expect(jobs).toEqual({
      'unit (1/3)': './scripts/test/ci-jobs.test.ts',
      'scenarios (1/3)': './tests/scenarios/ports.test.ts',
      'e2e (1/6)': 'tests/e2e/agent.e2e.ts',
    })
  })

  test('a whole suite takes every job of it and every file once', async () => {
    const unit = await suiteFiles({ root, suite: SUITES.unit })
    const jobs = await planJobs({ root, picked: { ...none, unit } })
    expect(Object.keys(jobs).sort()).toEqual(['scenarios (3/3)', 'unit (1/3)', 'unit (2/3)', 'unit (3/3)'])
    const run = ['unit (1/3)', 'unit (2/3)', 'unit (3/3)'].flatMap((name) => (jobs[name] ?? '').split(' '))
    expect(run.sort()).toEqual(unit.map((file) => `./${file}`).sort())
  })

  test('the terminal contract test runs its job, which runs no test file for it', async () => {
    const picked = { ...none, unit: ['apps/server/test/leads/terminal-contract.hc.test.ts'] }
    expect((await planJobs({ root, picked }))['scenarios (3/3)']).toBe(NO_FILES)
  })
})
