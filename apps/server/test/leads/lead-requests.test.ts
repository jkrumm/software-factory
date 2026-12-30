import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LeadRequestAnswer, LeadRequestLog } from '@software-factory/contract'
import { hcRequestTerminals } from '../../src/adapters/hc/request-terminals.ts'
import { leadRequestFiles } from '../../src/adapters/leads/request-files.ts'
import type { HookHandlers, SocketListener } from '../../src/adapters/socket/listener.ts'
import { createApp } from '../../src/api/app.ts'
import type { LeadRoutes } from '../../src/api/leads.ts'
import { type LeadRequests, leadRequests } from '../../src/app/lead-requests.ts'
import { openRemoteLeadSocket } from '../../src/compose-remote-lead.ts'
import type { LeadAttempt } from '../../src/domains/leads/ports.ts'
import { issueId } from '../../src/kernel/ids.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

/** Bytes of no text encoding among them: what the lead reads is what the command wrote. */
const OUTPUT = 'land: ci: refused: red \\303\\274\\377\\n'
const OUTPUT_BYTES = Buffer.from([...Buffer.from('land: ci: refused: red '), 0xc3, 0xbc, 0xff, 0x0a])

let base: string
let socket: SocketListener
let requests: LeadRequests
let path: string
/** what the fake checkouts and herdr-core saw */
const seen: string[] = []
let failBack = false

/** `hc connect`: the RPC lines on stdin; `terminal.run` starts the argv for real, `list` says whether it still runs. */
const FAKE_HC = `#!/usr/bin/env bun
const dir = process.env.FAKE_HC_DIR ?? import.meta.dir
const lines = (await Bun.stdin.text()).trim().split('\\n').map((line) => JSON.parse(line))
const { id, method, params } = lines[1]
const runs = dir + '/runs.json'
const all = await Bun.file(runs).json().catch(() => [])
const live = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
let result = {}
if (method === 'terminal.run') {
  const child = Bun.spawn(params.argv, { cwd: params.cwd, env: { ...process.env, ...params.env }, stdio: ['ignore', 'ignore', 'ignore'] })
  child.unref()
  all.push({ address: 't' + (all.length + 1), pid: child.pid, key: params.labels['factory.request'], params })
  await Bun.write(runs, JSON.stringify(all))
}
if (method === 'terminal.list')
  result = { terminals: all.filter((t) => t.key === params.labels['factory.request']).map((t) => ({ address: t.address, state: live(t.pid) ? 'live' : 'finished' })) }
console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
`

/** `factory` in the twin: says what it was started with, waits until it may end, prints the red land and exits 7. */
const FAKE_FACTORY = `#!/bin/sh
dir=$(dirname "$0")
printf '%s|%s|%s|%s\\n' "$*" "$(pwd)" "\${FACTORY_SESSION:-}" "\${FACTORY_TOKEN:-}" >> "$dir/started"
while [ ! -f "$dir/go" ]; do sleep 0.05; done
printf '${OUTPUT}'
exit 7
`

const row = (): LeadAttempt => ({ host: 'vps', repoPath: base, branch: 'factory/10-2' }) as unknown as LeadAttempt

const hooks: HookHandlers = {
  event: async () => ok({ recorded: true, reacted: null }),
  stopCheck: async () => err(portError('gone', 'unused')),
}

beforeAll(async () => {
  base = mkdtempSync('/tmp/factory-requests-')
  writeFileSync(join(base, 'hc'), FAKE_HC)
  writeFileSync(join(base, 'factory'), FAKE_FACTORY)
  chmodSync(join(base, 'hc'), 0o755)
  chmodSync(join(base, 'factory'), 0o755)
  requests = leadRequests({
    checkouts: {
      twin: async () => {
        seen.push('twin')
        return ok({ path: base, head: 'a'.repeat(40) })
      },
      giveBack: async () => {
        seen.push('giveBack')
        return failBack
          ? err(portError('gone', 'the link is down'))
          : ok({ ref: 'refs/factory/back/10-2', sha: 'b'.repeat(40) })
      },
    },
    terminals: hcRequestTerminals({ bin: join(base, 'hc') }),
    files: leadRequestFiles(join(base, 'data')),
    attempt: async () => ok(row()),
    agentToken: 'agent-token',
    apiUrl: 'http://127.0.0.1:1',
    factoryBin: join(base, 'factory'),
    path: process.env.PATH ?? '',
    now: () => new Date(),
    retryMs: 1,
  })
  const app = createApp({
    tokens: { owner: 'owner-token-0123456789' },
    health: { read: () => Promise.reject(new Error('unused')) },
    leads: { requests } as unknown as LeadRoutes,
    log: () => {},
  })
  path = join(base, 'a.sock')
  socket = await openRemoteLeadSocket({
    path,
    lead: { issue: issueId(10), attempt: 2, repo: 'mine' },
    app,
    hooks,
    fetchBranch: async () => ok(undefined),
  })
})

afterAll(async () => {
  writeFileSync(join(base, 'go'), '')
  await socket.stop()
  rmSync(base, { recursive: true, force: true })
})

const call = (method: string, url: string, body?: unknown) =>
  fetch(`http://localhost${url}`, {
    unix: path,
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })

const ASK = '/v1/issues/issue_10/requests'

async function readAll(asked: { id: string; kind: string }) {
  const chunks: Buffer[] = []
  for (let offset = 0; ;) {
    const response = await call('GET', `${ASK}/${asked.kind}?id=${asked.id}&offset=${offset}`)
    const log = LeadRequestLog.parse(await response.json())
    chunks.push(Buffer.from(log.data, 'base64'))
    offset = log.next
    if (!log.running) return { output: Buffer.concat(chunks), log }
    await Bun.sleep(50)
  }
}

const started = () =>
  existsSync(join(base, 'started')) ? readFileSync(join(base, 'started'), 'utf8').trim().split('\n') : []

describe('a lead on another machine asks the mini to land', () => {
  test('a body naming another repo, command or directory is refused and starts nothing', async () => {
    for (const extra of [{ repo: 'other' }, { command: 'rm' }, { cwd: '/tmp' }]) {
      expect((await call('POST', ASK, { kind: 'land', flags: [], ...extra })).status).toBe(422)
    }
    for (const flags of [['--project', 'other'], ['--log', '/tmp/x'], ['--project=other'], ['status']]) {
      expect((await call('POST', ASK, { kind: 'land', flags })).status).toBe(409)
    }
    expect((await call('POST', ASK, { kind: 'deploy', flags: [], project: 'other' })).status).toBe(409)
    expect((await call('POST', ASK, { kind: 'deploy', flags: ['--allow-red'] })).status).toBe(409)
    expect((await call('POST', '/v1/issues/issue_11/requests', { kind: 'land', flags: [] })).status).toBe(403)
    expect(seen).toEqual([])
    expect(started()).toEqual([])
  })

  test('one land runs at a time, a repeat attaches, and the red output and exit code arrive as written', async () => {
    const first = LeadRequestAnswer.parse(
      await (await call('POST', ASK, { kind: 'land', flags: ['--allow-red'] })).json(),
    )
    const second = LeadRequestAnswer.parse(await (await call('POST', ASK, { kind: 'land', flags: [] })).json())
    expect(second).toEqual({ ...first, attached: true })
    expect(await requests.runs(10, 2)).toBe(true)
    expect((await call('POST', ASK, { kind: 'deploy', flags: [] })).status).toBe(409)
    writeFileSync(join(base, 'go'), '')
    const done = await readAll(first)
    expect(done.output).toEqual(OUTPUT_BYTES)
    expect(done.log).toMatchObject({
      exit: 7,
      notice: null,
      written: { ref: 'refs/factory/back/10-2', sha: 'b'.repeat(40) },
    })
    expect(seen).toEqual(['twin', 'giveBack'])
    expect(await requests.runs(10, 2)).toBe(false)
    // one start, in the twin, with the agent token and no lead's session: nothing is handed over
    expect(started()).toHaveLength(1)
    const [args, cwd, session, token] = (started()[0] ?? '').split('|')
    expect([args, session, token]).toEqual(['land --allow-red', '', 'agent-token'])
    expect(cwd).toEndWith(base.split('/').at(-1) ?? '')
  })

  test('the deploy command is the server’s own, under the deploy lock in the main checkout', async () => {
    const asked = LeadRequestAnswer.parse(
      await (await call('POST', ASK, { kind: 'deploy', flags: [], project: 'mine' })).json(),
    )
    await readAll(asked)
    expect(started()[1]?.split('|')[0]).toBe(`deploy-lock --project mine -- make -B -C ${base} deploy`)
  })

  test('a land nobody reads is settled by the tick, and branches that cannot be written back are said', async () => {
    failBack = true
    const asked = LeadRequestAnswer.parse(await (await call('POST', ASK, { kind: 'land', flags: [] })).json())
    for (let i = 0; i < 200 && (await requests.runs(10, 2)); i++) {
      await requests.settleAll()
      await Bun.sleep(50)
    }
    failBack = false
    const done = await readAll(asked)
    expect(done.log.notice).toContain('the link is down')
    expect(done.log.exit).toBe(7)
  })

  test('a land takes its own project by name and no other', async () => {
    const asked = LeadRequestAnswer.parse(
      await (await call('POST', ASK, { kind: 'land', flags: ['--project', 'mine', '--allow-red'] })).json(),
    )
    await readAll(asked)
    expect(started().at(-1)?.split('|')[0]).toBe('land --project mine --allow-red')
  })
})
