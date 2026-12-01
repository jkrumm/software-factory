import { afterAll, beforeAll, expect, test } from 'bun:test'
import { AdmitAnswer } from '@software-factory/contract'
import { issueOf } from '../flow.ts'
import { setProcesses } from '../host.ts'
import { type Lab, startLab } from '../planning/lab.ts'
import { runLoop } from '../loops/support.ts'

/**
 * The loop closed end to end: the real host loop costs three finished leads of a repo by their worktrees and writes the
 * lead samples (nothing is seeded into `lead_samples`), and admission reads what it wrote: the repo's learned cost drops its
 * lane's 18 GiB, so two leads of the lane start on a 32 GiB host.
 */
let lab: Lab

beforeAll(async () => {
  lab = await startLab({
    repos: {
      heavy: {
        project: 'apiVersion: factory/v2\nname: heavy\nleads: 3\nlanes: { sim: { leads: 3, memory: 18GiB } }\n',
      },
    },
    accounts: [{ id: 'a' }, { id: 'b' }],
    env: { FACTORY_LOOP_HOST_MS: '3600000' },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const sql = () => lab.world.db.sql

test('lead samples written by the host loop, under the project name, are what admission reads', async () => {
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
  // the server shares one `ps` between readers for 10 s: the table the lab started with must age out
  await Bun.sleep(10_500)
  const ran = await runLoop(lab, 'host')
  expect(ran.error).toBeNull()
  expect(await sql()`SELECT DISTINCT repo FROM factory.lead_samples`).toEqual([{ repo: 'heavy' }])
  expect((await sql()`SELECT count(DISTINCT worktree)::int AS n FROM factory.lead_samples`)[0]?.n).toBe(3)

  // the processes are gone; 32 GiB host, 50 % in use
  await setProcesses(lab.world.bin, [])
  await sql()`DELETE FROM factory.host_samples`
  await sql()`
    INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
    VALUES (now(), 1, 1000, 500, 100, 0, 1)`

  const file = async (title: string) => {
    const filed = await lab.cli(['issue', 'new', '--repo', 'heavy', '--title', title, '--lane', 'sim', '--key', title])
    expect(filed.code).toBe(0)
    const issue = issueOf(filed.json)
    expect((await lab.cli(['planning', 'settle', '--body', JSON.stringify({ issue, after: [] })])).code).toBe(0)
    return issue
  }
  const heavy = [await file('a heavy lead'), await file('a second heavy lead')]
  expect((await lab.cli(['capacity', 'refresh'])).code).toBe(0)
  const result = await lab.cli(['capacity', 'admit'])
  expect(result.code).toBe(0)
  const answer = AdmitAnswer.parse(result.json)
  // without the learned cost the lane's 18 GiB a lead would let one start: 36 GiB reserved is over the memory ceiling
  expect(answer.admitted.map((a) => a.issue)).toEqual(heavy)
  expect(JSON.stringify(answer)).not.toContain(root)
}, 60_000)
