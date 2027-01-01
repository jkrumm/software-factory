import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { GreenStepBody, type StepCost, StepCost as Cost } from '@software-factory/contract'

/**
 * `factory slot run` against a server that answers `/slots/green` as the real one does: the newest recorded run of the
 * name and directory answers when it was green on the same command and tree.
 */
const CLI = resolve(import.meta.dir, '../bin/factory.ts')

let dir: string
let repo: string
let costs: StepCost[]
let slotsAsked: number
let answered: number[]
let namesRed: boolean
let server: ReturnType<typeof Bun.serve>

const GIT_ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
}

const git = (...args: string[]) => {
  const result = Bun.spawnSync(['git', '-C', repo, ...args], { env: { ...process.env, ...GIT_ENV } })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'slot-green-')))
  repo = join(dir, 'repo')
  Bun.spawnSync(['mkdir', repo])
  git('init', '-q')
  writeFileSync(join(repo, 'step.sh'), `echo ran >> ../runs; exit \${STEP_EXIT:-0}\n`)
  git('add', '-A')
  git('commit', '-qm', 'base')
  costs = []
  answered = []
  namesRed = false
  slotsAsked = 0
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (request.method === 'DELETE') return Response.json({ released: true })
      if (path === '/slots/green') {
        const body = GreenStepBody.parse(await request.json())
        const at = costs.findLastIndex((c) => c.name === body.name && c.cwd === body.cwd)
        const last = costs[at]
        const green =
          last?.exitCode === 0 && last.tree === body.tree && last.commandKey === body.commandKey
            ? { run: at + 1, at: '2026-12-23T09:00:00.000Z', host: null, returns: [] }
            : null
        const red =
          namesRed && last && last.exitCode !== 0 && last.tree === body.tree && last.commandKey === body.commandKey
            ? {
                run: at + 1,
                at: '2026-12-23T09:00:00.000Z',
                host: null,
                exitCode: last.exitCode,
                failures: 2,
                failed: [{ suite: 'a', name: 'adds', file: 'a.test.ts' }],
              }
            : null
        return Response.json({ green, red })
      }
      if (path === '/slots/answered') {
        answered.push(((await request.json()) as { run: number }).run)
        return Response.json({ released: true })
      }
      if (new URL(request.url).pathname.endsWith('/start')) return Response.json({ released: true })
      if (request.method === 'POST') {
        costs.push(Cost.parse(await request.json()))
        return Response.json({ released: true })
      }
      slotsAsked++
      return Response.json({
        id: 'c',
        name: 'n',
        granted: true,
        slot: 1,
        leaseMs: 30_000,
        ahead: 0,
        runMs: 60_000,
        why: null,
        host: 'mini',
        remote: null,
      })
    },
  })
})

afterEach(async () => {
  await server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

async function slotRun(command = ['sh', 'step.sh'], flags: string[] = [], env: Record<string, string> = {}) {
  const proc = Bun.spawn(['bun', CLI, 'slot', 'run', ...flags, '--name', 'unit', '--', ...command], {
    cwd: repo,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      FACTORY_URL: `http://127.0.0.1:${server.port}`,
      FACTORY_TOKEN: 'test',
      ...GIT_ENV,
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  return { stderr, exitCode }
}

const runs = () => readFileSync(join(dir, 'runs'), 'utf8').trim().split('\n').length

describe('factory slot run on a tree already green', () => {
  test('the same command on the same tree is answered with no slot asked', async () => {
    await slotRun()
    const again = await slotRun()
    expect(again.exitCode).toBe(0)
    expect(again.stderr).toMatch(/already ran green on this tree \(run 1, \w{3} 23 Dec(?: 2026)?, \d\d:00,/)
    expect(runs()).toBe(1)
    expect(slotsAsked).toBe(1)
    expect(answered).toEqual([1])
  })

  test('an ignored file the run built and this worktree no longer has makes it run', async () => {
    writeFileSync(join(repo, '.gitignore'), 'dist/\n*.log\n')
    writeFileSync(join(repo, 'step.sh'), 'echo ran >> ../runs; mkdir -p dist; echo x > dist/page; echo x > step.log\n')
    await slotRun()
    rmSync(join(repo, 'step.log'))
    await slotRun()
    expect(runs()).toBe(1)
    rmSync(join(repo, 'dist'), { recursive: true })
    await slotRun()
    expect(runs()).toBe(2)
    expect(readFileSync(join(repo, 'dist/page'), 'utf8')).toBe('x\n')
  })

  test('a green with no record in this worktree runs', async () => {
    await slotRun()
    rmSync(join(repo, '.git/factory-outputs'), { recursive: true })
    await slotRun()
    expect(runs()).toBe(2)
    expect(answered).toEqual([])
  })

  test('--again runs it', async () => {
    await slotRun()
    await slotRun(undefined, ['--again'])
    expect(runs()).toBe(2)
  })

  test('an answered red names the failed tests, exits with its code, and --again or the variable runs it', async () => {
    namesRed = true
    await slotRun(undefined, [], { STEP_EXIT: '3' })
    const again = await slotRun(undefined, [], { STEP_EXIT: '3' })
    expect(again.exitCode).toBe(3)
    expect(again.stderr).toContain('already ran red on this tree (run 1')
    expect(again.stderr).toContain('a.test.ts: adds')
    expect(again.stderr).toContain('and 1 more')
    expect(runs()).toBe(1)
    expect(answered).toEqual([1])
    await slotRun(undefined, ['--again'], { STEP_EXIT: '3' })
    await slotRun(undefined, [], { STEP_EXIT: '3', FACTORY_SLOT_AGAIN: '1' })
    expect(runs()).toBe(3)
  })

  test('a red with nothing to name runs again', async () => {
    expect((await slotRun(undefined, [], { STEP_EXIT: '1' })).exitCode).toBe(1)
    expect((await slotRun(undefined, [], { STEP_EXIT: '1' })).exitCode).toBe(1)
    expect(runs()).toBe(2)
  })

  test('another command, another variable, a changed or an untracked file runs', async () => {
    await slotRun()
    await slotRun(['sh', 'step.sh', 'x'])
    await slotRun(undefined, [], { ONLY: 'work' })
    writeFileSync(join(repo, 'step.sh'), 'echo ran >> ../runs\n')
    await slotRun()
    writeFileSync(join(repo, 'new.txt'), 'new')
    await slotRun()
    expect(runs()).toBe(5)
    expect(answered).toEqual([])
  })

  test('a run that changed the tree, red or green, answers nobody', async () => {
    writeFileSync(join(repo, 'step.sh'), 'echo ran >> ../runs; date +%s%N >> out.txt\n')
    await slotRun()
    expect(costs[0]?.commandKey).toBeUndefined()
    rmSync(join(repo, 'out.txt'))
    await slotRun()
    expect(runs()).toBe(2)
  })
})

describe('the same command from another login shell or account', () => {
  beforeEach(() => {
    for (const version of ['node-v20', 'node-v22']) mkdirSync(join(dir, 'fnm', version, 'bin'), { recursive: true })
    mkdirSync(join(dir, 'fnm_multishells'))
    for (const [name, version] of [
      ['1', 'node-v20'],
      ['2', 'node-v20'],
      ['3', 'node-v22'],
    ] as const) {
      symlinkSync(join(dir, 'fnm', version), join(dir, 'fnm_multishells', name))
    }
    for (const account of ['.claude-one', '.claude-two']) {
      mkdirSync(join(dir, account, 'rm-guard', 'bin'), { recursive: true })
    }
    mkdirSync(join(dir, 'other', 'bin'), { recursive: true })
  })

  /** PATH as a login shell builds it: the given entries, then the ones this test run has */
  const pathWith = (...entries: string[]) => [...entries, process.env.PATH].join(':')
  const shell = (name: string) => join(dir, 'fnm_multishells', name, 'bin')
  const guard = (account: string) => join(dir, account, 'rm-guard', 'bin')

  test('another fnm shell, prompt session and account on the same Node version is answered by the earlier green', async () => {
    await slotRun(undefined, [], {
      PATH: pathWith(shell('1'), guard('.claude-one')),
      FNM_MULTISHELL_PATH: join(dir, 'fnm_multishells', '1'),
      STARSHIP_SESSION_KEY: 'session-1',
      OSC7577_TOKEN: 'token-1',
    })
    const again = await slotRun(undefined, [], {
      PATH: pathWith(shell('2'), guard('.claude-two')),
      FNM_MULTISHELL_PATH: join(dir, 'fnm_multishells', '2'),
      STARSHIP_SESSION_KEY: 'session-2',
      OSC7577_TOKEN: 'token-2',
    })
    expect(again.stderr).toMatch(/already ran green on this tree \(run 1, \w{3} 23 Dec(?: 2026)?, \d\d:00,/)
    expect(runs()).toBe(1)
    expect(answered).toEqual([1])
  })

  test('an fnm shell linked to another Node version runs', async () => {
    await slotRun(undefined, [], { PATH: pathWith(shell('1'), guard('.claude-one')) })
    await slotRun(undefined, [], { PATH: pathWith(shell('3'), guard('.claude-one')) })
    expect(runs()).toBe(2)
    expect(answered).toEqual([])
  })

  test('another real PATH entry runs', async () => {
    await slotRun(undefined, [], { PATH: pathWith(shell('1'), guard('.claude-one')) })
    await slotRun(undefined, [], { PATH: pathWith(shell('2'), guard('.claude-one'), join(dir, 'other', 'bin')) })
    expect(runs()).toBe(2)
    expect(answered).toEqual([])
  })
})
