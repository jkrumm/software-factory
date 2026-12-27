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

  test('a red step refuses while CI still queues', async () => {
    await queued('echo "(fail) a broken test"; exit 2')
    const result = await land([], soon).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('on the step hosts (exit 2)')
    expect(result.err).toContain('(fail) a broken test')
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

  test('a gate with a step that is not declared remote is no gate', () => {
    const steps = { unit: { remote: true }, mac: { remote: false } }
    expect(gateOf({ steps, checks: { offMini: ['unit'] } })).toEqual([{ step: 'unit', make: 'unit', vars: [] }])
    expect(gateOf({ steps, checks: { offMini: ['unit', 'mac'] } })).toBeUndefined()
    expect(gateOf({ steps, checks: {} })).toBeUndefined()
  })
})
