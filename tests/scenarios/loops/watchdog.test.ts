import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { factory, type ServerProcess, startServer } from '../harness.ts'
import { fileIssue } from '../flow.ts'
import { patient } from '../patience.ts'
import { type Lab, startLab } from '../planning/lab.ts'
import { callsOf, runLoop } from './support.ts'

/**
 * The watchdog against the real server process: a short hang limit, a slow agw (every judgment takes longer than the limit)
 * and a `ps` that does not answer (the reaper's pass). The second server is the boot after the watchdog's exit.
 */
const REPO = 'software-factory'
const LIMIT_MS = 4_000
const AGW_DELAY_MS = 7_000

let lab: Lab
let home: string
let next: ServerProcess | null = null

const left = () => join(lab.world.bin, 'data', 'watchdog-exit.json')
const marks = () => join(home, '.local', 'state', 'devhost', 'deliberate-restart', 'com.jkrumm.software-factory')

beforeAll(async () => {
  home = await mkdtemp('/tmp/factory-watchdog-home-')
  lab = await startLab({
    leads: true,
    repos: { [REPO]: { project: `apiVersion: factory/v2\nname: ${REPO}\nleads: 8\n` } },
    env: { HOME: home, FACTORY_PASS_HANG_MS: String(LIMIT_MS), FACTORY_FAKE_AGW_DELAY_MS: String(AGW_DELAY_MS) },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await next?.stop()
  await lab.stop()
  await rm(home, { recursive: true, force: true })
})

test('a pass inside an open agw call past the limit does not end the process', async () => {
  await fileIssue(lab, { repo: REPO, title: 'A slow judgment is not a hang' })
  const started = Date.now()
  const ran = await runLoop(lab, 'triage')
  expect(ran.error).toBeNull()
  expect(Date.now() - started).toBeGreaterThan(LIMIT_MS)
  expect((await callsOf(lab, 'factory-triage')).length).toBeGreaterThan(0)
  expect(lab.server.proc.exitCode).toBeNull()
  expect(await Bun.file(left()).exists()).toBe(false)
}, 90_000)

test('a pass that never resolves ends the process; the next boot takes the file and self-watch reports pass_hung', async () => {
  await writeFile(join(lab.world.bin, 'host', 'ps-env.hang'), '')
  const asked = lab.cli(['loop', 'run', 'reaper'])
  const code = await Promise.race([
    lab.server.exited(),
    Bun.sleep(patient(60_000)).then(() => {
      throw new Error(`the server did not end:\n${lab.server.output()}`)
    }),
  ])
  await asked
  expect(code).toBe(0)
  expect(lab.server.output()).toContain('watchdog: a reaper pass')
  const record = JSON.parse(await readFile(left(), 'utf8')) as { loop: string; since: string; at: string }
  expect(record.loop).toBe('reaper')
  expect(Date.parse(record.at) - Date.parse(record.since)).toBeGreaterThanOrEqual(LIMIT_MS)
  expect((await readFile(marks(), 'utf8')).trim()).toMatch(/^\d+$/)
  await rm(join(lab.world.bin, 'host', 'ps-env.hang'))

  next = await startServer(lab.world, { env: { HOME: home, FACTORY_REPO_ROOTS: lab.root, FACTORY_GRACE_MS: '0' } })
  expect(await Bun.file(left()).exists()).toBe(false)
  const run = await factory(lab.world, ['loop', 'run', 'selfwatch'], { FACTORY_URL: next.url })
  expect(run.code).toBe(0)
  const filed = (await lab.world.db.sql`
    SELECT repo, text FROM factory.intake_signals WHERE text LIKE 'Self-watch pass_hung (%'`) as {
    repo: string
    text: string
  }[]
  expect(filed.map((signal) => signal.repo)).toEqual([REPO])
  expect(filed[0]?.text).toContain('reaper')
}, 150_000)
