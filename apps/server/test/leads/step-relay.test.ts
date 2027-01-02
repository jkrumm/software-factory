import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { LeadRequestAnswer, LeadRequestLog } from '@software-factory/contract'
import { hcRequestTerminals } from '../../src/adapters/hc/request-terminals.ts'
import { leadRequestFiles } from '../../src/adapters/leads/request-files.ts'
import { sshLeadCheckouts } from '../../src/adapters/remote/lead-checkout.ts'
import type { HookHandlers, SocketListener } from '../../src/adapters/socket/listener.ts'
import { createApp } from '../../src/api/app.ts'
import type { LeadRoutes } from '../../src/api/leads.ts'
import { type LeadRequests, leadRequests } from '../../src/app/lead-requests.ts'
import { openRemoteLeadSocket } from '../../src/compose-remote-lead.ts'
import type { LeadAttempt, LeadCheckout } from '../../src/domains/leads/ports.ts'
import type { HostLink } from '../../src/kernel/host-link.ts'
import { issueId } from '../../src/kernel/ids.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const IDENTITY = {
  GIT_AUTHOR_NAME: 'lead',
  GIT_AUTHOR_EMAIL: 'lead@example.com',
  GIT_COMMITTER_NAME: 'lead',
  GIT_COMMITTER_EMAIL: 'lead@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
}

/** `hc connect`: `terminal.run` starts the argv for real, `list` says whether it still runs. */
const FAKE_HC = `#!/usr/bin/env bun
const dir = import.meta.dir
const lines = (await Bun.stdin.text()).trim().split('\\n').map((line) => JSON.parse(line))
const { id, method, params } = lines[1]
const runs = dir + '/runs.json'
const all = await Bun.file(runs).json().catch(() => [])
const live = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
let result = {}
if (method === 'terminal.run') {
  const child = Bun.spawn(params.argv, { cwd: params.cwd, env: { ...process.env, ...params.env }, stdio: ['ignore', 'ignore', 'ignore'] })
  child.unref()
  all.push({ address: 't' + (all.length + 1), pid: child.pid, key: params.labels['factory.request'] })
  await Bun.write(runs, JSON.stringify(all))
}
if (method === 'terminal.list')
  result = { terminals: all.filter((t) => t.key === params.labels['factory.request']).map((t) => ({ address: t.address, state: live(t.pid) ? 'live' : 'finished' })) }
console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
`

/** The slot runner: says what it was asked and what the tree holds, waits for `go`, writes a report and exits 3. */
const FAKE_FACTORY = `#!/bin/sh
dir=$(dirname "$0")
printf '%s|%s\\n' "$*" "$(pwd)" >> "$dir/started"
while [ ! -f "$dir/go" ]; do sleep 0.05; done
cat work.txt secret.env
mkdir -p out && echo seen > out/report.txt
echo 'e2e: 1 failed'
exit 3
`

let base: string
let host: string
let repo: string
let socket: SocketListener
let requests: LeadRequests
let port: ReturnType<typeof sshLeadCheckouts>

function sh(cwd: string, ...cmd: string[]): string {
  const done = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...IDENTITY } })
  if (done.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

const link: HostLink = {
  state: () => ({ up: true, since: new Date(0) }),
  run: async (argv) => {
    const done = Bun.spawnSync([...argv], { cwd: host, env: { ...process.env, HOME: host } })
    return ok({ exit: done.exitCode ?? -1, stdout: done.stdout.toString(), stderr: done.stderr.toString() })
  },
  copy: async () => ok(undefined),
  addForward: async () => ok(undefined),
  dropForward: async () => ok(undefined),
}

const hooks: HookHandlers = {
  event: async () => ok({ recorded: true, reacted: null }),
  stopCheck: async () => err(portError('gone', 'unused')),
}

const checkout = (): LeadCheckout => ({ host: 'vps', repo, issue: 7, attempt: 1, branch: 'factory/7-1' })
const hostPath = (path: string) => join(host, 'factory-leads', path)

beforeAll(async () => {
  base = realpathSync(mkdtempSync('/tmp/factory-step-'))
  host = join(base, 'host')
  repo = join(base, 'root', 'proj')
  mkdirSync(join(base, 'bin'))
  mkdirSync(host)
  writeFileSync(
    join(base, 'bin', 'ssh'),
    `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\nshift\n# as on a real host: the sshd does not pass GIT_PROTOCOL on, so git speaks protocol 0\nunset GIT_PROTOCOL\ncd '${host}' && HOME='${host}' exec sh -c "$*"\n`,
  )
  writeFileSync(join(base, 'hc'), FAKE_HC)
  writeFileSync(join(base, 'factory'), FAKE_FACTORY)
  for (const file of ['bin/ssh', 'hc', 'factory']) chmodSync(join(base, file), 0o755)

  const origin = join(base, 'origin.git')
  sh(base, 'git', 'init', '-q', '--bare', '-b', 'main', origin)
  sh(base, 'git', 'clone', '-q', origin, repo)
  writeFileSync(join(repo, '.gitignore'), 'secret.env\nout/\nnode_modules/\n.claude/\n')
  writeFileSync(join(repo, 'work.txt'), 'committed\n')
  sh(repo, 'git', 'add', '-A')
  sh(repo, 'git', 'commit', '-qm', 'one')
  sh(repo, 'git', 'push', '-q', 'origin', 'HEAD:main')
  sh(repo, 'git', 'remote', 'set-head', 'origin', 'main')

  port = sshLeadCheckouts({
    links: () => link,
    target: () => 'vps',
    requestRuns: (issue, attempt, what) => requests.runs(issue, attempt, what),
    ssh: join(base, 'bin', 'ssh'),
  })
  requests = leadRequests({
    checkouts: port,
    steps: {
      declared: async () => ok({ e2e: { make: 'test-e2e', vars: ['GREP'], returns: ['out'] }, shot: { returns: [] } }),
      stepTwin: port.stepTwin,
      stepReturns: port.stepReturns,
    },
    terminals: hcRequestTerminals({ bin: join(base, 'hc') }),
    files: leadRequestFiles(join(base, 'data')),
    attempt: async () => ok({ host: 'vps', repoPath: repo, branch: 'factory/7-1' } as unknown as LeadAttempt),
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
  socket = await openRemoteLeadSocket({
    path: join(base, 'a.sock'),
    lead: { issue: issueId(7), attempt: 1, repo: 'proj' },
    app,
    hooks,
    fetchBranch: async () => ok(undefined),
  })
  expect((await port.open(checkout())).ok).toBe(true)
})

afterAll(async () => {
  writeFileSync(join(base, 'go'), '')
  await socket.stop()
  rmSync(base, { recursive: true, force: true })
})

const call = (method: string, url: string, body?: unknown) =>
  fetch(`http://localhost${url}`, {
    unix: join(base, 'a.sock'),
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })

const ASK = '/v1/issues/issue_7/requests'
const started = () =>
  existsSync(join(base, 'started')) ? readFileSync(join(base, 'started'), 'utf8').trim().split('\n') : []

/** As the CLI pushes it: the worktree with an edit no commit of the branch holds and the carried, ignored file. */
function snapshot(work = 'uncommitted\n'): { sha: string; tree: string } {
  const clone = hostPath('work/7-1')
  writeFileSync(join(clone, 'work.txt'), work)
  writeFileSync(join(clone, 'secret.env'), 'carried\n')
  sh(clone, 'git', 'add', '-A')
  sh(clone, 'git', 'add', '-f', 'secret.env')
  const tree = sh(clone, 'git', 'write-tree')
  const sha = sh(clone, 'git', 'commit-tree', tree, '-p', 'HEAD', '-m', 'snapshot')
  sh(clone, 'git', 'reset', '-q')
  sh(clone, 'git', 'push', '-q', 'origin', `+${sha}:refs/factory/steps/7-1`)
  sh(clone, 'git', 'checkout', '-q', 'work.txt')
  return { sha, tree }
}

const ask = (step: { name: string; vars: Record<string, string>; sha: string; tree: string }) =>
  call('POST', ASK, { kind: 'step', flags: [], step })

describe('a lead on another machine asks the mini to run a step', () => {
  test('a step or variable the default branch does not declare is refused and nothing runs', async () => {
    const shot = snapshot()
    const refused: Parameters<typeof ask>[0][] = [
      { ...shot, name: 'deploy', vars: {} },
      { ...shot, name: 'e2e', vars: { PATH: '/x' } },
      { ...shot, name: 'constructor', vars: {} },
    ]
    for (const asked of refused) {
      expect((await ask(asked)).status).toBe(409)
    }
    expect(
      (await call('POST', ASK, { kind: 'step', flags: ['--mac'], step: { ...shot, name: 'e2e', vars: {} } })).status,
    ).toBe(409)
    expect(started()).toEqual([])
    expect(existsSync(join(repo, '.claude', 'worktrees', 'factory-7-1-steps'))).toBe(false)
  })

  test('the declared target runs on the snapshot; output, exit 3 and the returned file come back', async () => {
    const shot = snapshot()
    const asked = LeadRequestAnswer.parse(await (await ask({ ...shot, name: 'e2e', vars: { GREP: 'a b' } })).json())
    expect(asked).toMatchObject({ kind: 'step', attached: false, returns: ['out'] })
    // the same step again attaches; another one waits its turn; a land is not held up by it
    expect(
      ((await (await ask({ ...shot, name: 'e2e', vars: { GREP: 'a b' } })).json()) as { attached: boolean }).attached,
    ).toBe(true)
    expect((await ask({ ...shot, name: 'shot', vars: {} })).status).toBe(409)
    expect(await requests.runs(7, 1, 'branch')).toBe(false)
    expect(await requests.runs(7, 1)).toBe(true)
    expect(await port.remove(checkout())).toEqual({ ok: true, value: { kept: 'a request of it runs' } })

    writeFileSync(join(base, 'go'), '')
    const chunks: Buffer[] = []
    let log: LeadRequestLog
    for (let offset = 0; ;) {
      log = LeadRequestLog.parse(await (await call('GET', `${ASK}/step?id=${asked.id}&offset=${offset}`)).json())
      chunks.push(Buffer.from(log.data, 'base64'))
      offset = log.next
      if (!log.running) break
      await Bun.sleep(50)
    }
    expect(Buffer.concat(chunks).toString()).toBe('uncommitted\ncarried\ne2e: 1 failed\n')
    expect(log.exit).toBe(3)
    const twin = join(repo, '.claude', 'worktrees', 'factory-7-1-steps')
    expect(started()).toEqual([`slot run --name proj e2e -- make test-e2e GREP=a b|${twin}`])
    expect(log.written?.ref).toBe('refs/factory/step-returns/7-1')
    expect(sh(hostPath('hub/proj.git'), 'git', 'show', `${log.written?.sha}:out/report.txt`)).toBe('seen')
  })

  test('a step is fetched by its commit although a later step of the attempt pushed over the ref', async () => {
    const first = snapshot()
    const later = snapshot('a later edit\n')
    expect(later.sha).not.toBe(first.sha)
    const twin = join(repo, '.claude', 'worktrees', 'factory-7-1-steps')
    expect(await port.stepTwin(checkout(), first.sha)).toEqual({ ok: true, value: { path: twin } })
    expect(sh(twin, 'git', 'rev-parse', 'HEAD')).toBe(first.sha)
  })

  test('the next step sees none of the last one, and the checkout is removed with its step twin', async () => {
    const twin = join(repo, '.claude', 'worktrees', 'factory-7-1-steps')
    expect((await port.stepTwin(checkout(), snapshot().sha)).ok).toBe(true)
    expect(existsSync(join(twin, 'out'))).toBe(false)
    // the snapshot ref in the out repo is no unfetched work
    expect(await port.remove(checkout())).toEqual({ ok: true, value: { removed: true } })
    expect(existsSync(twin)).toBe(false)
  })
})
