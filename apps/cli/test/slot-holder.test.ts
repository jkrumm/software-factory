import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { SlotBody } from '@software-factory/contract'
import { HOLDER_ENV, holderAbove, queuedMs } from '../src/slot-holder.ts'

const CLI = resolve(import.meta.dir, '../bin/factory.ts')
// the limit also pays for starting the CLI twice, which takes seconds on a loaded host
const RUN_LIMIT_MS = 10_000
/** longer than the limit, so a wait counted against it ends the holder */
const HELD_MS = RUN_LIMIT_MS + 1_000

let dir: string
let server: ReturnType<typeof Bun.serve>
/** the ids holding the Apple class */
let apple: Set<string>
/** another repo holds the Apple class until then, counted from the first call that asks for it */
let otherUntil: number | undefined
/** each slot call's name with its row and the row it said it stands under */
let calls: Map<string, { id: string; under: string | undefined }>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'slot-holder-'))
  apple = new Set()
  otherUntil = undefined
  calls = new Map()
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      const id = decodeURIComponent(pathname.split('/')[2] ?? '')
      if (request.method === 'DELETE') {
        apple.delete(id)
        return Response.json({ released: true })
      }
      if (pathname === '/slots/green') return Response.json({ green: null })
      if (pathname.endsWith('/start') || pathname.endsWith('/cost')) return Response.json({ released: true })
      const body = SlotBody.parse(await request.json())
      calls.set(body.name, { id, under: body.under })
      const exclusive = body.name.endsWith('-apple')
      if (exclusive) otherUntil ??= Date.now() + HELD_MS
      const granted = !exclusive || apple.has(id) || (apple.size === 0 && Date.now() >= (otherUntil ?? 0))
      if (exclusive && granted) apple.add(id)
      return Response.json({
        id,
        name: body.name,
        granted,
        slot: granted ? 1 : null,
        leaseMs: 30_000,
        ahead: 0,
        runMs: RUN_LIMIT_MS,
        why: granted ? null : 'an Apple step runs',
        host: 'mini',
        remote: null,
      })
    },
  })
})

afterEach(async () => {
  await server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

/** A lead's wrap named `outer` around a script that asks for the Apple class as `basalt-apple-slot` does. */
async function wrapped(outer: string, step = 'echo built', together = 1) {
  const script = join(dir, 'check.sh')
  const call = `env -u FACTORY_SLOT_ACTIVE bun '${CLI}' slot run --name repo-apple -- ${step}`
  writeFileSync(script, together === 1 ? `${call} || exit $?\n` : `${`${call} &\n`.repeat(together)}wait\n`)
  const proc = Bun.spawn(
    ['bun', CLI, 'slot', 'run', '--name', outer, '--', 'env', 'FACTORY_SLOT_ACTIVE=1', 'sh', script],
    {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        FACTORY_URL: `http://127.0.0.1:${server.port}`,
        FACTORY_TOKEN: 'test',
        FACTORY_SLOT_POLL_MS: '100',
        FACTORY_SLOT_WAIT_MS: '30000',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout, stderr, exitCode }
}

describe('a slot call under another slot run', () => {
  test('an Apple step under its own Apple holder runs in that class instead of waiting for its caller', async () => {
    const run = await wrapped('repo make check-apple')
    expect(run.stderr).toContain('runs in the Apple slot its caller already holds')
    expect(run.stdout).toContain('built')
    expect(run.exitCode).toBe(0)
  }, 60_000)

  test('a nested call that stands in the line names the slot above it', async () => {
    otherUntil = 0
    await wrapped('repo make check')
    expect(calls.get('repo make check')?.under).toBeUndefined()
    expect(calls.get('repo-apple')?.under).toBe(calls.get('repo make check')?.id)
  }, 60_000)

  test('two Apple steps under one holder take turns', async () => {
    // mkdir fails while the other step is inside
    const run = await wrapped('repo make check-apple', `sh -c 'mkdir only && sleep 1 && rmdir only && echo built'`, 2)
    expect(run.stdout.match(/built/g)).toHaveLength(2)
    expect(run.stderr).not.toContain('File exists')
  }, 60_000)

  test('a nested wait for the Apple class is not counted against the run limit above it', async () => {
    const run = await wrapped('repo make check')
    expect(run.stderr).toContain('queued for a test slot')
    expect(run.stdout).toContain('built')
    expect(run.exitCode).toBe(0)
  }, 60_000)

  test('only a descendant of the holder is under it, and a listing that fails is said', async () => {
    const env = { [HOLDER_ENV]: JSON.stringify({ pid: 42, turn: join(dir, 'apple-42.lock'), waits: dir }) }
    const row = (pid: number, ppid: number) => ({ pid, ppid, rssKib: 0, cpuSeconds: 0, command: '' })
    const under = await holderAbove({ env, list: async () => [row(process.pid, 7), row(7, 42), row(42, 1)] })
    expect(under.kind).toBe('held')
    // the late simulator shutdown: its parent is gone
    const left = await holderAbove({ env, list: async () => [row(process.pid, 1), row(42, 1)] })
    expect(left.kind).toBe('none')
    expect((await holderAbove({ env, list: async () => null })).kind).toBe('unread')
  })

  test('waits that overlap count once, and notes that cannot be read are said', () => {
    writeFileSync(join(dir, '1-a'), '1000 3000')
    writeFileSync(join(dir, '1-b'), '2000 4000')
    writeFileSync(join(dir, '1-c'), '5000 9000')
    expect(queuedMs({ dir, since: 1_500, now: 6_000 })).toEqual({ ms: 3_500 })
    expect(queuedMs({ dir: join(dir, 'gone'), since: 0, now: 1 })).toHaveProperty('unread')
  })
})
