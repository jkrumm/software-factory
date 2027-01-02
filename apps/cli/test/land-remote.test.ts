import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { remoteDeployVerb, remoteLandVerb, remoteLeadIn } from '../src/lead-remote.ts'

/** A red land's output, split inside a two-byte character and holding a byte no encoding reads. */
const CHUNKS = [Buffer.from([0x72, 0x65, 0x64, 0x20, 0xc3]), Buffer.from([0xbc, 0x20, 0xff, 0x0a])]

let base: string
let clone: string
let hub: string
let server: ReturnType<typeof Bun.serve>
const paths: string[] = []
const bodies: unknown[] = []
/** what the mini does to the hub when the land ends */
let rebase: () => void = () => {}
let written: string | null = null

const git = (cwd: string, ...args: string[]): string => {
  const done = Bun.spawnSync(['git', '-c', 'user.name=lead', '-c', 'user.email=lead@example.com', ...args], { cwd })
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

beforeAll(() => {
  base = mkdtempSync('/tmp/factory-remote-')
  hub = join(base, 'hub.git')
  clone = join(base, 'clone')
  git(base, 'init', '-q', '--bare', '-b', 'main', hub)
  git(base, 'clone', '-q', hub, clone)
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'one')
  git(clone, 'push', '-q', 'origin', 'HEAD:main')
  git(clone, 'checkout', '-q', '-b', 'factory/7-1')
  git(clone, 'commit', '-q', '--allow-empty', '-m', 'work')
  // as `open` sets a lead's clone up: a rebased branch is no fast-forward
  git(clone, 'config', 'remote.origin.push', '+refs/heads/factory/7-1:refs/heads/factory/7-1')
  server = Bun.serve({
    unix: join(base, 'a.sock'),
    async fetch(request) {
      const url = new URL(request.url)
      paths.push(`${request.method} ${url.pathname}`)
      if (request.method === 'POST') {
        const body = (await request.json()) as { kind: string }
        bodies.push(body)
        const head = body.kind === 'land' ? git(hub, 'rev-parse', 'factory/7-1') : null
        return Response.json({ id: '1', kind: body.kind, attached: false, flags: [], head })
      }
      const at = Number(url.searchParams.get('offset'))
      const index = at === 0 ? 0 : 1
      const data = CHUNKS[index] ?? Buffer.alloc(0)
      if (index === 1) rebase()
      return Response.json({
        data: data.toString('base64'),
        next: at + data.length,
        running: index === 0,
        exit: index === 0 ? null : 7,
        notice: null,
        written: index === 0 || written === null ? null : { ref: 'refs/factory/back/7-1', sha: written },
      })
    },
  })
})

afterAll(() => {
  void server.stop(true)
  rmSync(base, { recursive: true, force: true })
})

const io = () => {
  const out: string[] = []
  const err: string[] = []
  return {
    out,
    err,
    env: { ...process.env, FACTORY_API_SOCKET: join(base, 'a.sock'), FACTORY_SESSION: 'lead-7-1' },
    io: {
      env: { ...process.env, FACTORY_API_SOCKET: join(base, 'a.sock'), FACTORY_SESSION: 'lead-7-1' },
      out: (text: string) => void out.push(text),
      err: (text: string) => void err.push(text),
      stdin: async () => '',
      readFile: async () => '',
    },
  }
}

const LEAD = { issue: 7, attempt: 1 }

describe('factory land of a lead on another machine', () => {
  test('a socket and a lead’s session make a remote lead, and nothing less does', () => {
    expect(remoteLeadIn({ FACTORY_API_SOCKET: '/s', FACTORY_SESSION: 'lead-7-2' })).toEqual({ issue: 7, attempt: 2 })
    expect(remoteLeadIn({ FACTORY_SESSION: 'lead-7-2' })).toBeNull()
    expect(remoteLeadIn({ FACTORY_API_SOCKET: '/s', FACTORY_SESSION: 'thread-1' })).toBeNull()
  })

  test('the red output and exit 7 reach the caller, the log ends rc=7 and the checkout follows the mini', async () => {
    const mini = join(base, 'mini')
    let rebased = ''
    rebase = () => {
      git(base, 'clone', '-q', '-b', 'factory/7-1', hub, mini)
      git(mini, 'commit', '-q', '--amend', '--allow-empty', '-m', 'rebased')
      // the mini gives it back in the hub, never into the lead's out repo
      git(mini, 'push', '-q', 'origin', 'HEAD:refs/factory/back/7-1')
      rebased = git(mini, 'rev-parse', 'HEAD')
      written = rebased
    }
    const log = join(base, 'land.log')
    const caller = io()
    const code = await remoteLandVerb(['--allow-red', '--log', log], { io: caller.io, lead: LEAD, cwd: clone })
    expect(code).toBe(7)
    expect(caller.out.join('')).toBe('red ü \uFFFD\n')
    expect(readFileSync(log)).toEqual(Buffer.concat([...CHUNKS, Buffer.from('rc=7\n')]))
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(rebased)
    // and the clone itself pushed it on
    expect(git(hub, 'rev-parse', 'factory/7-1')).toBe(rebased)
    expect(bodies).toEqual([{ kind: 'land', flags: ['--allow-red'] }])
    // no hand-over is asked: the land is the mini's
    expect(paths.filter((path) => path.includes('hand-over'))).toEqual([])
  })

  test('a land whose branch was not written back leaves the checkout where it stands', async () => {
    const before = git(clone, 'rev-parse', 'HEAD')
    written = null
    rebase = () => {}
    expect(await remoteLandVerb([], { io: io().io, lead: LEAD, cwd: clone })).toBe(7)
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(before)
    bodies.length = 0
  })

  test('the branch of the attempt is pushed under its own name without an upstream, a rebase written back too', async () => {
    expect(() => git(clone, 'rev-parse', '@{upstream}')).toThrow()
    git(clone, 'commit', '-q', '--allow-empty', '-m', 'no upstream')
    const mini = join(base, 'mini-2')
    let pushed = ''
    let rebased = ''
    rebase = () => {
      git(base, 'clone', '-q', '-b', 'factory/7-1', hub, mini)
      pushed = git(mini, 'rev-parse', 'HEAD')
      git(mini, 'commit', '-q', '--amend', '--allow-empty', '-m', 'rebased two')
      git(mini, 'push', '-q', '-f', 'origin', 'HEAD:refs/factory/back/7-1')
      rebased = git(mini, 'rev-parse', 'HEAD')
      written = rebased
    }
    const before = git(clone, 'rev-parse', 'HEAD')
    expect(await remoteLandVerb([], { io: io().io, lead: LEAD, cwd: clone })).toBe(7)
    expect(pushed).toBe(before)
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(rebased)
    expect(git(hub, 'rev-parse', 'refs/heads/factory/7-1')).toBe(rebased)
    written = null
    rebase = () => {}
    bodies.length = 0
  })

  test('a land from another branch pushes and asks nothing: the mini would land the attempt branch', async () => {
    git(clone, 'checkout', '-q', '--no-track', '-b', 'plan-put/demo-1')
    const before = paths.length
    const out = io()
    expect(await remoteLandVerb([], { io: out.io, lead: LEAD, cwd: clone })).not.toBe(0)
    expect(out.out.join('')).toContain('lands only this attempt')
    expect(paths).toHaveLength(before)
    expect(git(hub, 'branch', '--list', 'plan-put/*')).toBe('')
    git(clone, 'checkout', '-q', 'factory/7-1')
  })

  test('uncommitted work and a malformed --project ask nothing of the mini', async () => {
    const before = paths.length
    await expect(remoteLandVerb(['--project', '../other'], { io: io().io, lead: LEAD, cwd: clone })).rejects.toThrow(
      '--project',
    )
    writeFileSync(join(clone, 'file'), 'x')
    git(clone, 'add', 'file')
    expect(await remoteLandVerb([], { io: io().io, lead: LEAD, cwd: clone })).toBe(5)
    git(clone, 'reset', '-q', '--hard')
    expect(paths.length).toBe(before)
  })

  test('deploy-lock asks for make deploy alone', async () => {
    const to = { io: io().io, lead: LEAD, cwd: clone }
    await expect(remoteDeployVerb({ project: 'mine', command: ['sh', '-c', 'x'] }, to)).rejects.toThrow('make deploy')
    await expect(remoteDeployVerb({ project: 'mine', command: ['make', 'deploy', 'DRY_RUN=1'] }, to)).rejects.toThrow(
      'make deploy',
    )
    bodies.length = 0
    rebase = () => {}
    expect(await remoteDeployVerb({ project: 'mine', command: ['make', '-B', '-C', '/x', 'deploy'] }, to)).toBe(7)
    expect(bodies).toEqual([{ kind: 'deploy', flags: [], project: 'mine' }])
  })

  test.each(['DRY_RUN', 'FACTORY_REF', 'FACTORY_DEPLOY_FORCE'])(
    'deploy-lock with %s set asks nothing of the mini',
    async (name) => {
      const own = io().io
      const to = { io: { ...own, env: { ...own.env, [name]: '1' } }, lead: LEAD, cwd: clone }
      const before = paths.length
      await expect(remoteDeployVerb({ project: 'mine', command: ['make', 'deploy'] }, to)).rejects.toThrow(name)
      expect(paths.length).toBe(before)
    },
  )
})
