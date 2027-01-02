import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { suiteOf } from '../affected.ts'
import { leftWords, NO_FILES, planJobs } from '../ci-jobs.ts'
import { SUITES, suiteFiles } from '../shard.ts'

const root = join(import.meta.dir, '..', '..')
const none = { unit: [], scenarios: [], e2e: [] }

describe('planJobs', () => {
  test('no picked file names no job', async () => {
    expect((await planJobs({ root, picked: none })).jobs).toEqual({})
  })

  test('a few files take one job of their suite, each file as its runner takes it', async () => {
    const { jobs } = await planJobs({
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
    const { jobs } = await planJobs({ root, picked: { ...none, unit }, whole: true })
    expect(Object.keys(jobs).sort()).toEqual(['scenarios (3/3)', 'unit (1/3)', 'unit (2/3)', 'unit (3/3)'])
    const run = ['unit (1/3)', 'unit (2/3)', 'unit (3/3)'].flatMap((name) => (jobs[name] ?? '').split(' '))
    expect(run.sort()).toEqual(unit.map((file) => `./${file}`).sort())
  })

  test('the terminal contract test runs its job, which runs no test file for it', async () => {
    const picked = { ...none, unit: ['apps/server/test/leads/terminal-contract.hc.test.ts'] }
    expect((await planJobs({ root, picked })).jobs['scenarios (3/3)']).toBe(NO_FILES)
  })

  const everything = async () => {
    const own = async (name: keyof typeof SUITES) =>
      (await suiteFiles({ root, suite: SUITES[name] })).map((file) =>
        SUITES[name].dir === '.' ? file : `${SUITES[name].dir}/${file}`,
      )
    return { unit: await own('unit'), scenarios: await own('scenarios'), e2e: await own('e2e') }
  }
  const run = (jobs: Record<string, string>) => Object.values(jobs).flatMap((files) => files.split(' '))

  test('over the budget the nearest run, one job a suite, and the rest is counted as left', async () => {
    const picked = await everything()
    const distance = { 'tests/e2e/agent.e2e.ts': 0, 'tests/e2e/talk.e2e.ts': 1, 'tests/scenarios/ports.test.ts': 1 }
    const { jobs, left } = await planJobs({ root, picked, distance })
    expect(
      Object.keys(jobs)
        .map((name) => name.split(' ')[0])
        .sort(),
    ).toEqual(['e2e', 'scenarios', 'unit'])
    expect(run(jobs)).toContain('tests/e2e/agent.e2e.ts')
    expect(run(jobs)).toContain('tests/e2e/talk.e2e.ts')
    expect(run(jobs)).toContain('./tests/scenarios/ports.test.ts')
    for (const name of ['unit', 'scenarios', 'e2e'] as const)
      expect(left[name] + run(jobs).filter((file) => suiteOf(file.replace(/^\.\//, '')) === name).length).toBe(
        picked[name].length,
      )
    expect(leftWords(left)).toContain('left to the batch')
  })

  test('one scenario and one browser test run even where nearer tests fill the budget', async () => {
    const picked = await everything()
    const distance = Object.fromEntries(picked.unit.map((file) => [file, 0]))
    const { jobs } = await planJobs({ root, picked, distance })
    expect(Object.keys(jobs).join()).toMatch(/scenarios .*e2e /)
  })

  test('a change to CI, the test setup or the schema is never trimmed', async () => {
    const picked = await everything()
    const { left } = await planJobs({ root, picked, whole: true })
    expect(left).toEqual({ unit: 0, scenarios: 0, e2e: 0 })
    expect(leftWords(left)).toBe('')
  })
})
