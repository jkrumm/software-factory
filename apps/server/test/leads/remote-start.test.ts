import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { gitChanges } from '../../src/adapters/git/changes.ts'
import { gitWorktrees } from '../../src/adapters/git/worktrees.ts'
import { HcTerminals } from '../../src/adapters/hc/terminals.ts'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import { sshLeadCheckouts } from '../../src/adapters/remote/lead-checkout.ts'
import { leadContainers } from '../../src/adapters/remote/lead-container.ts'
import { leadLines } from '../../src/adapters/remote/lead-lines.ts'
import { leadChanges } from '../../src/app/lead-changes.ts'
import { apiErrorMemory } from '../../src/app/leads-api-errors.ts'
import { hostsByKey } from '../../src/app/lead-lines.ts'
import { finalizeLead } from '../../src/app/leads-finalize.ts'
import { followLeads } from '../../src/app/leads-follow.ts'
import { leadPorts, leadTick } from '../../src/app/leads-tick.ts'
import type { LeadDeps } from '../../src/app/leads.ts'
import { noteLead } from '../../src/app/leads-note.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { openRemoteLeadSocket } from '../../src/compose-remote-lead.ts'
import { leadKey } from '../../src/domains/leads/names.ts'
import type { StartTerminal } from '../../src/domains/leads/ports.ts'
import { finalize, noteLead as noteEffect, startLead as startEffect } from '../../src/domains/work/effects.ts'
import type { HostLink } from '../../src/kernel/host-link.ts'
import { type IssueId, issueNumber } from '../../src/kernel/ids.ts'
import { LEAD_HOME } from '../../src/kernel/lead-layout.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { type FakeTerminal, readState, statePathOf, withState } from '../../../../tests/scenarios/fakes/hc-state.ts'
import { startWorld, type World } from './world.ts'

// Leads on a lead host: the use cases against real tables and real git, with a fake hc, ssh and docker around a folder that
// stands for the host.

const GIT = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
const KIT = 'a'.repeat(40)
const OLD_KIT = 'b'.repeat(40)

let w: World
let base: string
/** the host's home */
let host: string
let repo: string
let statePath: string
let down = false
/** what the server's links hold now: a restart starts with none */
let forwards = new Map<string, { remote: string; local: string }>()
let deps: LeadDeps
let lines: ReturnType<typeof leadLines>
/** what reached the API over a lead's socket, and what was fetched first */
const calls: string[] = []

function sh(cwd: string, ...cmd: string[]): string {
  const done = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...GIT } })
  if (done.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

function script(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `#!/bin/sh\n${text}\n`)
  chmodSync(path, 0o755)
}

const onHost = (path: string) => join(host, 'factory-leads', path)
/** a container runs on the fake docker while its file is there */
const container = (key: string) => join(host, 'containers', `factory-lead-${key}`)

const link: HostLink = {
  state: () => ({ up: !down, since: new Date(0) }),
  run: async (argv) => {
    if (down) return err(portError('gone', 'the link is down'))
    const env = { ...process.env, ...GIT, HOME: host, PATH: `${join(base, 'hostbin')}:${process.env.PATH}` }
    const done = Bun.spawnSync([...argv], { cwd: host, env })
    return ok({ exit: done.exitCode ?? -1, stdout: done.stdout.toString(), stderr: done.stderr.toString() })
  },
  copy: async (from, to) => {
    if (down) return err(portError('gone', 'the link is down'))
    cpSync(from, to, { recursive: true })
    return ok(undefined)
  },
  addForward: async (key, remote, local) => {
    if (down) return err(portError('gone', 'the link is down'))
    forwards.set(key, { remote, local })
    return ok(undefined)
  },
  dropForward: async (key) => {
    forwards.delete(key)
    return ok(undefined)
  },
}
const links = (name: string) => (name === 'vps' ? link : null)
const target = (name: string) => (name === 'vps' ? 'lead@vps' : null)

/** The server's side, as one start of it makes it. */
function serve(): void {
  forwards = new Map()
  lines = leadLines({
    dir: join(base, 's'),
    links,
    listen: ({ issueId, attempt, repo: project }, path) =>
      openRemoteLeadSocket({
        path,
        lead: { issue: issueId, attempt, repo: project },
        app: {
          handle: (request) => {
            calls.push(new URL(request.url).pathname)
            return Response.json({})
          },
        },
        hooks: {
          event: async () => ok({ recorded: true, reacted: null }),
          stopCheck: async () => err(portError('gone', 'unused')),
        },
        fetchBranch: async () => {
          if (down) return err(portError('gone', 'the link is down'))
          calls.push('fetch')
          return ok(undefined)
        },
      }),
  })
  deps = {
    ...w.deps,
    repos: { locate: async () => ok(repo) },
    worktrees: gitWorktrees({ wtp: null }),
    checkouts: sshLeadCheckouts({ links, target, ssh: join(base, 'bin', 'ssh') }),
    lines,
    terminals: new HcTerminals({
      bin: join(base, 'bin', 'hc'),
      programs: [claudeCode({ bin: '/opt/claude', accountsFile: join(base, 'none.json'), home: base })],
      leadToken: () => 'a-lead-token',
      agentToken: 'an-agent-token',
      apiUrl: 'http://127.0.0.1:1',
      deliverWaitMs: 50,
      pollMs: 10,
      hosts: {
        placed: () => hostsByKey(w.deps.uow),
        target,
        containers: leadContainers({ links, docker: () => null }),
      },
    }),
  }
}

/** An admitted Issue whose first attempt has the host. */
async function placed(notes?: string[]): Promise<IssueId> {
  const issue = await w.admitted(notes)
  await w.deps.uow.run(async ({ leads }) => {
    await leads.tried(issue, 1, `factory/${issueNumber(issue)}-1`, w.clock.now())
    return ok(undefined)
  })
  await w.db.sql`UPDATE factory.lead_attempts SET host = 'vps' WHERE issue_id = ${issue}`
  return issue
}

const start = (issue: IssueId) => {
  const effect = startEffect(issue, 1)
  if (effect.kind !== 'start_lead') throw new Error('not a start')
  return startLead(deps, { ...effect, issueId: issue })
}
const rowOf = async (issue: IssueId) => {
  const row = await w.deps.uow.run(async ({ leads }) => ok(await leads.attempt(issue, 1)))
  if (!row.ok || !row.value) throw new Error('no attempt')
  return row.value
}
const terminalOf = (issue: IssueId): FakeTerminal => {
  const all = Object.values(readState(statePath).terminals)
  const found = all.filter((t) => t.labels['factory.key'] === leadKey(issue, 1))
  expect(found).toHaveLength(1)
  return found[0] as FakeTerminal
}
/** the values of a repeated flag */
const flags = (argv: readonly string[], flag: string) =>
  argv.flatMap((word, at) => (word === flag ? [argv[at + 1] ?? ''] : []))
/** whether something answers on a lead's socket */
const answers = async (key: string): Promise<boolean> =>
  fetch('http://factory/health', { unix: join(base, 's', `${key}.sock`) }).then(
    (response) => response.ok,
    () => false,
  )

beforeAll(async () => {
  w = await startWorld()
  base = realpathSync(mkdtempSync('/tmp/factory-remote-'))
  host = join(base, 'host')
  repo = join(base, 'root', 'example')
  statePath = statePathOf(join(base, 'calls.jsonl'))
  const fake = resolve(import.meta.dir, '../../../../tests/scenarios/fakes/hc.ts')
  script(
    join(base, 'bin', 'hc'),
    `FACTORY_FAKE_LOG='${join(base, 'calls.jsonl')}' exec '${process.execPath}' '${fake}' "$@"`,
  )
  // ssh [-o x]... target command...: runs the command in the host's home
  script(
    join(base, 'bin', 'ssh'),
    `while [ "$1" = -o ]; do shift 2; done\nshift\ncd '${host}' && HOME='${host}' exec sh -c "$*"`,
  )
  // docker on the host; the files in containers/ are what runs
  script(
    join(base, 'hostbin', 'docker'),
    [
      'cd "$HOME/containers" || exit 1',
      'case "$1 $2" in',
      '"ps -aq") name=$(echo "$4" | tr -d "^/$" | cut -d= -f2); [ ! -f "$name" ] || echo "$name" ;;',
      '"ps --filter") cat given ;;',
      '"rm -f") rm "$3" ;;',
      '"images --filter") echo factory-lead:one ;;',
      '"info --format") echo 12 ;;',
      '*) echo "unscripted: $*" >&2; exit 1 ;;',
      'esac',
    ].join('\n'),
  )
  const origin = join(base, 'origin.git')
  sh(base, 'git', 'init', '-q', '--bare', '-b', 'main', origin)
  sh(base, 'git', 'clone', '-q', origin, repo)
  sh(repo, 'git', 'config', 'user.name', 'Owner Name')
  sh(repo, 'git', 'config', 'user.email', 'owner@example.com')
  writeFileSync(join(repo, '.gitignore'), '.claude/\n')
  sh(repo, 'git', 'add', '-A')
  sh(repo, 'git', 'commit', '-qm', 'one')
  sh(repo, 'git', 'push', '-q', 'origin', 'HEAD:main')
  sh(repo, 'git', 'remote', 'set-head', 'origin', 'main')
})
afterAll(async () => {
  await lines.stop()
  await w.db.stop()
  rmSync(base, { recursive: true, force: true })
})

beforeEach(async () => {
  await lines?.stop()
  await w.reset()
  w.seatAccount = 'work'
  down = false
  calls.length = 0
  rmSync(host, { recursive: true, force: true })
  rmSync(statePath, { force: true })
  for (const branch of sh(repo, 'git', 'for-each-ref', '--format=%(refname)', 'refs/factory', 'refs/heads/factory')
    .split('\n')
    .filter(Boolean)) {
    rmSync(join(repo, '.claude', 'worktrees'), { recursive: true, force: true })
    sh(repo, 'git', 'worktree', 'prune')
    sh(repo, 'git', 'update-ref', '-d', branch)
  }
  for (const [at, kit] of [OLD_KIT, KIT].entries()) {
    script(onHost(`kit/${kit}/bin/factory`), 'exit 0')
    writeFileSync(
      (mkdirSync(onHost(`kit/${kit}/claude`), { recursive: true }), onHost(`kit/${kit}/claude/link-account`)),
      'touch "$1/linked"\n',
    )
    utimesSync(onHost(`kit/${kit}`), at + 1, at + 1)
  }
  // one that is still being copied, and the newest of all
  mkdirSync(onHost(`kit/.partial-${'c'.repeat(40)}/bin`), { recursive: true })
  mkdirSync(onHost('accounts/work'), { recursive: true })
  writeFileSync(onHost('accounts/work/.credentials.json'), '{}')
  mkdirSync(join(host, 'containers'))
  writeFileSync(join(host, 'containers', 'given'), 'given factory-lead-1-1 0,1,2,3\ngiven factory-lead-2-1 4,5,6,7\n')
  serve()
})

describe('the start of a lead on a lead host', () => {
  test('runs a capped container through the host machine, with its own line and no token', async () => {
    w.projectEnv = { PROJECT_SWITCH: 'on', FACTORY_TOKEN: 'from-the-project' }
    const issue = await placed()
    const key = `${issueNumber(issue)}-1`
    // left by a start that was cut off
    writeFileSync(container(key), '')
    expect(await start(issue)).toEqual(ok(undefined))
    expect(existsSync(container(key))).toBe(false)

    const terminal = terminalOf(issue)
    expect(readState(statePath).machines).toEqual([{ name: 'vps', target: 'lead@vps', state: 'connected' }])
    expect(await rowOf(issue)).toMatchObject({ terminal: terminal.address, goneAt: null })
    // its tree is on the host: what it changed is not known here, and a twin on the mini is not asked
    const changes = { read: () => Promise.reject(new Error('a tree on the mini was read')) }
    expect(await leadChanges({ ...deps, changes }, leadKey(issue, 1))).toEqual(ok({ kind: 'unknown' }))
    expect(terminal.address).toStartWith('vps/')

    const { argv } = terminal
    const image = argv.indexOf('factory-lead:one')
    const said = argv.slice(0, image).join(' ')
    expect(said).toStartWith('docker run -it --rm ')
    expect(said).toContain('--cap-drop ALL --security-opt no-new-privileges --network factory-leads')
    expect(said).toContain('--cgroup-parent factoryleads.slice')
    // the four cores no other lead was given
    expect(said).toContain('--cpuset-cpus 8,9,10,11 --memory 4g --memory-swap 4g --pids-limit 1024')
    expect(argv.join(' ')).not.toContain('docker.sock')
    const mounts = flags(argv, '--mount')
    expect(mounts).toContain(`type=bind,src=${onHost(`kit/${KIT}`)},dst=/factory/kit,readonly`)
    expect(mounts).toContain(`type=bind,src=${onHost(`work/${key}`)},dst=/factory/work/${key}`)
    expect(mounts).toContain(`type=bind,src=${onHost('projects')},dst=${LEAD_HOME}/account/projects`)
    for (const mount of mounts) expect(existsSync(/src=([^,]+)/.exec(mount)?.[1] ?? '')).toBe(true)

    const env = Object.fromEntries(flags(argv, '--env').map((pair) => pair.split(/=(.*)/s).slice(0, 2)))
    expect(env).toMatchObject({
      FACTORY_SESSION: leadKey(issue, 1),
      FACTORY_API_SOCKET: '/factory/sock/api.sock',
      FACTORY_SOCKET: '/factory/sock/api.sock',
      FACTORY_SPOOL_DIR: '/factory/spool',
      CLAUDE_CONFIG_DIR: `${LEAD_HOME}/account`,
      CLAUDE_ACCOUNT_PICKED: 'work',
      GIT_AUTHOR_NAME: 'Owner Name',
      GIT_AUTHOR_EMAIL: 'owner@example.com',
      GIT_COMMITTER_NAME: 'Owner Name',
      GIT_COMMITTER_EMAIL: 'owner@example.com',
      PROJECT_SWITCH: 'on',
    })
    expect(JSON.stringify([terminal.env, env])).not.toMatch(/FACTORY_TOKEN|FACTORY_URL|a-lead-token|an-agent-token/)
    // the brief names the checkout the lead sees
    expect(argv.at(-1)).toContain(`/factory/work/${key}`)
    expect(argv.at(-1)).not.toContain(base)
    expect(await deps.terminals.hears(terminal.address)).toEqual(ok(undefined))
    expect(forwards.get(key)?.remote).toBe(onHost(`sock/${key}/api.sock`))
    expect(await answers(key)).toBe(true)

    // the same key again, by the outbox and by the port: nothing more runs
    expect(await start(issue)).toEqual(ok(undefined))
    expect(await deps.terminals.start(input(issue))).toMatchObject({ ok: true, value: { address: terminal.address } })
    expect(terminalOf(issue)).toEqual(terminal)
  })

  const input = (issue: IssueId, extra: Partial<StartTerminal> = {}): StartTerminal => ({
    key: leadKey(issue, 1),
    cwd: repo,
    space: repo,
    prompt: 'the brief',
    tier: 'sonnet',
    effort: 'high',
    account: 'work',
    tabName: 'Lead',
    host: 'vps',
    ...extra,
  })

  test("the command finds the kit's factory first, links and seeds the account, then becomes claude", async () => {
    const issue = await placed()
    expect(await start(issue)).toEqual(ok(undefined))
    const { argv } = terminalOf(issue)
    const key = `${issueNumber(issue)}-1`
    const inside = join(base, 'inside')
    const here = (text: string) =>
      text.replaceAll('/factory/', `${inside}/factory/`).replaceAll(LEAD_HOME, `${inside}/home`)
    // the mounts, as docker would make them
    for (const mount of flags(argv, '--mount')) {
      const [, src = '', dst = ''] = /src=([^,]+),dst=([^,]+)/.exec(mount) ?? []
      mkdirSync(join(here(dst), '..'), { recursive: true })
      if (!existsSync(here(dst))) sh(base, 'ln', '-s', src, here(dst))
    }
    script(join(inside, 'image', 'claude'), 'command -v factory; pwd; printf "%s\\n" "$@"')
    script(join(inside, 'image', 'factory'), 'exit 1')
    const account = onHost('accounts/work')
    mkdirSync(join(account, 'skills', 'synced'), { recursive: true })
    writeFileSync(
      join(account, '.claude.json'),
      JSON.stringify({ kept: 1, lowerAutoWindowAskedOf: ['u-0'], oauthAccount: { accountUuid: 'u-1' } }),
    )

    const command = argv.slice(argv.indexOf('factory-lead:one') + 1).map(here)
    const env = Object.fromEntries(flags(argv, '--env').map((pair) => here(pair).split(/=(.*)/s).slice(0, 2)))
    const run = () =>
      Bun.spawnSync(command, {
        cwd: here(`/factory/work/${key}`),
        env: { ...env, PATH: `${join(inside, 'image')}:${process.env.PATH}` },
      })
    const done = run()
    expect(done.stderr.toString()).toBe('')
    const [factory, folder, ...args] = done.stdout.toString().split('\n')
    expect(factory).toBe(`${inside}/factory/kit/bin/factory`)
    expect(folder).toBe(onHost(`work/${key}`))
    expect(args[0]).toBe('--dangerously-skip-permissions')
    expect(existsSync(join(account, 'linked'))).toBe(true)
    expect(existsSync(join(account, 'skills'))).toBe(false)
    expect(JSON.parse(readFileSync(join(account, '.claude.json'), 'utf8'))).toMatchObject({
      kept: 1,
      hasCompletedOnboarding: true,
      hasSeenAutoDefaultNudge: true,
      codeModeCaveatsAcceptedV1: true,
      fullscreenUpsellSeenCount: 3,
      lowerAutoWindowAskedOf: ['u-0', 'u-1'],
      projects: { [onHost(`work/${key}`)]: { hasTrustDialogAccepted: true } },
    })
    expect(readdirSync(account).filter((name) => /\.(was|new)$/.test(name))).toEqual([])

    // a kit without the CLI runs no lead that nobody hears
    rmSync(onHost(`kit/${KIT}/bin/factory`))
    expect(run().exitCode).toBe(1)
  })

  test('a brief of 150 KB is a file the prompt names', async () => {
    const issue = await placed()
    expect(
      (await deps.checkouts?.open({ host: 'vps', repo, issue: issueNumber(issue), attempt: 1, branch: 'factory/x' }))
        ?.ok,
    ).toBe(true)
    // an earlier run of the lead could leave a link in its spool mount: the brief must not follow it out
    const spool = onHost(`spool/${issueNumber(issue)}-1`)
    const outside = join(host, 'outside')
    mkdirSync(spool, { recursive: true })
    mkdirSync(outside)
    symlinkSync(outside, join(spool, 'brief'))
    const prompt = 'long '.repeat(30_000)
    expect((await deps.terminals.start(input(issue, { prompt }))).ok).toBe(true)
    const { argv } = terminalOf(issue)
    for (const word of argv) expect(Buffer.byteLength(word)).toBeLessThan(100_000)
    expect(argv.at(-1)).toContain('/factory/spool/brief/brief.md')
    expect(readFileSync(join(spool, 'brief', 'brief.md'), 'utf8')).toBe(prompt)
    expect(readdirSync(outside)).toEqual([])
  })

  test('a host with no complete kit, or without the account, refuses the start and the lead waits', async () => {
    const issue = await placed()
    rmSync(onHost(`kit/${KIT}/bin`), { recursive: true })
    rmSync(onHost(`kit/${OLD_KIT}/claude/link-account`))
    expect(await start(issue)).toMatchObject({
      ok: false,
      error: { kind: 'gone', detail: expect.stringContaining('lead host vps has no complete kit') },
    })
    expect(await rowOf(issue)).toMatchObject({ goneAt: null, startedAt: null })

    script(onHost(`kit/${KIT}/bin/factory`), 'exit 0')
    rmSync(onHost('accounts/work/.credentials.json'))
    expect(await start(issue)).toMatchObject({ ok: false, error: { detail: expect.stringContaining('not signed in') } })
    // a refusal of herdr-core on the host is the host's trouble too
    writeFileSync(onHost('accounts/work/.credentials.json'), '{}')
    await withState(statePath, (state) => {
      state.failRun = { kind: 'spawn_failed', message: 'no docker' }
    })
    expect(await start(issue)).toMatchObject({ ok: false, error: { kind: 'gone' } })
    expect(await rowOf(issue)).toMatchObject({ goneAt: null, startedAt: null })
    await withState(statePath, (state) => {
      state.failRun = null
    })
    expect(await start(issue)).toEqual(ok(undefined))
  })
})

describe('a lead that runs on a lead host', () => {
  test('a restarted server opens the line of every live one before it reads hook lines, and none of a finished one', async () => {
    const issues = [await placed(), await placed(), await placed()] as const
    for (const issue of issues) expect(await start(issue)).toEqual(ok(undefined))
    await w.deps.uow.run(async ({ leads }) => {
      await leads.markStep(issues[2], 1, 'terminals', w.clock.now())
      return ok(undefined)
    })
    await lines.stop()
    serve()
    const keys = issues.map((issue) => `${issueNumber(issue)}-1`)
    // the link is not up yet: the sockets stand all the same
    down = true
    let open: boolean[] = []
    const tick = () =>
      leadTick({
        leads: { ...deps, graceMs: 60_000 },
        ports: { ...leadPorts(deps), start_watch: async () => ok(undefined) },
        replaySpool: async () => {
          open = await Promise.all(keys.map(answers))
          return { lines: 0, files: 0 }
        },
        apiErrorMemory: apiErrorMemory(),
      })
    await tick()
    expect(open).toEqual([true, true, false])
    expect(forwards.size).toBe(0)
    down = false
    await tick()
    expect([...forwards.keys()]).toEqual(keys.slice(0, 2))
    for (const [key, { local }] of forwards) expect(local).toBe(join(base, 's', `${key}.sock`))
  })

  test('a ship and a hand-over wait for the branch, and a branch that cannot be fetched is said', async () => {
    const issue = await placed()
    expect(await start(issue)).toEqual(ok(undefined))
    const post = (path: string) =>
      fetch(`http://factory${path}`, { method: 'POST', unix: join(base, 's', `${issueNumber(issue)}-1.sock`) })
    await post('/issues/1/ship')
    await post('/v1/issues/1/hand-over')
    await post('/issues/1/friction')
    expect(calls).toEqual(['fetch', '/issues/1/ship', 'fetch', '/v1/issues/1/hand-over', '/issues/1/friction'])
    down = true
    expect((await post('/issues/1/ship')).status).toBe(503)
    expect(calls).toHaveLength(5)
  })

  test('while the link or the machine is down the lead is unknown, never gone', async () => {
    const issue = await placed()
    expect(await start(issue)).toEqual(ok(undefined))
    const noted = await w.event(issue, 'note', { kind: 'noted', payload: { text: 'more' }, actor: 'owner' })
    const { version } = (noted as { issue: { version: number } }).issue
    const effect = noteEffect(issue, 1, version, version)
    if (effect.kind !== 'note_lead') throw new Error('not a note')
    const unknown = async () => {
      w.clock.advance(60 * 60_000)
      expect(await followLeads(deps)).toBe(0)
      expect(await noteLead(deps, { ...effect, issueId: issue })).toMatchObject({ ok: false, error: { kind: 'gone' } })
      expect(await deps.terminals.find(leadKey(issue, 1))).toMatchObject({ ok: false })
      expect(await rowOf(issue)).toMatchObject({ goneAt: null })
    }
    down = true
    await unknown()
    down = false
    const connected = (state: 'connected' | 'unreachable') =>
      withState(statePath, (hc) => {
        for (const machine of hc.machines ?? []) machine.state = state
      })
    await connected('unreachable')
    await unknown()
    // both answer again, and the terminal is not there: now it is gone
    await connected('connected')
    expect(await followLeads(deps)).toBe(0)
    await withState(statePath, (state) => {
      state.terminals = {}
    })
    expect(await followLeads(deps)).toBe(1)
  })

  test('a session goes on under another account in the same checkout', async () => {
    const issue = await placed()
    expect(await start(issue)).toEqual(ok(undefined))
    const key = `${issueNumber(issue)}-1`
    writeFileSync(container(key), '')
    expect(await deps.terminals.quiesce(leadKey(issue, 1))).toEqual(ok(undefined))
    expect(existsSync(container(key))).toBe(false)
    mkdirSync(onHost('accounts/other'))
    writeFileSync(onHost('accounts/other/.credentials.json'), '{}')
    const revived = await deps.terminals.revive(input(issue))
    expect(revived).toMatchObject({ ok: true, value: { wasRunning: false } })
    const { argv } = terminalOf(issue)
    expect(argv.join(' ')).toContain('--resume s-1 go on')
    // the model it ran on, off the container's command
    expect(argv.join(' ')).toContain('claude --dangerously-skip-permissions --model sonnet')
    expect(flags(argv, '--mount')).toContain(`type=bind,src=${onHost('accounts/other')},dst=${LEAD_HOME}/account`)
    expect(flags(argv, '--workdir')).toEqual([`/factory/work/${key}`])
  })
  const input = (issue: IssueId) => ({
    key: leadKey(issue, 1),
    cwd: repo,
    space: repo,
    prompt: 'go on',
    tier: 'opus' as const,
    effort: 'high' as const,
    account: 'other',
    tabName: 'Lead',
    host: 'vps',
    session: 's-1',
  })

  test('its end leaves no container, checkout, out repo, line or twin; a landing keeps the twin', async () => {
    const finish = async (issue: IssueId, end: { keep: boolean; reviewed: boolean }) => {
      const { keep, reviewed } = end
      const key = `${issueNumber(issue)}-1`
      const twin = join(repo, '.claude', 'worktrees', `factory-${key}`)
      const branch = `factory/${key}`
      writeFileSync(container(key), '')
      writeFileSync(join(onHost(`work/${key}`), 'work.txt'), key)
      sh(onHost(`work/${key}`), 'git', 'add', '-A')
      sh(onHost(`work/${key}`), 'git', '-c', 'user.name=l', '-c', 'user.email=l@example.com', 'commit', '-qm', 'work')
      sh(onHost(`work/${key}`), 'git', 'push', '-q')
      const sha = sh(onHost(`work/${key}`), 'git', 'rev-parse', 'HEAD')
      // it landed
      if (!keep) sh(onHost(`work/${key}`), 'git', 'push', '-q', join(base, 'origin.git'), `${sha}:refs/heads/main`)
      if (reviewed) {
        // a review had asked for the twin
        expect(
          (await deps.checkouts?.twin({ host: 'vps', repo, issue: issueNumber(issue), attempt: 1, branch }))?.ok,
        ).toBe(true)
        expect(existsSync(twin)).toBe(true)
      }
      const effect = finalize(issue, 1, undefined, keep)
      if (effect.kind !== 'finalize') throw new Error('not a finalize')
      const run = () => finalizeLead(deps, { ...effect, issueId: issue })
      down = true
      expect((await run()).ok).toBe(false)
      down = false
      expect(await run()).toEqual(ok(undefined))
      // the server ended before it noted a step: each one is run again, on a host that has nothing left of it
      await w.db.sql`
        UPDATE factory.lead_finalizations SET terminals_at = NULL, transcripts_at = NULL, worktree_at = NULL, done_at = NULL
        WHERE issue_id = ${issue}`
      expect(await run()).toEqual(ok(undefined))
      for (const left of [container(key), onHost(`work/${key}`), onHost(`out/${key}.git`), onHost(`sock/${key}`)]) {
        expect(existsSync(left)).toBe(false)
      }
      expect(await answers(key)).toBe(false)
      expect(forwards.has(key)).toBe(false)
      expect(existsSync(twin)).toBe(keep)
      // over, it reads as any lead that is: ended, or what the kept tree shows
      const read = await leadChanges({ ...deps, changes: gitChanges() }, leadKey(issue, 1))
      expect(read).toMatchObject({ ok: true, value: { kind: keep ? 'shown' : 'ended' } })
      if (keep) expect(sh(twin, 'git', 'rev-parse', 'HEAD')).toBe(sha)
      else expect(sh(repo, 'git', 'branch', '--list', branch)).toBe('')
    }
    for (const end of [
      { keep: false, reviewed: true },
      { keep: false, reviewed: false },
      { keep: true, reviewed: false },
    ]) {
      const issue = await placed()
      expect(await start(issue)).toEqual(ok(undefined))
      await finish(issue, end)
    }
  })
})
