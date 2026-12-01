import { afterAll, beforeAll, expect, test } from 'bun:test'
import { AdmitAnswer } from '@software-factory/contract'
import { TOKENS } from '../harness.ts'
import { type Lab, startLab } from '../planning/lab.ts'

/**
 * The learned lead cost through the CLI: it keeps no lead out, and `factory capacity relearn` sets the point it is learned
 * from. The lead samples are seeded rows, with the project name as `repo` as the host loop writes it
 * (`loop-closes.test.ts` runs the host loop itself); the host loop is kept from writing its own.
 */
let lab: Lab

beforeAll(async () => {
  lab = await startLab({
    repos: { heavy: { project: 'apiVersion: factory/v2\nname: heavy\nleads: 3\n' } },
    accounts: [{ id: 'a' }, { id: 'b' }],
    env: { FACTORY_LOOP_HOST_MS: '3600000' },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const sql = () => lab.world.db.sql
const queued = async (title: string) => {
  const issue = await lab.file('heavy', title)
  expect((await lab.cli(['planning', 'settle', '--body', JSON.stringify({ issue, after: [] })])).code).toBe(0)
  return issue
}

test('a lead learned to take more than the host has free is admitted; a relearn point is set and said', async () => {
  // three past attempts of 18000 MiB each
  for (const index of [0, 1, 2]) {
    await sql()`
      INSERT INTO factory.lead_samples (at, worktree, repo, issue, attempt, rss_mib, procs)
      VALUES (now() - ${index + 1} * interval '1 day', ${`/wt/heavy-${index}`}, 'heavy', ${9000 + index}, 1, 18000, 5)`
  }
  // 32 GiB, 55 % in use: 14.4 GiB free, and the memory reading under its ceilings
  await sql()`DELETE FROM factory.host_samples`
  await sql()`
    INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
    VALUES (now(), 1, 1000, 550, 100, 0, 1)`

  const issues = [await queued('a heavy lead'), await queued('a second heavy lead')]
  expect((await lab.cli(['capacity', 'refresh'])).code).toBe(0)
  const admitted = await lab.cli(['capacity', 'admit'])
  expect(admitted.code).toBe(0)
  expect(AdmitAnswer.parse(admitted.json).admitted.map((a) => a.issue)).toEqual(issues)

  const set = await lab.cli(['capacity', 'relearn', '--repo', 'heavy'])
  expect(set.code).toBe(0)
  expect(set.json).toMatchObject({ repo: 'heavy', setBy: 'owner' })
  // no attempt follows the point: fewer than three, and the queue order says so
  const order = (await lab.cli(['queue', 'order'])).json as { notes: string[] }
  expect(order.notes.some((n) => n.startsWith('heavy: lead cost learned from after the relearn point'))).toBe(true)

  const future = await lab.cli(['capacity', 'relearn', '--repo', 'heavy', '--at', '2999-01-01T00:00:00Z'])
  expect(future.code).not.toBe(0)

  // a lead's token may set a point too (an Issue's own ship step), recorded as the agent, but not admit
  const lead = await lab.cli(['capacity', 'relearn', '--repo', 'heavy'], { FACTORY_TOKEN: TOKENS.agent })
  expect(lead.code).toBe(0)
  expect(lead.json).toMatchObject({ repo: 'heavy', setBy: 'agent' })
  expect((await lab.cli(['capacity', 'admit'], { FACTORY_TOKEN: TOKENS.agent })).code).toBe(3)
}, 60_000)
