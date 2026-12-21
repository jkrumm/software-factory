import { afterAll, beforeAll, expect, test } from 'bun:test'
import { CapacityLoopModel } from '@software-factory/contract'
import { setProcesses } from '../host.ts'
import { type Lab, startLab } from '../planning/lab.ts'
import { runLoop } from '../loops/support.ts'

/**
 * The lead cost end to end: the real host loop costs three finished leads of a repo by their worktrees and writes the
 * lead samples (nothing is seeded into `lead_samples`), and the capacity read reports them under the project's name.
 */
let lab: Lab

beforeAll(async () => {
  lab = await startLab({
    repos: {
      heavy: {
        project: 'apiVersion: factory/v2\nname: heavy\nleads: 3\n',
      },
    },
    env: { FACTORY_LOOP_HOST_MS: '3600000', FACTORY_PS_CACHE_MS: '0' },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const sql = () => lab.world.db.sql

test('lead samples written by the host loop, under the project name, are what the capacity read reports', async () => {
  const root = lab.root
  const peaksGib = [14, 15, 16]
  const worktrees: string[] = []
  for (const index of peaksGib.keys()) {
    const issue = await lab.file('heavy', `a finished heavy lead ${index}`)
    // an Issue of a second directory names the absolute path: the sample must still carry the project's name
    if (index === 2) await sql()`UPDATE factory.issues SET repo = ${`${root}/heavy`} WHERE id = ${issue}`
    const worktree = `${root}/.claude/worktrees/heavy-${index}`
    worktrees.push(worktree)
    await sql()`
      INSERT INTO factory.lead_attempts (issue_id, attempt, branch, worktree_path, repo_path, first_try_at)
      VALUES (${issue}, 1, ${`factory/${index}-1`}, ${worktree}, ${`${root}/heavy`}, now())`
  }
  await setProcesses(
    lab.world.bin,
    worktrees.map((cwd, index) => {
      const kib = (peaksGib[index] ?? 0) * 1024 * 1024
      // `top` lists them: the class snapshot, which tells a slot run apart, is what lead rows need
      return { pid: 6001 + index, ppid: 1, rssKib: kib, footprintKib: kib, cwd }
    }),
  )
  // the lab's server reads its `ps` with no cache (FACTORY_PS_CACHE_MS=0): the table set above is the one the loop reads
  const ran = await runLoop(lab, 'host')
  expect(ran.error).toBeNull()
  expect(await sql()`SELECT DISTINCT repo FROM factory.lead_samples`).toEqual([{ repo: 'heavy' }])
  expect((await sql()`SELECT count(DISTINCT worktree)::int AS n FROM factory.lead_samples`)[0]?.n).toBe(3)

  await setProcesses(lab.world.bin, [])
  const read = await lab.cli(['read', 'capacity-loop'])
  expect(read.code).toBe(0)
  expect(CapacityLoopModel.parse(read.json).leadCosts).toEqual([{ repo: 'heavy', attempts: 3, peakMibP80: 16 * 1024 }])
  expect(JSON.stringify(read.json)).not.toContain(root)
}, 60_000)
