import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ReadIssueDetail } from '@software-factory/contract'

const BIN = join(import.meta.dir, '..', 'bin', 'factory.ts')

// a recorded `issue show` answer; the recording is older than `short`
const recorded = JSON.parse(
  readFileSync(new URL('./fixtures/issue-show/queued-5248.json', import.meta.url), 'utf8'),
) as { title: string }
const issue = ReadIssueDetail.parse({ short: recorded.title, ...recorded })

interface Seen {
  call: string
  authorization: string | null
}
const seen: Seen[] = []

function answer(request: Request): Response {
  const { pathname } = new URL(request.url)
  seen.push({ call: `${request.method} ${pathname}`, authorization: request.headers.get('authorization') })
  if (pathname === '/v1/issues/5248') return Response.json(issue)
  if (request.method === 'PUT' && pathname.startsWith('/slots/')) {
    const id = pathname.split('/')[2]
    return Response.json({ id, name: 'x', granted: true, slot: 1, leaseMs: 30_000, ahead: 0, runMs: 60_000 })
  }
  return Response.json({ released: true })
}

let dir = ''
let socket = ''
let asked = ''
const servers: { stop(closeActive?: boolean): unknown }[] = []

const serve = () => servers.push(Bun.serve({ unix: socket, fetch: answer }))

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-api-socket-')
  socket = join(dir, 'api.sock')
  asked = join(dir, 'secrets-run.asked')
  // a host that could resolve a token: a release's env template and a `secrets-run` that says it was asked
  await mkdir(join(dir, '.software-factory', 'current'), { recursive: true })
  await writeFile(
    join(dir, '.software-factory', 'current', '.env.tpl'),
    'FACTORY_TOKEN=op://vault/item/owner\nFACTORY_AGENT_TOKEN=op://vault/item/agent\n',
  )
  await mkdir(join(dir, 'bin'))
  await writeFile(join(dir, 'bin', 'secrets-run'), `#!/bin/sh\necho asked >> "${asked}"\necho resolved\n`)
  await chmod(join(dir, 'bin', 'secrets-run'), 0o755)
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

beforeEach(() => {
  seen.length = 0
})

afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true)
  await rm(socket, { force: true })
})

/** `factory <argv>` as its own process, with nothing of this process's environment but the PATH. */
async function factory(env: Record<string, string>, ...argv: string[]) {
  const proc = Bun.spawn([process.execPath, BIN, ...argv], {
    cwd: dir,
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      HOME: dir,
      FACTORY_DEPLOY_LOCK_DIR: join(dir, 'locks'),
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  return { code, out, err }
}

const overSocket = (...argv: string[]) => factory({ FACTORY_API_SOCKET: socket }, ...argv)

const calls = () => seen.map((one) => one.call)
const bearers = () => [...new Set(seen.map((one) => one.authorization))]
const resolved = () =>
  stat(asked).then(
    () => true,
    () => false,
  )

describe('factory over FACTORY_API_SOCKET', () => {
  test('issue show, a slot run and a merge window go over the socket with no token', async () => {
    serve()
    const shown = await overSocket('issue', 'show', '5248', '--format', 'json')
    expect(shown).toMatchObject({ code: 0 })
    expect((JSON.parse(shown.out) as { title: string }).title).toBe(recorded.title)
    expect(await overSocket('slot', 'run', '--name', 'x', '--', 'true')).toMatchObject({ code: 0 })
    expect(await overSocket('deploy-lock', '--project', 'p', '--', 'true')).toMatchObject({ code: 0 })
    expect(await overSocket('merge-lock', '--project', 'p', '--', 'true')).toMatchObject({ code: 0 })
    expect(calls()).toContain('GET /v1/issues/5248')
    expect(calls().some((call) => call.startsWith('PUT /slots/'))).toBe(true)
    expect(calls()).toContain('POST /merge-windows')
    expect(bearers()).toEqual([null])
    expect(await resolved()).toBe(false)
  })

  test('slot run --off-mini runs over the socket, where the grant reads as one on the mini', async () => {
    serve()
    const ran = await overSocket('slot', 'run', '--off-mini', '--name', 'x', '--', 'echo', 'here')
    expect(ran).toMatchObject({ code: 0 })
    expect(ran.out).toContain('here')
  })

  test('the socket wins over FACTORY_URL, and a token in the environment is not sent', async () => {
    serve()
    const env = { FACTORY_API_SOCKET: socket, FACTORY_URL: 'http://127.0.0.1:1', FACTORY_TOKEN: 'owner-t' }
    expect(await factory(env, 'issue', 'show', '5248')).toMatchObject({ code: 0 })
    expect(bearers()).toEqual([null])
  })

  test('a socket that is gone for 2 s is waited for', async () => {
    const call = overSocket('issue', 'show', '5248')
    await Bun.sleep(2_000)
    serve()
    expect(await call).toMatchObject({ code: 0 })
    expect(calls()).toEqual(['GET /v1/issues/5248'])
  })

  test('a server that stays away is named by the socket', async () => {
    const env = { FACTORY_API_SOCKET: socket, FACTORY_RESTART_WAIT_MS: '0' }
    const gone = await factory(env, 'issue', 'show', '5248')
    expect(gone.code).toBe(7)
    expect(gone.err).toContain(socket)
  })

  test('without the variable the call goes to FACTORY_URL with the token', async () => {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: answer })
    servers.push(server)
    const env = { FACTORY_URL: server.url.href, FACTORY_TOKEN: 'owner-t' }
    expect(await factory(env, 'issue', 'show', '5248')).toMatchObject({ code: 0 })
    expect(seen).toEqual([{ call: 'GET /v1/issues/5248', authorization: 'Bearer owner-t' }])
  })
})
