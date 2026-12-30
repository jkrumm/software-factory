import { expect } from 'bun:test'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gitWorktrees } from '../../src/adapters/git/worktrees.ts'
import { HcTerminals } from '../../src/adapters/hc/terminals.ts'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import { sshLeadCheckouts } from '../../src/adapters/remote/lead-checkout.ts'
import { leadContainers } from '../../src/adapters/remote/lead-container.ts'
import { leadLines } from '../../src/adapters/remote/lead-lines.ts'
import { hostsByKey } from '../../src/app/lead-lines.ts'
import type { LeadDeps } from '../../src/app/leads.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { openRemoteLeadSocket } from '../../src/compose-remote-lead.ts'
import { leadKey } from '../../src/domains/leads/names.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import type { HostLink } from '../../src/kernel/host-link.ts'
import { type IssueId, issueNumber } from '../../src/kernel/ids.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { type FakeTerminal, readState, statePathOf } from '../../../../tests/scenarios/fakes/hc-state.ts'
import { startWorld, type World } from './world.ts'

// The world of the remote-lead tests: real tables and real git, with a fake hc, ssh and docker around a folder that stands
// for the host.

const GIT = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
export const KIT = 'a'.repeat(40)
export const OLD_KIT = 'b'.repeat(40)

export let w: World
export let base: string
/** the host's home */
export let host: string
export let repo: string
export let statePath: string
let down = false
let downSince = new Date(0)
/** what the server's links hold now: a restart starts with none */
export let forwards = new Map<string, { remote: string; local: string }>()
export let deps: LeadDeps
export let lines: ReturnType<typeof leadLines>
/** what reached the API over a lead's socket, and what was fetched first */
export const calls: string[] = []

export function sh(cwd: string, ...cmd: string[]): string {
  const done = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...GIT } })
  if (done.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

export function script(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, `#!/bin/sh\n${text}\n`)
  chmodSync(path, 0o755)
}

export const onHost = (path: string) => join(host, 'factory-leads', path)
/** a container runs on the fake docker while its file is there */
export const container = (key: string) => join(host, 'containers', `factory-lead-${key}`)

const link: HostLink = {
  state: () => ({ up: !down, since: downSince }),
  run: async (argv) => {
    if (down) return err(portError('gone', 'the link is down'))
    const env = { ...process.env, ...GIT, HOME: host, PATH: `${join(base, 'hostbin')}:${process.env.PATH}` }
    const done = Bun.spawnSync([...argv], { cwd: host, env })
    return ok({ exit: done.exitCode ?? -1, stdout: done.stdout.toString(), stderr: done.stderr.toString() })
  },
  copy: async (from, to, direction) => {
    if (down) return err(portError('gone', 'the link is down'))
    // from the host a path is relative to its home
    cpSync(direction === 'from_host' ? resolve(host, from) : from, to, { recursive: true })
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
export const links = (name: string) => (name === 'vps' ? link : null)
const target = (name: string) => (name === 'vps' ? 'lead@vps' : null)

/** The server's side, as one start of it makes it. */
export function serve(): void {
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
  const checkouts = sshLeadCheckouts({ links, target, ssh: join(base, 'bin', 'ssh') })
  deps = {
    ...w.deps,
    repos: { locate: async () => ok(repo) },
    worktrees: gitWorktrees({ wtp: null }),
    checkouts,
    saves: checkouts,
    transcriptMirror: join(base, 'mirror'),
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
export async function placed(notes?: string[]): Promise<IssueId> {
  const issue = await w.admitted(notes)
  await w.deps.uow.run(async ({ leads }) => {
    await leads.tried(issue, 1, `factory/${issueNumber(issue)}-1`, w.clock.now())
    return ok(undefined)
  })
  await w.db.sql`UPDATE factory.lead_attempts SET host = 'vps' WHERE issue_id = ${issue}`
  return issue
}

export const start = (issue: IssueId) => {
  const effect = startEffect(issue, 1)
  if (effect.kind !== 'start_lead') throw new Error('not a start')
  return startLead(deps, { ...effect, issueId: issue })
}
export const rowOf = async (issue: IssueId) => {
  const row = await w.deps.uow.run(async ({ leads }) => ok(await leads.attempt(issue, 1)))
  if (!row.ok || !row.value) throw new Error('no attempt')
  return row.value
}
export const terminalOf = (issue: IssueId): FakeTerminal => {
  const all = Object.values(readState(statePath).terminals)
  const found = all.filter((t) => t.labels['factory.key'] === leadKey(issue, 1))
  expect(found).toHaveLength(1)
  return found[0] as FakeTerminal
}
/** the values of a repeated flag */
export const flags = (argv: readonly string[], flag: string) =>
  argv.flatMap((word, at) => (word === flag ? [argv[at + 1] ?? ''] : []))
/** whether something answers on a lead's socket */
export const answers = async (key: string): Promise<boolean> =>
  fetch('http://factory/health', { unix: join(base, 's', `${key}.sock`) }).then(
    (response) => response.ok,
    () => false,
  )

export async function bootRemoteWorld(): Promise<void> {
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
      // the layout keys of the containers that run
      '"ps --no-trunc") for f in factory-lead-*; do [ -f "$f" ] && case "$f" in *.top) ;; *) echo "${f#factory-lead-}" ;; esac; done; true ;;', // oxlint-disable-line no-template-curly-in-string -- shell, not JS
      '"rm -f") rm "$3" ;;',
      // a container's processes stand beside it
      '"top "*) [ -f "$2" ] || { echo "No such container: $2" >&2; exit 1; }; cat "$2.top" ;;',
      // a command run in a lead's container: kept, so a test can read what was asked for
      '"exec "*) printf "%s\\n" "$*" >>execs ;;',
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
}
export function setDown(value: boolean): void {
  down = value
  downSince = value ? w.clock.now() : new Date(0)
}

export async function stopRemoteWorld(): Promise<void> {
  await lines.stop()
  await w.db.stop()
  rmSync(base, { recursive: true, force: true })
}

export async function resetRemoteWorld(): Promise<void> {
  await lines?.stop()
  await w.reset()
  w.seatAccount = 'work'
  down = false
  calls.length = 0
  rmSync(host, { recursive: true, force: true })
  rmSync(join(base, 'mirror'), { recursive: true, force: true })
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
}
