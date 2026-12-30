import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { remoteStepVerb } from '../src/lead-step.ts'

const PROJECT = `steps:
  e2e:
    dockerfile: Dockerfile
    make: test-e2e
    vars: [GREP, SHARD]
    carry: [secret.env]
    returns: [out]
  unit:
    make: test
`

let base: string
let clone: string
let hub: string
let out: string
let server: ReturnType<typeof Bun.serve>
const bodies: { kind: string; flags: string[]; step: { name: string; vars: object; sha: string } }[] = []
/** what the mini answers as the step's returned paths */
let returns = ['out']

const git = (cwd: string, ...args: string[]): string => {
  const done = Bun.spawnSync(['git', '-c', 'user.name=lead', '-c', 'user.email=lead@example.com', ...args], { cwd })
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

/** The files the mini gives back: a commit of them alone in the hub. */
function givenBack(): { ref: string; sha: string } {
  const mini = mkdtempSync(join(base, 'mini-'))
  git(mini, 'init', '-q')
  mkdirSync(join(mini, 'out'))
  writeFileSync(join(mini, 'out', 'report.txt'), 'seen\n')
  git(mini, 'add', '-A')
  const sha = git(mini, 'commit-tree', git(mini, 'write-tree'), '-m', 'returns')
  git(mini, 'push', '-q', hub, `+${sha}:refs/factory/step-returns/7-1`)
  return { ref: 'refs/factory/step-returns/7-1', sha }
}

beforeAll(() => {
  base = realpathSync(mkdtempSync('/tmp/factory-step-cli-'))
  hub = join(base, 'hub.git')
  out = join(base, 'out.git')
  clone = join(base, 'clone')
  git(base, 'init', '-q', '--bare', '-b', 'main', hub)
  git(base, 'init', '-q', '--bare', '-b', 'main', out)
  git(base, 'clone', '-q', hub, clone)
  writeFileSync(join(clone, 'project.yaml'), PROJECT)
  writeFileSync(join(clone, '.gitignore'), 'secret.env\nout/\n')
  writeFileSync(join(clone, 'work.txt'), 'committed\n')
  git(clone, 'add', '-A')
  git(clone, 'commit', '-qm', 'one')
  git(clone, 'push', '-q', 'origin', 'HEAD:main')
  git(clone, 'remote', 'set-url', '--push', 'origin', out)
  server = Bun.serve({
    unix: join(base, 'a.sock'),
    async fetch(request) {
      if (request.method === 'POST') {
        bodies.push((await request.json()) as (typeof bodies)[number])
        return Response.json({ id: '1', kind: 'step', attached: false, flags: [], head: null, returns })
      }
      const data = Buffer.from('e2e: 1 failed\n')
      return Response.json({
        data: data.toString('base64'),
        next: data.length,
        running: false,
        exit: 3,
        notice: null,
        written: givenBack(),
      })
    },
  })
})

afterAll(() => {
  void server.stop(true)
  rmSync(base, { recursive: true, force: true })
})

async function run(command: string[], name?: string, env: Record<string, string> = {}) {
  const said: string[] = []
  const notes: string[] = []
  const io = {
    // the snapshot is a commit, and a test host has no git identity of its own
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'lead',
      GIT_AUTHOR_EMAIL: 'lead@example.com',
      GIT_COMMITTER_NAME: 'lead',
      GIT_COMMITTER_EMAIL: 'lead@example.com',
      ...env,
      FACTORY_API_SOCKET: join(base, 'a.sock'),
      FACTORY_SESSION: 'lead-7-1',
    },
    out: (text: string) => void said.push(text),
    err: (text: string) => void notes.push(text),
    stdin: async () => '',
    readFile: async () => '',
  }
  const call = { command, name, again: false, confirm: false }
  const code = await remoteStepVerb(call, { issue: 7, attempt: 1 }, io, clone)
  return { code, said: said.join(''), notes: notes.join('') }
}

describe('a declared step of a lead on another machine', () => {
  test('a snapshot with the edit and the carried file is pushed, the typed command is not sent', async () => {
    writeFileSync(join(clone, 'work.txt'), 'uncommitted\n')
    writeFileSync(join(clone, 'secret.env'), 'carried\n')
    const ran = await run(['sh', '-c', 'docker run something-typed'], 'proj e2e', { GREP: 'login' })
    expect(ran).toMatchObject({ code: 3, said: 'e2e: 1 failed\n' })
    const [body] = bodies
    expect(body).toMatchObject({ kind: 'step', flags: [], step: { name: 'e2e', vars: { GREP: 'login' } } })
    expect(JSON.stringify(body)).not.toContain('something-typed')
    expect(git(out, 'rev-parse', 'refs/factory/steps/7-1')).toBe(body?.step.sha ?? '')
    expect(git(out, 'show', `${body?.step.sha}:work.txt`)).toBe('uncommitted')
    expect(git(out, 'show', `${body?.step.sha}:secret.env`)).toBe('carried')
    expect(readFileSync(join(clone, 'out', 'report.txt'), 'utf8')).toBe('seen\n')
    // the worktree and its index are as they were
    expect(git(clone, 'status', '--porcelain')).toBe('M work.txt')
  })

  test('a make call of its target is the step, with the values of its command line', async () => {
    bodies.length = 0
    expect((await run(['make', 'test-e2e', 'SHARD=1/2', 'OTHER=x'])).code).toBe(3)
    expect(bodies[0]?.step).toMatchObject({ name: 'e2e', vars: { SHARD: '1/2', OTHER: 'x' } })
    // an environment's `$` survives make's expansion on the mini; a typed assignment stays as typed
    bodies.length = 0
    await run(['make', 'test-e2e', 'SHARD=$(N)'], undefined, { GREP: '^a$b' })
    expect(bodies[0]?.step).toMatchObject({ vars: { GREP: '^a$$b', SHARD: '$(N)' } })
  })

  test('a returned path outside the worktree is refused and nothing is written', async () => {
    rmSync(join(clone, 'out'), { recursive: true, force: true })
    returns = ['out', '../outside']
    const ran = await run(['make', 'test-e2e'])
    expect(ran.said).toContain('leaves the worktree')
    expect(ran.code).toBe(3)
    expect(existsSync(join(clone, 'out'))).toBe(false)
    expect(existsSync(join(base, 'outside'))).toBe(false)
    returns = ['out']
  })

  test('a default image and the new words make a step the mini’s too, as the factory reads them', async () => {
    bodies.length = 0
    writeFileSync(join(clone, 'project.yaml'), 'steps:\n  defaults: { image: Dockerfile }\n  unit: { make: test }\n')
    expect((await run(['bun', 'test'], 'proj unit')).code).toBe(3)
    writeFileSync(join(clone, 'project.yaml'), 'steps:\n  unit: { make: test, where: mini, why: needs the host }\n')
    expect((await run(['make', 'test'])).code).toBe(3)
    expect(bodies.map((body) => body.step.name)).toEqual(['unit', 'unit'])
    writeFileSync(join(clone, 'project.yaml'), PROJECT)
  })

  test('any other step runs in the container', async () => {
    bodies.length = 0
    expect((await run(['make', 'test'])).code).toBeNull()
    expect((await run(['bun', 'test', 'x'])).code).toBeNull()
    expect((await run(['bun', 'test'], 'proj unit')).code).toBeNull()
    expect(bodies).toEqual([])
  })
})
