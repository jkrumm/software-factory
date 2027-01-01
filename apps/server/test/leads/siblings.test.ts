/**
 * The reference checkouts of a lead host (docs/plan/lh/lh-siblings.yaml): real git repos, a fake ssh that runs in the
 * host's home, and the container's argv off a fake link.
 */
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
import { githubVisibility } from '../../src/adapters/github/visibility.ts'
import { sshLeadCheckouts } from '../../src/adapters/remote/lead-checkout.ts'
import { leadContainers } from '../../src/adapters/remote/lead-container.ts'
import { leadRefs } from '../../src/app/lead-refs.ts'
import type { RepoVisibility } from '../../src/domains/leads/ports.ts'
import type { HostLink } from '../../src/kernel/host-link.ts'
import { LEAD_HOME } from '../../src/kernel/lead-layout.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const IDENTITY = {
  GIT_AUTHOR_NAME: 'lead',
  GIT_AUTHOR_EMAIL: 'lead@example.com',
  GIT_COMMITTER_NAME: 'lead',
  GIT_COMMITTER_EMAIL: 'lead@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
}
const MINUTE = 60_000

let base: string
let host: string
let down = false
let now = 0
let visibility: Record<string, RepoVisibility> = { alpha: 'public', beta: 'public', secret: 'private' }
const unread: string[][] = []
let followed = ['alpha', 'beta', 'secret']

function sh(cwd: string, ...cmd: string[]): string {
  const done = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...IDENTITY } })
  if (done.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

const link: HostLink = {
  state: () => ({ up: !down, since: new Date(0) }),
  run: async (argv) => {
    if (down) return err(portError('gone', 'the link is down'))
    const done = Bun.spawnSync([...argv], { cwd: host, env: { ...process.env, HOME: host } })
    return ok({ exit: done.exitCode ?? -1, stdout: done.stdout.toString(), stderr: done.stderr.toString() })
  },
  copy: async () => ok(undefined),
  addForward: async () => ok(undefined),
  dropForward: async () => ok(undefined),
}

const repoOf = (name: string) => join(base, 'root', name)
const originOf = (name: string) => join(base, `${name}.git`)
const ref = (path: string) => join(host, 'factory-leads', 'ref', path)

/** A commit that reaches the origin's default branch from elsewhere, as a land does. */
function land(name: string, file: string, text: string): string {
  const dir = join(base, `work-${name}`)
  if (!existsSync(dir)) sh(base, 'git', 'clone', '-q', originOf(name), dir)
  writeFileSync(join(dir, file), text)
  sh(dir, 'git', 'add', '-A')
  sh(dir, 'git', 'commit', '-qm', file)
  sh(dir, 'git', 'push', '-q', 'origin', 'HEAD:main')
  return sh(dir, 'git', 'rev-parse', 'HEAD')
}

let pass: () => Promise<string[]>

beforeAll(() => {
  base = realpathSync(mkdtempSync('/tmp/factory-refs-'))
  host = join(base, 'host')
  mkdirSync(join(base, 'bin'))
  mkdirSync(join(host, 'factory-leads'), { recursive: true })
  writeFileSync(
    join(base, 'bin', 'ssh'),
    `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\nshift\ncd '${host}' && HOME='${host}' exec sh -c "$*"\n`,
  )
  chmodSync(join(base, 'bin', 'ssh'), 0o755)
  for (const name of followed) {
    sh(base, 'git', 'init', '-q', '--bare', '-b', 'main', originOf(name))
    land(name, 'README.md', `${name}\n`)
    sh(base, 'git', 'clone', '-q', originOf(name), repoOf(name))
  }
  const checkouts = sshLeadCheckouts({
    links: () => link,
    target: () => 'vps',
    ssh: join(base, 'bin', 'ssh'),
  })
  pass = leadRefs({
    hosts: ['vps'],
    links: () => link,
    // a repo outside the source folder is in no ref folder, and its name reaches no host
    repos: async () => ok([...followed.map(repoOf), join(base, 'origin-only')]),
    sourceRoot: join(base, 'root'),
    visibility: async (repo) => visibility[repo.split('/').at(-1) ?? ''] ?? 'unknown',
    refs: checkouts,
    clock: { now: () => new Date(now) },
    unread: (names) => unread.push(names),
  })
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('the reference checkouts of a lead host', () => {
  test('nothing moves while the link is down', async () => {
    down = true
    expect(await pass()).toEqual([])
    expect(existsSync(ref(''))).toBe(false)
    down = false
  })

  test('a public repo is checked out, a private one says why it is not', async () => {
    expect(await pass()).toEqual([])
    for (const name of ['alpha', 'beta']) {
      expect(readFileSync(ref(`${name}/README.md`), 'utf8')).toBe(`${name}\n`)
      // its own objects: a container has no other repo's hub
      expect(existsSync(ref(`${name}/.git/objects/info/alternates`))).toBe(false)
    }
    expect(existsSync(ref('secret/.git'))).toBe(false)
    expect(readFileSync(ref('secret/README'), 'utf8')).toContain('factory lead to-mini')
    expect(existsSync(ref('origin-only'))).toBe(false)
  })

  test('a commit is in the ref after the next pass, and within 10 minutes a pass runs no git', async () => {
    const landed = land('alpha', 'new.txt', 'new\n')
    sh(join(base, 'work-alpha'), 'git', 'rm', '-q', 'README.md')
    const removed = land('alpha', 'other.txt', 'other\n')
    expect(landed).not.toBe(removed)
    const fetched = sh(repoOf('alpha'), 'git', 'rev-parse', 'origin/main')

    now += 9 * MINUTE
    expect(await pass()).toEqual([])
    // the mini did not even fetch
    expect(sh(repoOf('alpha'), 'git', 'rev-parse', 'origin/main')).toBe(fetched)
    expect(existsSync(ref('alpha/new.txt'))).toBe(false)

    now += MINUTE
    expect(await pass()).toEqual([])
    expect(sh(ref('alpha'), 'git', 'rev-parse', 'HEAD')).toBe(removed)
    expect(existsSync(ref('alpha/new.txt'))).toBe(true)
    expect(existsSync(ref('alpha/README.md'))).toBe(false)
  })

  test('unreadable keeps a checkout, private takes it away, and a repo no longer followed goes', async () => {
    visibility = { alpha: 'unknown', beta: 'private' }
    followed = ['alpha', 'beta']
    now += 10 * MINUTE
    // GitHub not answering is no problem of the pass: it is told once and what is there stays
    expect(await pass()).toEqual([])
    expect(unread).toEqual([['alpha']])
    expect(existsSync(ref('alpha/.git'))).toBe(true)
    expect(existsSync(ref('beta/.git'))).toBe(false)
    expect(existsSync(ref('beta/README'))).toBe(true)
    expect(existsSync(ref('secret'))).toBe(false)

    // public again: the note gives way to the checkout
    visibility = { alpha: 'public', beta: 'public' }
    now += 10 * MINUTE
    expect(await pass()).toEqual([])
    expect(existsSync(ref('beta/README.md'))).toBe(true)
    expect(existsSync(ref('beta/README'))).toBe(false)
  })

  test('the lead container mounts the folder read-only at ~/SourceRoot', async () => {
    const repo = repoOf('alpha')
    sh(repo, 'git', 'config', 'user.name', 'lead')
    sh(repo, 'git', 'config', 'user.email', 'lead@example.com')
    const answer = `home ${host}\nkit ${'a'.repeat(40)}\nimage factory-lead:one\naccount yes\ncores 4\n`
    const containers = leadContainers({
      links: () => ({ ...link, run: async () => ok({ exit: 0, stdout: answer, stderr: '' }) }),
      docker: () => null,
    })
    const prepared = await containers.prepare({
      host: 'vps',
      issue: 7,
      attempt: 1,
      repo,
      account: 'work',
      prompt: 'go',
    })
    if (!prepared.ok) throw new Error(prepared.error.detail)
    expect(prepared.value.command(['claude'], {})).toContain(
      `type=bind,src=${host}/factory-leads/ref,dst=${LEAD_HOME}/SourceRoot,readonly`,
    )
  })

  test('visibility is what GitHub answers for the origin, and anything else is unknown', async () => {
    const dir = join(base, 'on-github')
    sh(base, 'git', 'init', '-q', dir)
    sh(dir, 'git', 'remote', 'add', 'origin', 'git@github.com:someone/thing.git')
    const asked: string[] = []
    const read = (status: number, body: unknown) =>
      githubVisibility({
        token: null,
        apiUrl: 'https://api.example.com',
        fetch: (async (url: string) => {
          asked.push(url)
          return Response.json(body, { status })
        }) as unknown as typeof fetch,
      })(dir)
    expect(await read(200, { private: false })).toBe('public')
    expect(await read(200, { private: true })).toBe('private')
    expect(await read(404, {})).toBe('unknown')
    expect(await read(200, {})).toBe('unknown')
    expect(asked[0]).toBe('https://api.example.com/repos/someone/thing')
    // an origin that is not on GitHub can never be called public, and GitHub is not asked again
    sh(dir, 'git', 'remote', 'set-url', 'origin', originOf('alpha'))
    expect(await read(200, { private: false })).toBe('private')
    sh(dir, 'git', 'remote', 'set-url', 'origin', 'ssh://github.com/someone/thing')
    expect(await read(200, { private: false })).toBe('unknown')
    sh(dir, 'git', 'remote', 'set-url', 'origin', 'https://GitHub.com/someone/thing')
    expect(await read(200, { private: false })).toBe('unknown')
    sh(dir, 'git', 'remote', 'remove', 'origin')
    expect(await read(200, { private: false })).toBe('unknown')
  })
})
