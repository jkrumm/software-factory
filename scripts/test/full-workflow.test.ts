import { expect, test } from 'bun:test'
import { YAML } from 'bun'
import { CAUSE_JOB } from '../../packages/contract/src/landing.ts'
// scans: .github/workflows

/** full.yml runs what ci.yml runs, on one named commit: no job missing, none cut short by another, no input in a shell line. */
interface Step {
  name?: string
  uses?: string
  run?: string
  with?: Record<string, unknown>
}
interface Job {
  name?: string
  needs?: string
  strategy?: { 'fail-fast': boolean; matrix: { include: Record<string, string>[] } }
  steps: Step[]
}
const read = async (name: string) =>
  YAML.parse(await Bun.file(new URL(`../../.github/workflows/${name}`, import.meta.url)).text()) as {
    'run-name'?: string
    jobs: Record<string, Job>
  }
/** the expression both the name and each checkout take the commit from */
const SHA = `\${{ inputs.sha || github.sha }}`
const ci = await read('ci.yml')
const full = await read('full.yml')

test('the cause run has the job and steps the server reads, and no shell line holds an input', async () => {
  const cause = await read('cause.yml')
  expect(cause['run-name']).toBe(`CI cause run of \${{ inputs.sha }} for \${{ inputs.batch }}`)
  const [job, ...more] = Object.values(cause.jobs)
  expect([more.length, job?.name]).toEqual([0, CAUSE_JOB])
  expect(job?.steps.map((step) => step.name)).toEqual(
    expect.arrayContaining(['static checks', 'unit tests', 'scenarios', 'browser tests']),
  )
  expect(job?.steps.flatMap((step) => step.run ?? []).filter((line) => line.includes('inputs.'))).toEqual([])
})

test('the same jobs with the same commands as ci.yml', () => {
  const entries = (job: Job | undefined) =>
    job?.strategy?.matrix.include.map(({ scenarios: _scenarios, ...entry }) => entry)
  expect(entries(full.jobs.ci)).toEqual(entries(ci.jobs.ci))
  const commands = (job: Job | undefined) => job?.steps.flatMap((step) => step.run ?? [])
  expect(commands(full.jobs.ci)).toEqual(commands(ci.jobs.ci))
  expect(commands(full.jobs.static)).toEqual(commands(ci.jobs.static))
  expect(Object.keys(full.jobs).sort()).toEqual(['ci', 'commit', 'static'])
})

test('no red job cancels another, and every job waits for the check of the commit', () => {
  expect(full.jobs.ci?.strategy?.['fail-fast']).toBe(false)
  expect([full.jobs.ci?.needs, full.jobs.static?.needs]).toEqual(['commit', 'commit'])
})

test('the run is named for the commit it checks out, and no shell line holds an input', () => {
  expect(full['run-name']).toBe(`CI full run of ${SHA}`)
  for (const job of [full.jobs.ci, full.jobs.static])
    expect(job?.steps.find((step) => step.uses?.startsWith('actions/checkout'))?.with?.ref).toBe(SHA)
  const lines = Object.values(full.jobs).flatMap((job) => job.steps.flatMap((step) => step.run ?? []))
  expect(lines.filter((line) => line.includes('inputs.'))).toEqual([])
})
