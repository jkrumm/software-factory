import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sshLeadCheckouts } from '../../src/adapters/remote/lead-checkout.ts'
import type { LeadCheckout } from '../../src/domains/leads/ports.ts'
import type { HostLink } from '../../src/kernel/host-link.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const IDENTITY = {
  GIT_AUTHOR_NAME: 'lead',
  GIT_AUTHOR_EMAIL: 'lead@example.com',
  GIT_COMMITTER_NAME: 'lead',
  GIT_COMMITTER_EMAIL: 'lead@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
}

let base: string
/** the host's home directory: what the fake ssh and the fake link run in */
let host: string
let repo: string
let requestRuns = false
let down = false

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

const checkouts = () =>
  sshLeadCheckouts({
    links: (name) => (name === 'vps' ? link : null),
    target: (name) => (name === 'vps' ? 'vps' : null),
    requestRuns: async () => requestRuns,
    ssh: join(base, 'bin', 'ssh'),
  })

const attempt = (issue: number): LeadCheckout => ({
  host: 'vps',
  repo,
  issue,
  attempt: 1,
  branch: `factory/${issue}-1`,
})
const hostPath = (path: string) => join(host, 'factory-leads', path)
const clone = (issue: number) => hostPath(`work/${issue}-1`)

function commit(dir: string, file: string, text: string): string {
  writeFileSync(join(dir, file), text)
  sh(dir, 'git', 'add', '-A')
  sh(dir, 'git', 'commit', '-qm', file)
  return sh(dir, 'git', 'rev-parse', 'HEAD')
}

beforeAll(() => {
  base = realpathSync(mkdtempSync('/tmp/factory-checkout-'))
  host = join(base, 'host')
  repo = join(base, 'root', 'proj')
  mkdirSync(join(base, 'bin'))
  mkdirSync(host)
  // ssh [-o x]... target command...: runs the command in the host's home
  writeFileSync(
    join(base, 'bin', 'ssh'),
    `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\nshift\ncd '${host}' && HOME='${host}' exec sh -c "$*"\n`,
  )
  chmodSync(join(base, 'bin', 'ssh'), 0o755)

  const origin = join(base, 'origin.git')
  sh(base, 'git', 'init', '-q', '--bare', '-b', 'main', origin)
  sh(base, 'git', 'clone', '-q', origin, repo)
  mkdirSync(join(repo, 'dep'))
  writeFileSync(join(repo, 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }))
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'proj', dependencies: { dep: 'file:./dep' } }))
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.claude/\n')
  sh(repo, 'bun', 'install')
  commit(repo, 'README.md', 'one\n')
  sh(repo, 'git', 'push', '-q', 'origin', 'HEAD:main')
  sh(repo, 'git', 'remote', 'set-head', 'origin', 'main')
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('a lead host checkout', () => {
  test('a commit pushed in the clone is the head of the branch in the mini repo and of the twin', async () => {
    const port = checkouts()
    const opened = await port.open(attempt(7))
    expect(opened).toMatchObject({ ok: true, value: { base: 'origin/main' } })
    const main = sh(repo, 'git', 'rev-parse', 'origin/main')
    expect(sh(clone(7), 'git', 'rev-parse', 'origin/HEAD')).toBe(main)
    expect(sh(clone(7), 'git', 'branch', '--show-current')).toBe('factory/7-1')
    // a lead names the default branch without `origin/`
    expect(sh(clone(7), 'git', 'merge-base', 'main', 'HEAD')).toBe(main)
    // a second open finds what the first made
    expect((await port.open(attempt(7))).ok).toBe(true)
    const cut = sh(repo, 'git', 'rev-parse', 'factory/7-1')
    const hubRefs = sh(hostPath('hub/proj.git'), 'git', 'for-each-ref')

    const first = commit(clone(7), 'work.txt', 'first\n')
    sh(clone(7), 'git', 'push', '-q', 'origin', 'factory/7-1')
    expect(sh(hostPath('hub/proj.git'), 'git', 'for-each-ref')).toBe(hubRefs)
    const twin = await port.twin(attempt(7))
    expect(twin).toEqual({
      ok: true,
      value: {
        path: join(repo, '.claude', 'worktrees', 'factory-7-1'),
        head: sh(repo, 'git', 'rev-parse', 'factory/7-1'),
      },
    })
    const tree = join(repo, '.claude', 'worktrees', 'factory-7-1')
    expect(sh(tree, 'git', 'rev-parse', 'HEAD')).toBe(first)
    expect(existsSync(join(tree, 'node_modules', 'dep'))).toBe(true)

    // a rebase is no fast-forward: the push and the fetch are forced
    sh(clone(7), 'git', 'commit', '-q', '--amend', '-m', 'again')
    const amended = sh(clone(7), 'git', 'rev-parse', 'HEAD')
    sh(clone(7), 'git', 'push', '-q')
    requestRuns = true
    expect((await port.fetchBranch(attempt(7))).ok).toBe(true)
    expect(sh(tree, 'git', 'rev-parse', 'HEAD')).toBe(first)
    requestRuns = false
    expect(await port.fetchBranch(attempt(7))).toEqual({ ok: true, value: { sha: amended } })
    expect(sh(repo, 'git', 'rev-parse', 'factory/7-1')).toBe(amended)
    expect(sh(tree, 'git', 'rev-parse', 'HEAD')).toBe(amended)
    // the branch has moved; the commit it was cut from has not
    expect(await port.open(attempt(7))).toMatchObject({ ok: true, value: { sha: cut } })

    // a lockfile behind its package.json: the install fails, and the removal does not wait for it
    writeFileSync(
      join(clone(7), 'package.json'),
      JSON.stringify({ name: 'proj', dependencies: { gone: 'file:./gone' } }),
    )
    commit(clone(7), 'work.txt', 'second\n')
    sh(clone(7), 'git', 'push', '-q')
    expect((await port.fetchBranch(attempt(7))).ok).toBe(false)
    expect(await port.remove(attempt(7))).toEqual({ ok: true, value: { removed: true } })
  })

  test('twinThere makes the twin an open left out, and moves none that is there', async () => {
    const port = checkouts()
    expect((await port.open(attempt(11))).ok).toBe(true)
    const tree = join(repo, '.claude', 'worktrees', 'factory-11-1')
    const cut = sh(repo, 'git', 'rev-parse', 'factory/11-1')
    commit(clone(11), 'work.txt', 'later\n')
    sh(clone(11), 'git', 'push', '-q')
    expect(existsSync(tree)).toBe(false)
    for (const _ of ['made', 'there']) {
      expect(await port.twinThere(attempt(11))).toEqual({ ok: true, value: tree })
      // what the lead pushed stays in the out repo, and nothing is installed
      expect(sh(tree, 'git', 'rev-parse', 'HEAD')).toBe(cut)
      expect(sh(repo, 'git', 'rev-parse', 'factory/11-1')).toBe(cut)
      expect(existsSync(join(tree, 'node_modules'))).toBe(false)
    }

    // a tree removed by hand is made again; a branch that is gone is not cut anew
    rmSync(tree, { recursive: true })
    expect((await port.twinThere(attempt(11))).ok).toBe(true)
    sh(repo, 'git', 'worktree', 'remove', '--force', tree)
    sh(repo, 'git', 'branch', '-D', 'factory/11-1')
    expect(await port.twinThere(attempt(11))).toMatchObject({ ok: false, error: { kind: 'gone' } })
    expect(sh(repo, 'git', 'branch', '--list', 'factory/11-1')).toBe('')
  })

  test('remove keeps a clone with a commit the mini lacks, and removes it after the fetch', async () => {
    const port = checkouts()
    expect((await port.open(attempt(8))).ok).toBe(true)
    const local = commit(clone(8), 'work.txt', 'unpushed\n')
    const steps = join(repo, '.claude', 'worktrees', 'factory-8-1-steps')
    const stepCopy = () => sh(repo, 'git', 'worktree', 'add', '-q', '--detach', steps)
    stepCopy()

    const kept = await port.remove(attempt(8))
    expect(kept).toEqual({ ok: true, value: { kept: 'it holds 1 commits the mini has not fetched' } })
    expect(existsSync(clone(8))).toBe(true)
    // the clone stays for its work; the step copy holds none and goes
    expect(existsSync(steps)).toBe(false)

    // a silent host is not asked: the copy on the mini goes on its own
    stepCopy()
    down = true
    requestRuns = true
    expect((await port.dropStepTwin(attempt(8))).ok).toBe(false)
    expect(existsSync(steps)).toBe(true)
    requestRuns = false
    expect((await port.dropStepTwin(attempt(8))).ok).toBe(true)
    down = false
    expect(existsSync(steps)).toBe(false)

    // pushed under another name, which the mini does not fetch: the out repo holds the only copy
    sh(clone(8), 'git', 'push', '-q', 'origin', 'HEAD:refs/heads/side')
    expect(await port.remove(attempt(8))).toMatchObject({
      ok: true,
      value: { kept: expect.stringContaining('1 commits') },
    })
    sh(clone(8), 'git', 'reset', '-q', '--hard', 'origin/HEAD')
    expect(await port.remove(attempt(8))).toMatchObject({
      ok: true,
      value: { kept: expect.stringContaining('1 commits') },
    })
    sh(clone(8), 'git', 'push', '-q', 'origin', ':refs/heads/side')
    sh(clone(8), 'git', 'reset', '-q', '--hard', local)

    sh(clone(8), 'git', 'push', '-q')
    writeFileSync(join(clone(8), 'work.txt'), 'edited\n')
    expect(await port.remove(attempt(8))).toEqual({
      ok: true,
      value: { kept: 'its clone has uncommitted changes to tracked files' },
    })
    sh(clone(8), 'git', 'stash', '-q')
    expect(await port.remove(attempt(8))).toMatchObject({
      ok: true,
      value: { kept: expect.stringContaining('commits') },
    })
    sh(clone(8), 'git', 'stash', 'drop', '-q')

    // what the lead writes into its clone's config runs nothing on the host
    const ran = join(base, 'ran')
    sh(clone(8), 'git', 'config', 'core.fsmonitor', `touch '${ran}'; false`)

    expect(await port.remove(attempt(8))).toEqual({ ok: true, value: { removed: true } })
    expect(existsSync(ran)).toBe(false)
    expect(existsSync(clone(8))).toBe(false)
    expect(existsSync(hostPath('out/8-1.git'))).toBe(false)
    expect(sh(repo, 'git', 'rev-parse', 'factory/8-1')).toBe(local)
    expect(await port.remove(attempt(8))).toEqual({ ok: true, value: { removed: true } })
  })

  test('the branch goes back through the hub, so no hook or config the lead wrote runs on the host', async () => {
    const port = checkouts()
    expect((await port.open(attempt(10))).ok).toBe(true)
    commit(clone(10), 'work.txt', 'pushed\n')
    sh(clone(10), 'git', 'push', '-q')
    expect((await port.twin(attempt(10))).ok).toBe(true)
    const tree = join(repo, '.claude', 'worktrees', 'factory-10-1')
    // what a land does: the branch is rebased on the mini
    sh(tree, 'git', 'commit', '-q', '--amend', '-m', 'landed')
    const landed = sh(tree, 'git', 'rev-parse', 'HEAD')

    const ran = join(base, 'planted-ran')
    const out = hostPath('out/10-1.git')
    const hooks = join(base, 'planted')
    for (const dir of [join(out, 'hooks'), hooks]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'pre-receive'), `#!/bin/sh\ntouch '${ran}'\n`)
      chmodSync(join(dir, 'pre-receive'), 0o755)
    }
    sh(out, 'git', 'config', 'core.hooksPath', hooks)
    sh(out, 'git', 'config', 'core.alternateRefsCommand', `touch '${ran}'; true`)

    const back = await port.giveBack(attempt(10))
    expect(back).toEqual({ ok: true, value: { ref: 'refs/factory/back/10-1', sha: landed } })
    // the out repo still holds what the lead pushed, which must not undo the rebase
    expect((await port.fetchBranch(attempt(10))).ok).toBe(true)
    expect(sh(repo, 'git', 'rev-parse', 'factory/10-1')).toBe(landed)
    expect(existsSync(ran)).toBe(false)

    sh(clone(10), 'git', 'fetch', '-q', 'origin', 'refs/factory/back/10-1')
    expect(sh(clone(10), 'git', 'rev-parse', 'FETCH_HEAD')).toBe(landed)
    sh(clone(10), 'git', 'reset', '-q', '--hard', landed)
    // the control: a push into the out repo does run what was planted there
    sh(clone(10), 'git', 'push', '-q')
    expect(existsSync(ran)).toBe(true)

    // the local default branch follows what the lead fetches
    const moved = sh(repo, 'git', 'commit-tree', '-p', 'origin/main', '-m', 'moved', 'origin/main^{tree}')
    sh(repo, 'git', 'push', '-q', 'origin', `${moved}:main`)
    expect((await port.giveBack(attempt(10))).ok).toBe(true)
    sh(clone(10), 'git', 'fetch', '-q', 'origin')
    expect(sh(clone(10), 'git', 'rev-parse', 'main')).toBe(moved)

    const next = commit(clone(10), 'work.txt', 'after the land\n')
    sh(clone(10), 'git', 'push', '-q')
    rmSync(ran)
    expect(await port.fetchBranch(attempt(10))).toEqual({ ok: true, value: { sha: next } })
    expect(sh(tree, 'git', 'rev-parse', 'HEAD')).toBe(next)
    expect(await port.remove(attempt(10))).toEqual({ ok: true, value: { removed: true } })
    expect(existsSync(ran)).toBe(false)
  })

  test('a down link is an error that says so, and an unknown host is refused', async () => {
    const port = checkouts()
    down = true
    expect(await port.open(attempt(9))).toEqual({ ok: false, error: { kind: 'gone', detail: 'the link is down' } })
    down = false
    expect(await port.fetchBranch({ ...attempt(9), host: 'other' })).toMatchObject({
      ok: false,
      error: { kind: 'refused' },
    })
  })
})
