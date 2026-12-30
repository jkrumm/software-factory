import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { run } from '../src/run.ts'

const base = realpathSync(mkdtempSync('/tmp/factory-relay-programs-cli-'))
const work = join(base, 'work')
const clone = join(work, 'clone')
const bin = join(base, 'bin')
const origin = join(base, 'origin.git')
const made = join(base, 'made.log')
mkdirSync(clone, { recursive: true })
mkdirSync(bin)
const git = (cwd: string, ...args: string[]) => {
  const done = Bun.spawnSync(['git', '-C', cwd, '-c', 'user.name=lead', '-c', 'user.email=lead@example.com', ...args])
  if (done.exitCode !== 0) throw new Error(done.stderr.toString())
}
Bun.spawnSync(['git', 'init', '-q', '--bare', origin])
git(clone, 'init', '-q', '-b', 'main')
git(clone, 'commit', '-q', '--allow-empty', '-m', 'one')
git(clone, 'remote', 'add', 'origin', origin)
git(clone, 'push', '-q', '-u', 'origin', 'main')

const line = (event: object) => `${JSON.stringify(event)}\n`
const piece = (text: string) => Buffer.from(text).toString('base64')

const asked: { path: string; body: unknown }[] = []
let stream: string[] = []
const socket = join(base, 'api.sock')
const server = Bun.serve({
  unix: socket,
  fetch: async (request) => {
    const url = new URL(request.url)
    const body = request.method === 'POST' ? await request.json() : null
    asked.push({ path: url.pathname, body })
    if (url.pathname === '/v1/relay') {
      if ((body as { program: string }).program === 'docker')
        return Response.json({
          exit: 2,
          stdout: '',
          stderr: 'factory relay: docker is not on this host; factory lead to-mini\n',
        })
      return new Response(stream.join(''), { headers: { 'content-type': 'application/x-ndjson' } })
    }
    if (request.method === 'POST')
      return Response.json({ id: 'r1', kind: 'verify', attached: false, flags: ['verify'], head: 'abc' })
    return Response.json({
      data: piece('verify is red\n'),
      next: 14,
      running: false,
      exit: 2,
      notice: null,
      written: null,
    })
  },
})
afterAll(async () => {
  await server.stop(true)
  rmSync(base, { recursive: true, force: true })
})
beforeEach(() => {
  asked.length = 0
  stream = []
})

const env = { PATH: process.env.PATH, FACTORY_API_SOCKET: socket, FACTORY_SESSION: 'lead-7-1' }

async function factory(argv: string[], stdin = '') {
  let out = ''
  let err = ''
  const exit = await run(argv, {
    env,
    out: (text) => (out += text),
    err: (text) => (err += text),
    stdin: async () => stdin,
    readFile: async () => '',
    cwd: () => clone,
  })
  return { exit, out, err }
}

describe('factory relay of a program', () => {
  test('a streamed answer writes both streams and ends with the exit code of the program', async () => {
    stream = [
      line({ out: piece('run 1 ') }),
      line({ err: piece('slow\n') }),
      line({ out: piece('failed\n') }),
      line({ exit: 8 }),
    ]
    const ran = await factory(['relay', 'gh', '--', 'run', 'watch', '1', '--exit-status'])
    expect(ran).toEqual({ exit: 8, out: 'run 1 failed\n', err: 'slow\n' })
  })

  test('a stream that ends without an exit code is no success', async () => {
    stream = [line({ out: piece('half') })]
    const ran = await factory(['relay', 'gh', '--', 'run', 'watch', '1'])
    expect(ran.exit).not.toBe(0)
    expect(ran.err).toContain('without an exit code')
  })

  test("--help after -- is the program's", async () => {
    stream = [line({ exit: 0 })]
    await factory(['relay', 'gh', '--', 'run', 'view', '--help'])
    expect(asked[0]?.body).toMatchObject({ program: 'gh', argv: ['run', 'view', '--help'] })
  })

  test('a refused program answers its line and a non-zero exit', async () => {
    const ran = await factory(['relay', 'docker', '--', 'ps'])
    expect(ran.exit).toBe(2)
    expect(ran.err).toContain('to-mini')
  })

  test('the body of gh pr edit --body-file - is sent along', async () => {
    stream = [line({ exit: 0 })]
    await factory(['relay', 'gh', '--', 'pr', 'edit', '--body-file', '-'], 'the text')
    expect(asked[0]?.body).toMatchObject({ stdin: 'the text' })
  })

  test('make verify asks the request runner, and its red exit code reaches the caller', async () => {
    const ran = await factory(['relay', 'make', '--', '-C', clone, 'verify'])
    expect(ran.err).toBe('')
    expect(ran.out).toBe('verify is red\n')
    expect(ran.exit).toBe(2)
    const head = Bun.spawnSync(['git', '-C', clone, 'rev-parse', 'HEAD']).stdout.toString().trim()
    expect(asked[0]).toEqual({ path: '/v1/issues/issue_7/requests', body: { kind: 'verify', flags: ['verify'], head } })
  })

  test('make verify with an uncommitted file asks nothing of the mini', async () => {
    const file = join(clone, 'new.test.ts')
    writeFileSync(file, '')
    const ran = await factory(['relay', 'make', '--', 'verify'])
    rmSync(file)
    expect(ran.exit).not.toBe(0)
    expect(ran.err + ran.out).toContain('uncommitted')
    expect(asked).toEqual([])
  })

  test('make verify below the root of the checkout is not the verify of the root', async () => {
    mkdirSync(join(clone, 'sub'), { recursive: true })
    await factory(['relay', 'make', '--', '-C', 'sub', 'verify'])
    expect(asked.map((one) => one.path)).toEqual(['/v1/relay'])
  })
})

const shim = (name: string) => join(import.meta.dir, '..', '..', '..', 'deploy', 'leads', 'shims', name)
const fake = (name: string) => {
  const path = join(bin, name)
  writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> '${made}'\n`)
  chmodSync(path, 0o755)
  return path
}
fake('factory')
const hostMake = fake('make')

describe('the shims of the kit', () => {
  test.each(['gh', 'rollhook', 'docker', 'ssh', 'secrets-run', 'playwright-cli', 'shared-chrome', 'launchctl'])(
    '%s asks the relay with its own arguments',
    (name) => {
      rmSync(made, { force: true })
      Bun.spawnSync(['sh', shim(name), 'ps', '-a'], { env: { PATH: `${bin}:${process.env.PATH}` } })
      expect(readFileSync(made, 'utf8')).toBe(`factory relay ${name} -- ps -a\n`)
    },
  )

  test("make goes to the mini for verify in the lead's work alone", () => {
    rmSync(made, { force: true })
    const env = { PATH: `${bin}:${process.env.PATH}`, LEAD_MAKE_BIN: hostMake, LEAD_WORK_DIR: work }
    const make = (cwd: string, ...args: string[]) => Bun.spawnSync(['sh', shim('make'), ...args], { cwd, env })
    make(clone, 'verify')
    make(clone, 'check-fast')
    make(base, 'verify')
    expect(readFileSync(made, 'utf8')).toBe('factory relay make -- verify\nmake check-fast\nmake verify\n')
  })
})
