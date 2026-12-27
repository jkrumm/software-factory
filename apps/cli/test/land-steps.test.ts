// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gateOf } from '../src/land-steps.ts'
import { calls, git, land, masterOf, onMaster, sleepers, state, useLandWorld, work } from './land-support.ts'

/** `factory land` with `checks.offMini`: CI that only queues is proven on the step hosts (fake gh, fake slots). */
setDefaultTimeout(60_000)
useLandWorld()

const PROJECT = `name: app
ship:
  - { via: pr }
steps:
  unit: { make: test-unit, remote: true }
  e2e: { make: e2e, remote: true, vars: [E2E_SHARD] }
checks:
  fast: make check
  offMini: [unit, e2e E2E_SHARD=1/2]
`
const RUN = 'https://github.com/o/app/actions/runs/1'
const checks = (state: string) => JSON.stringify([{ name: 'ci', bucket: 'pending', state, link: `${RUN}/job/1` }])
const GREEN_CI = JSON.stringify([{ name: 'ci', bucket: 'pass', link: `${RUN}/job/1` }])
const runOf = (status: string, conclusion: string | null) => JSON.stringify([{ status, conclusion, url: RUN }])

const set = (name: string, text: string) => writeFile(join(state, name), text)

/** The gate on master, CI that only queues, and what the fake slot does with each step. */
async function queued(steps = 'exit 0'): Promise<void> {
  await onMaster(PROJECT)
  await set('rules', '[]')
  await set('checks', checks('QUEUED'))
  await set('head-runs', runOf('queued', null))
  await set('pushed-runs', '[{"databaseId":21,"status":"queued"}]')
  await set('off-mini', steps)
}

/** Job `n` of the run, green, red or waiting for a runner. */
const job = (n: number, is: 'pass' | 'fail' | 'QUEUED') => ({
  name: `job ${n}`,
  bucket: is === 'QUEUED' ? 'pending' : is,
  state: is,
  link: `${RUN}/job/${n}`,
})

/** A shell line that makes gh report these checks from now on. */
const says = (rows: ReturnType<typeof job>[]) => `printf '%s' '${JSON.stringify(rows)}' > "$LAND_STATE/checks"`

/** A gate with one step per job (`make test-unit N=<n>`), the run in progress with the checks `rows`. */
async function perJob(jobs: number[], rows: ReturnType<typeof job>[], steps = 'exit 0'): Promise<void> {
  await queued(steps)
  const entries = jobs.map((n) => `    - { step: unit N=${n}, jobs: [job ${n}] }`).join('\n')
  await onMaster(
    `name: app\nship:\n  - { via: pr }\nsteps:\n  unit: { make: test-unit, remote: true, vars: [N] }\nchecks:\n  fast: make check\n  offMini:\n${entries}\n`,
  )
  await set('checks', JSON.stringify(rows))
  await set('head-runs', runOf('in_progress', null))
}

/** CI finishing green, as a step or a later read finds it. */
const ciGoesGreen = () =>
  `printf '%s' '${runOf('completed', 'success')}' > "$LAND_STATE/head-runs"; printf '%s' '${GREEN_CI}' > "$LAND_STATE/checks"`

function ledger() {
  const bodies: Record<string, unknown>[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      bodies.push((await request.json()) as Record<string, unknown>)
      return Response.json({ released: true })
    },
  })
  sleepers.push({ kill: () => void server.stop(true) } as unknown as (typeof sleepers)[number])
  return { bodies, env: { FACTORY_URL: `http://127.0.0.1:${server.port}` } }
}

const soon = { FACTORY_LAND_PROVE_AFTER_MS: '0', FACTORY_LAND_POLL_MS: '10' }
const offMini = async () => (await calls()).split('\n').filter((line) => line.includes('slot run --off-mini'))
const proofTrees = async () => {
  const under = join(work, '.claude', 'worktrees')
  return existsSync(under) ? await readdir(under) : []
}

describe('factory land on the step hosts', () => {
  test('CI only queued: the steps start on the pushed head, green ones merge and the queued run is cancelled', async () => {
    await queued('echo "$(git rev-parse HEAD)" >> "$LAND_STATE/step-heads"')
    const reports = ledger()
    const result = await land([], { ...soon, ...reports.env }).done
    expect(result.err).toContain('land: ci: step-hosts:')
    expect(result.code).toBe(0)
    expect((await offMini()).sort()).toEqual([
      'factory slot run --off-mini --name app e2e -- make e2e E2E_SHARD=1/2',
      'factory slot run --off-mini --name app unit -- make test-unit',
    ])
    const head = await git(work, 'rev-parse', 'HEAD')
    expect((await Bun.file(join(state, 'step-heads')).text()).trim().split('\n')).toEqual([head, head])
    expect(await masterOf()).toBe(head)
    expect(await calls()).toContain('gh run cancel 21')
    expect(reports.bodies[0]).toMatchObject({ exitCode: 0, ci: 'step-hosts' })
    expect(await proofTrees()).toEqual([])
  })

  test("the repo's merge guard is told the proven tree, and its refusal stops the merge", async () => {
    await queued()
    await writeFile(
      join(work, 'Makefile'),
      'merge-guard:\n\t@echo "$$MERGE_GUARD_PROVEN_TREE" >> "$$LAND_STATE/guard-trees"; exit 1\n',
    )
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'chore: a guard that refuses')
    const result = await land([], soon).done
    expect(result.code).toBe(1)
    expect((await Bun.file(join(state, 'guard-trees')).text()).trim()).toBe(await git(work, 'rev-parse', 'HEAD^{tree}'))
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('one job runs and another waits for a runner: the steps start, and the unfinished run is cancelled after the merge', async () => {
    await queued()
    const job = (n: number, state: string) => ({ name: `job ${n}`, bucket: 'pending', state, link: `${RUN}/job/${n}` })
    await set('checks', JSON.stringify([job(1, 'IN_PROGRESS'), job(2, 'QUEUED')]))
    await set('head-runs', runOf('in_progress', null))
    await set('pushed-runs', '[{"databaseId":21,"status":"in_progress"}]')
    const result = await land([], soon).done
    expect(result.err).toContain('land: ci: step-hosts:')
    expect(result.code).toBe(0)
    expect(await calls()).toContain('gh run cancel 21')
  })

  test('CI running starts no step', async () => {
    await queued()
    await set('checks', checks('IN_PROGRESS'))
    await set('head-runs', runOf('in_progress', null))
    const result = await land([], { ...soon, FACTORY_LAND_CI_MINUTES: '0.02' }).done
    expect(result.code).toBe(1)
    expect(await offMini()).toEqual([])
  })

  test('a red step of an entry with no job refuses nothing: its lines are printed and CI is waited for', async () => {
    await queued('echo "(fail) a broken test"; exit 2')
    const result = await land([], { ...soon, FACTORY_LAND_QUEUE_MINUTES: '0.02' }).done
    expect(result.err).toContain('on the step hosts (exit 2), left to CI')
    expect(result.err).toContain('(fail) a broken test')
    expect(result.err).toContain('still waits for a runner')
    expect(await calls()).not.toContain('gh pr merge')
    expect(await proofTrees()).toEqual([])
  })

  test('CI green first ends the steps and merges on CI', async () => {
    await queued(`${ciGoesGreen()}; exec sleep 60`)
    const reports = ledger()
    const result = await land([], { ...soon, ...reports.env }).done
    expect(result.code).toBe(0)
    expect(result.err).not.toContain('step-hosts')
    expect(reports.bodies[0]?.ci ?? null).toBeNull()
    expect(await calls()).not.toContain('gh run cancel')
    expect(await proofTrees()).toEqual([])
  })

  test('a step no host takes leaves the land waiting for CI', async () => {
    await queued('exit 75')
    const result = await land([], { ...soon, FACTORY_LAND_QUEUE_MINUTES: '0.02' }).done
    expect(result.err).toContain('land: ci: no proof on the step hosts, waiting for CI:')
    expect(result.err).toContain('still waits for a runner')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a fork's head starts no step", async () => {
    await queued()
    await set('fork', '')
    const result = await land([], { ...soon, FACTORY_LAND_QUEUE_MINUTES: '0.02' }).done
    expect(result.code).toBe(1)
    expect(await offMini()).toEqual([])
  })

  test('a base that requires a status check on the merged head starts no step', async () => {
    await queued()
    await set('rules', '[{"type":"required_status_checks"}]')
    await land([], { ...soon, FACTORY_LAND_QUEUE_MINUTES: '0.02' }).done
    expect(await offMini()).toEqual([])
  })

  test('six jobs green and three queued: only the three queued start, and green ones land the head', async () => {
    const jobs = [1, 2, 3, 4, 5, 6, 7, 8, 9]
    await perJob(
      jobs,
      jobs.map((n) => job(n, n <= 6 ? 'pass' : 'QUEUED')),
    )
    const reports = ledger()
    const result = await land([], { ...soon, ...reports.env }).done
    expect(result.code).toBe(0)
    expect((await offMini()).sort()).toEqual(
      [7, 8, 9].map((n) => `factory slot run --off-mini --name app unit -- make test-unit N=${n}`),
    )
    expect(reports.bodies[0]).toMatchObject({ exitCode: 0, ci: 'step-hosts' })
  })

  test('a CI job that turns green stops its step', async () => {
    await perJob(
      [1, 2],
      [job(1, 'QUEUED'), job(2, 'QUEUED')],
      `case "$*" in *N=1) ${says([job(1, 'pass'), job(2, 'QUEUED')])}; exec sleep 60 ;; esac`,
    )
    const result = await land([], soon).done
    expect(result.err).toContain('step unit N=1 is green in CI: its run on the step hosts is stopped')
    expect(result.err).toContain('land: ci: step-hosts:')
    expect(result.code).toBe(0)
    expect(await proofTrees()).toEqual([])
  })

  test('a red step is left to its CI job, and the head lands once that is green', async () => {
    const later = says([job(1, 'pass'), job(2, 'QUEUED')])
    await perJob(
      [1, 2],
      [job(1, 'QUEUED'), job(2, 'QUEUED')],
      `case "$*" in *N=1) echo "(fail) a broken test"; (sleep 1; ${later}) >/dev/null 2>&1 & exit 2 ;; esac`,
    )
    const result = await land([], soon).done
    expect(result.err).toContain('step unit N=1 is red on')
    expect(result.err).toContain('left to CI (job 1):\n(fail) a broken test')
    expect(result.err).toContain('land: ci: step-hosts:')
    expect(result.code).toBe(0)
  })

  test('a red CI job refuses although its step was green', async () => {
    const red = says([job(1, 'fail'), job(2, 'QUEUED')])
    await perJob(
      [1, 2],
      [job(1, 'QUEUED'), job(2, 'QUEUED')],
      `case "$*" in *N=2) sleep 1; ${red}; exec sleep 60 ;; esac`,
    )
    const result = await land([], soon).done
    expect(result.err).toContain('job 1 fail')
    expect(result.code).toBe(1)
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a gate with a step that is not declared remote is no gate', () => {
    const steps = { unit: { remote: true }, mac: { remote: false } }
    expect(gateOf({ steps, checks: { offMini: ['unit', { step: 'unit', jobs: ['unit (2/2)'] }] } })).toEqual([
      { step: 'unit', make: 'unit', vars: [], jobs: [] },
      { step: 'unit', make: 'unit', vars: [], jobs: ['unit (2/2)'] },
    ])
    expect(gateOf({ steps, checks: { offMini: ['unit', 'mac'] } })).toBeUndefined()
    expect(gateOf({ steps, checks: {} })).toBeUndefined()
  })
})
