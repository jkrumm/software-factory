import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import * as z from 'zod'
import { passIssueRows } from '../../apps/server/src/adapters/postgres/issue-rows.ts'
import { startTestCluster, type TestCluster } from '../support/pg.ts'
import { hostEnv, installHost } from './host.ts'
import { patient } from './patience.ts'

/**
 * A TCP port on 127.0.0.1 for a server this process is about to start, never handed out twice by this process. The port is
 * free when it is returned, but its owner binds it later, so the range matters: the kernel's ephemeral ports (32768 and up on
 * Linux, 49152 and up on macOS) are also what an outgoing connection takes, and a port taken that way fails the owner's
 * bind ("Failed to start server. Is port N in use?"). Ports 20000 to 29999 are below both.
 */
const issuedPorts = new Set<number>()
const PORT_RANGE = { low: 20_000, span: 10_000 }

async function isFree(port: number): Promise<boolean> {
  const probe = createServer().listen(port, '127.0.0.1')
  try {
    await once(probe, 'listening')
    return true
  } catch {
    return false
  } finally {
    probe.close()
  }
}

export async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 1_000; attempt++) {
    const port = PORT_RANGE.low + Math.floor(Math.random() * PORT_RANGE.span)
    if (issuedPorts.has(port) || !(await isFree(port))) continue
    issuedPorts.add(port)
    return port
  }
  throw new Error(`no free TCP port in ${PORT_RANGE.low}-${PORT_RANGE.low + PORT_RANGE.span - 1} after 1000 tries`)
}

const ROOT = join(import.meta.dir, '..', '..')
const SERVER_MAIN = join(ROOT, 'apps', 'server', 'src', 'main.ts')
const CLI = join(ROOT, 'apps', 'cli', 'bin', 'factory.ts')
const FAKES = join(import.meta.dir, 'fakes')
const BOOT_TIMEOUT_MS = 20_000

/** The fixed tokens of the six callers: the server in a world knows all of them, the CLI sends one. */
export const TOKENS = {
  owner: 'scenario-owner-token-0001',
  agent: 'scenario-agent-token-0002',
  machine: 'scenario-door-token-0003',
  signal: 'scenario-signal-token-005',
  orchestrator: 'scenario-orchestrator-006',
  read: 'scenario-read-token-00004',
} as const
export type Caller = keyof typeof TOKENS

/** The `Authorization` header of a caller (the owner by default), for a scenario that calls the server directly. */
export const bearer = (caller: Caller = 'owner'): { authorization: string } => ({
  authorization: `Bearer ${TOKENS[caller]}`,
})

const FakeCall = z.object({ tool: z.string(), args: z.array(z.string()) })

/** A private database and a bin directory whose `hc` and `agw` are the fakes. */
export interface World {
  db: TestCluster
  bin: string
  /** every call a fake received, in order */
  calls(): Promise<{ tool: string; args: string[] }[]>
  /**
   * `stop` replays every Issue against its row (`rowDrift`). A scenario that stores facts the machine never could (a
   * version gap) turns it off and says why.
   */
  checkRows: boolean
  stop(): Promise<void>
}

export interface ServerProcess {
  url: string
  port: number
  proc: ReturnType<typeof Bun.spawn>
  /** what the process wrote so far, for a failure message */
  output(): string
  /** the exit code, once the process has ended and everything it wrote is in `output()` */
  exited(): Promise<number>
  stop(): Promise<number>
}

export async function startWorld(): Promise<World> {
  return startWorldOn(await startTestCluster())
}

/** A world on a database that exists already (a copy of live data, a restored dump); `stop` stops it as well. */
export async function startWorldOn(db: TestCluster): Promise<World> {
  const bin = await mkdtemp('/tmp/factory-world-')
  const log = join(bin, 'calls.jsonl')
  for (const tool of ['hc', 'agw']) {
    const shim = join(bin, tool)
    await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${join(FAKES, `${tool}.ts`)}" "$@"\n`)
    await chmod(shim, 0o755)
  }
  await writeFile(log, '')
  await mkdir(join(bin, 'home'))
  await installHost(bin)
  const world: World = {
    db,
    bin,
    checkRows: true,
    calls: async () =>
      (await readFile(log, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map((line) => FakeCall.parse(JSON.parse(line))),
    stop: async () => {
      const drift = world.checkRows ? await rowDrift(db) : null
      await db.stop()
      await rm(bin, { recursive: true, force: true })
      if (drift) throw new Error(drift)
    },
  }
  return world
}

/**
 * A scenario that rewrote stored events (moved their times back, ended a wait early) folds the rows again, as a server's
 * boot does: the row is the fold of the events as they now are.
 */
export async function refoldRows(sql: TestCluster['sql']): Promise<void> {
  await passIssueRows(sql, { repair: true, kept: false })
}

/**
 * Every Issue of the world replayed against its row `factory.issues` (`adapters/postgres/issue-rows.ts`): the folded
 * columns the server wrote must be the fold of the events it stored, and its log must still replay. A row a scenario seeded
 * by hand has none and is not compared, nor are the columns a scenario sets by hand (state, wait reason, version). Null
 * when they agree.
 */
async function rowDrift(db: TestCluster): Promise<string | null> {
  const [schema]: { issues: string | null }[] = await db.sql`SELECT to_regclass('factory.issues')::text AS issues`
  if (!schema?.issues) return null
  const pass = await passIssueRows(db.sql, { repair: false, kept: false })
  const broken = pass.unreplayable.filter((line) => line.filled)
  if (pass.mismatches.length + broken.length === 0) return null
  const lines = [
    ...pass.mismatches.map((line) => `${line.id}: ${line.columns.join(', ')}`),
    ...broken.map((line) => `${line.id}: ${line.detail}`),
  ]
  return `the Issue rows differ from their replay:\n${lines.join('\n')}`
}

/** The environment of a process in the world: the fakes first on PATH, nothing of the host's factory settings. */
function worldEnv(world: World, extra: Record<string, string>): Record<string, string> {
  return {
    PATH: `${world.bin}:${process.env.PATH ?? ''}`,
    // A home of its own: the server reads files there by a fixed path (the metered key's spend snapshot opens the open seat),
    // and a test must not answer by what lies on the host.
    HOME: join(world.bin, 'home'),
    LC_ALL: 'C',
    HC_BIN: join(world.bin, 'hc'),
    // The world's own hook socket, spool and archive, never the host's; and no tick unless a scenario asks for one.
    // Its own data directory too: /health reads the deploy lock there, and the host's may be mid-deploy.
    FACTORY_DATA_DIR: join(world.bin, 'data'),
    FACTORY_SOCKET: join(world.bin, 'hook.sock'),
    FACTORY_SPOOL_DIR: join(world.bin, 'spool'),
    FACTORY_ARCHIVE_DIR: join(world.bin, 'archive'),
    FACTORY_PRETRUST_BIN: '/usr/bin/true',
    FACTORY_TICK_MS: '0',
    // a fresh server paces the notes it types; a scenario does not wait ten seconds for each
    FACTORY_TYPE_GAP_MS: '0',
    FACTORY_AGW_BIN: join(world.bin, 'agw'),
    FACTORY_FAKE_LOG: join(world.bin, 'calls.jsonl'),
    ...hostEnv(world.bin),
    ...extra,
  }
}

async function drain(stream: ReadableStream<Uint8Array>, sink: (text: string) => void): Promise<void> {
  const decoder = new TextDecoder()
  for await (const chunk of stream) sink(decoder.decode(chunk, { stream: true }))
}

/**
 * Starts the real server process on the world's database; `ready: false` returns at once instead of waiting for /health.
 * `clockOffsetMs` moves the server's write clock, which the server honors only in test mode, so it is switched on here.
 */
export async function startServer(
  world: World,
  options: { env?: Record<string, string>; ready?: boolean; clockOffsetMs?: number } = {},
): Promise<ServerProcess> {
  const port = await freePort()
  const proc = Bun.spawn([process.execPath, SERVER_MAIN], {
    cwd: ROOT,
    env: worldEnv(world, {
      DATABASE_URL: world.db.url,
      PORT: String(port),
      FACTORY_VERSION: 'scenario',
      FACTORY_TOKEN: TOKENS.owner,
      FACTORY_AGENT_TOKEN: TOKENS.agent,
      FACTORY_DOOR_TOKEN: TOKENS.machine,
      FACTORY_SIGNAL_TOKEN: TOKENS.signal,
      FACTORY_ORCHESTRATOR_TOKEN: TOKENS.orchestrator,
      FACTORY_READ_TOKEN: TOKENS.read,
      // No Console build in this dir: the listener (a fixed port on the host) stays off unless a scenario asks for it.
      FACTORY_CONSOLE_DIR: join(ROOT, 'tests', 'scenarios', '.no-console'),
      // A scenario's and a seeded Console's leads start at once; the pace has its own tests (apps/server).
      FACTORY_LEAD_PACE: '0',
      ...(options.clockOffsetMs
        ? { FACTORY_TEST_MODE: '1', FACTORY_TEST_CLOCK_OFFSET_MS: String(options.clockOffsetMs) }
        : {}),
      ...options.env,
    }),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let output = ''
  const append = (text: string) => {
    output += text
  }
  const drained = Promise.all([drain(proc.stdout, append), drain(proc.stderr, append)])
  const url = `http://127.0.0.1:${port}`
  const server: ServerProcess = {
    url,
    port,
    proc,
    output: () => output,
    exited: async () => {
      const code = await proc.exited
      await drained
      return code
    },
    stop: async () => {
      if (proc.exitCode === null) proc.kill('SIGTERM')
      return server.exited()
    },
  }
  if (options.ready === false) return server

  const deadline = Date.now() + patient(BOOT_TIMEOUT_MS)
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`the server exited ${proc.exitCode} before it answered:\n${output}`)
    const answered = await fetch(`${url}/health`).then(
      (response) => response.status === 200,
      () => false,
    )
    if (answered) return server
    await Bun.sleep(100)
  }
  proc.kill('SIGKILL')
  throw new Error(`the server did not answer /health within ${BOOT_TIMEOUT_MS} ms:\n${output}`)
}

/**
 * A route the CLI does not carry (the Console's and the door's own: `x-cli.hidden`), called over HTTP as a caller. `code` is 0 for
 * a 2xx answer, else 1; `json` is the body when it is JSON.
 */
export async function route(
  server: { url: string },
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  as: Caller = 'owner',
  body?: object,
): Promise<{ code: number; out: string; err: string; json: Record<string, unknown> | null }> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: { ...bearer(as), ...(body ? { 'content-type': 'application/json' } : {}) },
    // oxlint-disable-next-line unicorn/no-invalid-fetch-options -- method is a union: a GET passes no body, so undefined here
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json: Record<string, unknown> | null = null
  try {
    json = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : null
  } catch {
    // not JSON
  }
  return { code: res.ok ? 0 : 1, out: res.ok ? text : '', err: res.ok ? '' : text, json }
}

/** `route`, but a refusal throws with what the server said. */
export async function mustRoute(
  server: { url: string },
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  as: Caller = 'owner',
  body?: object,
): Promise<unknown> {
  const result = await route(server, method, path, as, body)
  if (result.code !== 0) throw new Error(`${method} ${path} refused: ${result.err}`)
  return result.json
}

/**
 * Runs the generated CLI against a server, as a separate process. It is the owner unless `as` names another caller: an
 * agent or machine token goes in `FACTORY_TOKEN`, the read token in `FACTORY_READ_TOKEN`, and `as: 'none'` sends no token.
 */
export async function factory(
  world: World,
  args: string[],
  env: Record<string, string> = {},
  options: { as?: Caller | 'none' } = {},
): Promise<{ code: number; out: string; err: string }> {
  const as = options.as ?? 'owner'
  const token: Record<string, string> =
    as === 'none' ? {} : as === 'read' ? { FACTORY_READ_TOKEN: TOKENS.read } : { FACTORY_TOKEN: TOKENS[as] }
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    cwd: ROOT,
    env: worldEnv(world, { ...token, ...env }),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out, err }
}
