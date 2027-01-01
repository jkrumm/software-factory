import { afterAll, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { RelayAnswer } from '@software-factory/contract'
import { run } from '../src/run.ts'

const base = realpathSync(mkdtempSync('/tmp/factory-relay-cli-'))
const clone = join(base, 'clone')
const tmp = join(base, 'tmp')
/** the mini's paths the server answers with */
const jobRoot = '/mini/.agw/review/jobs'
const jobDir = `${jobRoot}/rv_abc`
const repo = '/mini/root/proj'
const twin = `${repo}/.claude/worktrees/factory-7-1`
mkdirSync(clone)
mkdirSync(tmp)
const git = (...args: string[]) => {
  const done = Bun.spawnSync(['git', '-C', clone, '-c', 'user.name=lead', '-c', 'user.email=lead@example.com', ...args])
  if (done.exitCode !== 0) throw new Error(done.stderr.toString())
  return done.stdout.toString().trim()
}
git('init', '-q', '-b', 'main')
git('commit', '-q', '--allow-empty', '-m', 'one')
const head = git('rev-parse', 'HEAD')

const file = (path: string, text: string) => ({ path, base64: Buffer.from(text).toString('base64') })
const prompt = `job=${jobDir} worktree=${jobDir}/tree twin=${twin}/AGENTS.md repo=${repo}/node_modules`
const answer: RelayAnswer = {
  exit: 0,
  stdout: JSON.stringify({ jobDir, worktree: `${jobDir}/tree`, prompt }),
  stderr: '',
  job: {
    id: 'rv_abc',
    head,
    jobDir,
    worktree: `${jobDir}/tree`,
    checkouts: [twin, repo],
    files: [file('prompt.txt', prompt), file('job.json', JSON.stringify({ worktree: `${jobDir}/tree` }))],
  },
}

const asked: unknown[] = []
const socket = join(base, 'api.sock')
const server = Bun.serve({
  unix: socket,
  fetch: async (request) => {
    asked.push(await request.json())
    return Response.json(answer)
  },
})
afterAll(async () => {
  await server.stop(true)
  rmSync(base, { recursive: true, force: true })
})

async function factory(argv: string[], stdin = '', at = socket) {
  let out = ''
  let err = ''
  const exit = await run(argv, {
    env: { FACTORY_API_SOCKET: at, TMPDIR: tmp },
    out: (text) => (out += text),
    err: (text) => (err += text),
    stdin: async () => stdin,
    readFile: async () => '',
    cwd: () => clone,
  })
  return { exit, out, err }
}

describe('factory relay', () => {
  test('a prepared job is unpacked here and names no path of the mini', async () => {
    const argv = ['relay', 'agw', '--', 'review', 'prepare', '--scope', 'main..HEAD', '--commit']
    // twice: a job handed back again keeps its tree
    for (let round = 0; round < 2; round++) {
      const ran = await factory(argv)
      expect(ran.err).toBe('')
      expect(ran.exit).toBe(0)
      const dir = join(tmp, 'factory-jobs', 'rv_abc')
      const texts = [ran.out, ...['prompt.txt', 'job.json'].map((name) => readFileSync(join(dir, name), 'utf8'))]
      for (const text of texts) {
        expect(text).not.toContain(jobRoot)
        expect(text).not.toContain(repo)
      }
      expect(texts[1]).toBe(`job=${dir} worktree=${dir}/tree twin=${clone}/AGENTS.md repo=${clone}/node_modules`)
      expect(readdirSync(join(dir, 'tree'))).toEqual(['.git'])
    }
  })

  test('a picture the answer carries is written here, and its path printed', async () => {
    const at = join(base, 'shot.sock')
    const shot: RelayAnswer = {
      exit: 0,
      stdout: 'words\n',
      stderr: '',
      files: [{ name: 'limits.png', base64: 'cG5n' }],
    }
    const pictures = Bun.serve({ unix: at, fetch: () => Response.json(shot) })
    const ran = await factory(['relay', 'console-shot', '--', '/limits'], '', at)
    await pictures.stop(true)
    const path = join(tmp, 'factory-shots', 'limits.png')
    expect(ran).toEqual({ exit: 0, out: `picture: ${path}\nwords\n`, err: '' })
    expect(readFileSync(path, 'utf8')).toBe('png')
  })

  test('submit sends the reply it reads on stdin', async () => {
    asked.length = 0
    await factory(['relay', 'agw', '--', 'review', 'submit', 'rv_abc', '--commit'], 'the reply')
    expect(asked).toEqual([{ program: 'agw', argv: ['review', 'submit', 'rv_abc', '--commit'], stdin: 'the reply' }])
  })

  test('a call made while the server restarts is answered, not refused', async () => {
    const plain: RelayAnswer = { exit: 0, stdout: 'reviewed\n', stderr: '' }
    // gh is read as a stream; a refusal of one is a plain answer, which is what this server gives both
    for (const program of ['agw', 'gh']) {
      // what a closed forward leaves on a lead host: the socket file, with nothing behind it
      const at = join(base, `restart-${program}.sock`)
      const serve = `Bun.serve({ unix: ${JSON.stringify(at)}, fetch: () => new Response() }); process.kill(process.pid, 9)`
      Bun.spawnSync([process.execPath, '-e', serve])
      expect(existsSync(at)).toBe(true)
      let posts = 0
      let back: ReturnType<typeof Bun.serve> | undefined
      const restarted = setTimeout(() => {
        rmSync(at)
        back = Bun.serve({
          unix: at,
          fetch: () => {
            posts++
            return Response.json(plain)
          },
        })
      }, 700)
      try {
        const ran = await factory(['relay', program, '--', 'run', 'list'], '', at)
        expect(ran).toEqual({ exit: 0, out: 'reviewed\n', err: 'server restarting (deploy), waiting\n' })
        expect(posts).toBe(1)
      } finally {
        clearTimeout(restarted)
        await back?.stop(true)
      }
    }
  })

  test('the agw shim pushes before a review, and only then', async () => {
    const bin = join(base, 'bin')
    const log = join(base, 'shim.log')
    mkdirSync(bin)
    for (const name of ['git', 'factory']) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n`)
      chmodSync(join(bin, name), 0o755)
    }
    const shim = join(import.meta.dir, '..', '..', '..', 'deploy', 'leads', 'shims', 'agw')
    for (const args of [
      ['review', 'covered'],
      ['web', 'search', 'x'],
    ]) {
      Bun.spawnSync([shim, ...args], { env: { PATH: `${bin}:/usr/bin:/bin` } })
    }
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      'git push --quiet origin',
      'factory relay agw -- review covered',
      'factory relay agw -- web search x',
    ])
  })
})
