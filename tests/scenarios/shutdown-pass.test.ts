import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { LoopRunReply } from '@software-factory/contract'
import { bearer } from './harness.ts'
import { type Lab, startLab } from './planning/lab.ts'
import { patient } from './patience.ts'

/**
 * A stop while a hygiene pass waits on a child of its sweep, with the request that asked for the pass and a change stream in
 * flight: the pass ends its child and returns, the request is answered, the stream closes, and the stop takes seconds.
 */
let lab: Lab
let dir: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-stop-scenario-')
  lab = await startLab({
    leads: true,
    repos: {
      slow: {
        project: [
          'apiVersion: factory/v2',
          'name: slow',
          'hygiene:',
          '  check: false',
          '  reason: this scenario sweeps one slow probe',
          '  probes:',
          '    - name: slow',
          '      target: slow',
          '',
        ].join('\n'),
      },
    },
    env: { FACTORY_DATA_DIR: join(dir, 'data'), FACTORY_HYGIENE_EVERY_MS: String(7 * 24 * 3_600_000) },
  })
  // the recipe's own child, so the pid it leaves is a grandchild of the server's: only a kill of the group reaches it
  await lab.commit('slow', {
    Makefile: `slow:\n\t@sleep 300 & echo $$! > ${join(dir, 'sleep.pid')}; wait\n`,
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
  await rm(dir, { recursive: true, force: true })
})

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function until(what: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + patient(60_000)
  while (!what()) {
    if (Date.now() > deadline) throw new Error(`${label} never happened:\n${lab.server.output()}`)
    await Bun.sleep(50)
  }
}

test('a stop during a hygiene pass that waits on a child ends the pass, answers the request in flight and exits 0', async () => {
  const stream = await fetch(`${lab.server.url}/v1/stream`, { headers: bearer() })
  const reader = (stream.body as ReadableStream<Uint8Array>).getReader()
  await reader.read()
  const run = lab.cli(['loop', 'run', 'hygiene'])
  const pidFile = join(dir, 'sleep.pid')
  await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '', 'the slow probe')
  const child = Number(readFileSync(pidFile, 'utf8').trim())
  expect(alive(child)).toBe(true)

  const started = Date.now()
  const stopped = lab.server.stop()
  const streamEnded = (async () => {
    while (!(await reader.read()).done);
    return Date.now() - started
  })()

  expect(await stopped).toBe(0)
  expect(Date.now() - started).toBeLessThan(10_000)
  expect(await streamEnded).toBeLessThan(patient(2_000))
  expect(lab.server.output()).not.toContain('still running after')
  expect(lab.server.output()).not.toContain('took too long')

  const answered = await run
  expect(answered.err).toBe('')
  expect(LoopRunReply.parse(answered.json)).toMatchObject({ summary: 'stopped with the server', error: null })
  await until(() => !alive(child), "the end of the probe's child")

  // a pass the stop ended is no pass: nothing of it is recorded, so the next boot finds the loop and the project due
  const sql = lab.world.db.sql
  expect(await sql`SELECT 1 FROM factory.hygiene_passes`).toHaveLength(0)
  expect(await sql`SELECT 1 FROM factory.loop_passes WHERE loop = 'hygiene'`).toHaveLength(0)
}, 120_000)
