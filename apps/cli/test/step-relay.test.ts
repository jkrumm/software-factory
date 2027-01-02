import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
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
  quick:
    make: quick-check
    remote: true
    vars: [N]
`
const MAKEFILE = 'quick-check:\n\t@echo in the container $(N)\n\t@exit 0\n'

let base: string
let clone: string
let hub: string
let out: string
let server: ReturnType<typeof Bun.serve>
const bodies: { kind: string; flags: string[]; step: { name: string; vars: object; sha: string } }[] = []
/** whether the lead's host has no room, and how the step the mini ran ended */
let hostFull = false
let ranExit = 3
/** what the mini answers as the step's returned paths */
let returns = ['out']
/** while set, the mini takes one step at a time and answers each with its own exit code after a moment */
let oneAtATime: { running: string | null; refused: number; pushed: string[] } | null = null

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
  writeFileSync(join(clone, 'Makefile'), MAKEFILE)
  git(clone, 'add', '-A')
  git(clone, 'commit', '-qm', 'one')
  git(clone, 'push', '-q', 'origin', 'HEAD:main')
  git(clone, 'remote', 'set-url', '--push', 'origin', out)
  server = Bun.serve({
    unix: join(base, 'a.sock'),
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path.includes('/slots/')) {
        if (request.method !== 'PUT') return Response.json({ released: true, green: null })
        const asked = (await request.json()) as { name: string; relay?: boolean }
        const relay = hostFull && asked.relay === true
        const slot = { id: path.split('/').at(-1), name: asked.name, leaseMs: 60_000, ahead: 0, runMs: 60_000 }
        return Response.json(
          relay
            ? { ...slot, granted: false, slot: null, why: 'vps is full; room on laptop', relay: true }
            : { ...slot, granted: true, slot: 1 },
        )
      }
      if (path.includes('/step-costs')) return Response.json({ released: true })
      if (oneAtATime) {
        const mini = oneAtATime
        if (request.method === 'POST') {
          const { step } = (await request.json()) as (typeof bodies)[number]
          if (mini.running) {
            mini.refused++
            return Response.json({ error: `the step ${mini.running} of this attempt runs` }, { status: 409 })
          }
          mini.running = step.name
          mini.pushed.push(git(out, 'rev-parse', 'refs/factory/steps/7-1') === step.sha ? step.name : 'overwritten')
          return Response.json({ id: step.name, kind: 'step', attached: false, flags: [], head: null })
        }
        await Bun.sleep(100)
        const exit = new URL(request.url).searchParams.get('id') === 'e2e' ? 3 : 4
        mini.running = null
        return Response.json({ data: '', next: 0, running: false, exit, notice: null, written: null })
      }
      if (request.method === 'POST') {
        bodies.push((await request.json()) as (typeof bodies)[number])
        return Response.json({ id: '1', kind: 'step', attached: false, flags: [], head: null, returns })
      }
      const data = Buffer.from('e2e: 1 failed\n')
      return Response.json({
        data: data.toString('base64'),
        next: data.length,
        running: false,
        exit: ranExit,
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
    // a recipe's held-slot word is no variable of the step
    bodies.length = 0
    await run(['make', 'test-e2e', 'FACTORY_SLOT_ACTIVE=1', 'SHARD=1/2'])
    expect(bodies[0]?.step.vars).toEqual({ SHARD: '1/2' })
    // an environment's `$` survives make's expansion on the mini; a typed assignment stays as typed
    bodies.length = 0
    await run(['make', 'test-e2e', 'SHARD=$(N)'], undefined, { GREP: '^a$b' })
    expect(bodies[0]?.step).toMatchObject({ vars: { GREP: '^a$$b', SHARD: '$(N)' } })
  })

  test('a recipe’s own make line is the step of its target: its typed values reach the mini past make’s quiet flags', async () => {
    bodies.length = 0
    await run(['make', '--no-print-directory', 'test-e2e', 'FACTORY_SLOT_ACTIVE=1', 'SHARD=1/2'], 'proj e2e')
    expect(bodies[0]?.step).toMatchObject({ name: 'e2e', vars: { SHARD: '1/2' } })
    expect(Object.keys(bodies[0]?.step.vars ?? {})).toEqual(['SHARD'])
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

  test('two at once both end with their own exit code: the second waits for the first', async () => {
    writeFileSync(
      join(clone, 'project.yaml'),
      'steps:\n  defaults: { image: Dockerfile }\n  e2e: { make: test-e2e }\n  unit: { make: test }\n',
    )
    oneAtATime = { running: null, refused: 0, pushed: [] }
    const both = await Promise.all([run(['make', 'test-e2e']), run(['make', 'test'], 'proj unit')])
    const { refused, pushed } = oneAtATime
    oneAtATime = null
    writeFileSync(join(clone, 'project.yaml'), PROJECT)
    expect(both.map((ran) => ran.code)).toEqual([3, 4])
    expect(refused).toBe(0)
    expect(pushed.toSorted()).toEqual(['e2e', 'unit'])
    expect(both.map((ran) => ran.notes).join('')).toContain('waits: another step of this attempt')
  })

  test('any other step runs in the container', async () => {
    bodies.length = 0
    expect((await run(['make', 'test'])).code).toBeNull()
    expect((await run(['bun', 'test', 'x'])).code).toBeNull()
    expect((await run(['bun', 'test'], 'proj unit')).code).toBeNull()
    expect(bodies).toEqual([])
  })
})

describe('a remote: true step of a lead whose host is full', () => {
  /** `factory slot run` as the lead's make calls it, from the worktree's root. */
  async function slotRun(...command: string[]) {
    return slotRunWith([], ...command)
  }
  async function slotRunWith(flags: string[], ...command: string[]) {
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, '../bin/factory.ts'), 'slot', 'run', ...flags, '--', ...command],
      {
        cwd: clone,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'lead',
          GIT_AUTHOR_EMAIL: 'lead@example.com',
          GIT_COMMITTER_NAME: 'lead',
          GIT_COMMITTER_EMAIL: 'lead@example.com',
          FACTORY_API_SOCKET: join(base, 'a.sock'),
          FACTORY_SESSION: 'lead-7-1',
          FACTORY_SLOT_ACTIVE: '',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [said, notes] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
    return { code: await child.exited, said, notes }
  }
  const sent = () => {
    bodies.length = 0
    returns = []
    return bodies
  }

  test('goes off the host with the mini told never to take it, exit code and output as it ran there', async () => {
    const asked = sent()
    hostFull = true
    const ran = await slotRun('make', '--no-print-directory', 'quick-check', 'N=4')
    expect(ran).toMatchObject({ code: 3, said: 'e2e: 1 failed\n' })
    expect(asked[0]).toMatchObject({
      kind: 'step',
      flags: ['--off-mini', '--relayed'],
      step: { name: 'quick', vars: { N: '4' } },
    })
  })

  test('the line a recipe types inside its own slot run is sent, without the held-slot word', async () => {
    const asked = sent()
    hostFull = true
    const ran = await slotRun('/usr/bin/make', '--no-print-directory', 'quick-check', 'FACTORY_SLOT_ACTIVE=1', 'N=4')
    expect(ran).toMatchObject({ code: 3, said: 'e2e: 1 failed\n' })
    expect(asked.map((body) => body.step.vars)).toEqual([{ N: '4' }])
  })

  test('stays in the container while its host has room', async () => {
    const asked = sent()
    hostFull = false
    expect(await slotRun('make', '--no-print-directory', 'quick-check')).toMatchObject({
      code: 0,
      said: 'in the container\n',
    })
    expect(asked).toEqual([])
  })

  test('runs in the container where no step host ran it', async () => {
    const asked = sent()
    hostFull = true
    ranExit = 75
    const ran = await slotRun('make', 'quick-check')
    ranExit = 3
    expect(ran.code).toBe(0)
    expect(ran.said).toContain('in the container')
    expect(asked).toHaveLength(1)
  })

  test('a --mac command the mini does not take is refused, never run in the container', async () => {
    const asked = sent()
    hostFull = false
    const ran = await slotRunWith(['--mac'], 'make', 'quick-check')
    expect(ran.code).not.toBe(0)
    expect(ran.said).not.toContain('in the container')
    expect(ran.notes).toContain('factory lead to-mini issue_7 --attempt 1')
    expect(ran.notes).not.toContain('factory: "')
    expect(asked).toEqual([])
  })

  test('the run line of a command in the container names the lead host, not the mini', async () => {
    const ran = await slotRun('echo', 'typed')
    expect(ran.notes).toContain('"echo" runs on this lead host')
    expect(ran.notes).toContain('ended on this lead host (exit 0)')
  })

  test('runs in the container while another step of the attempt is at the mini', async () => {
    const asked = sent()
    hostFull = true
    const lock = join(clone, '.git', 'factory-step.lock')
    symlinkSync(String(process.pid), lock)
    const ran = await slotRun('make', 'quick-check')
    rmSync(lock)
    expect(ran.code).toBe(0)
    expect(ran.said).toContain('in the container')
    expect(asked).toEqual([])
  })

  test('a lock that cannot be read is said as it is, never as a busy mini', async () => {
    const asked = sent()
    hostFull = true
    const lock = join(clone, '.git', 'factory-step.lock')
    symlinkSync('no-pid', lock)
    const ran = await slotRun('make', 'quick-check')
    rmSync(lock)
    expect(ran.said).toContain('not a pid')
    expect(ran.said).toContain('in the container')
    expect(asked).toEqual([])
  })

  test('a command that is not the step’s own make call is never sent', async () => {
    const asked = sent()
    hostFull = true
    expect((await slotRun('make', 'quick-check', 'OTHER=1')).code).toBe(0)
    expect((await slotRun('echo', 'typed')).code).toBe(0)
    expect(asked).toEqual([])
  })
})
