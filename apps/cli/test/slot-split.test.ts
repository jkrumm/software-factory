import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type RemoteGrant, SlotBody, StepCost } from '@software-factory/contract'

/**
 * `factory slot run` of a step with `split: 3`: the fake server has `places` places and says the step's split with each
 * grant. With `away`, a grant is a step host's, which is this machine: `ssh` runs the line in a directory of its own.
 */
const CLI = resolve(import.meta.dir, '../bin/factory.ts')

let dir: string
let repo: string
let places: number
let away: boolean
let held: Set<string>
let asked: { id: string; notOn: readonly string[] }[]
let costs: StepCost[]
let server: ReturnType<typeof Bun.serve>

const executable = (path: string, script: string) => {
  writeFileSync(path, `#!/bin/sh\n${script}\n`)
  chmodSync(path, 0o755)
}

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
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'slot-split-')))
  repo = join(dir, 'repo')
  for (const sub of ['repo', 'host', 'bin']) mkdirSync(join(dir, sub))
  executable(
    join(dir, 'bin/ssh'),
    `while [ $# -gt 0 ]; do case "$1" in -o) shift 2 ;; -n) shift ;; *) break ;; esac; done
TARGET="$1"; export TARGET; shift
HOME="${join(dir, 'host')}"; export HOME; cd "$HOME" || exit
# one session at a time: the parts set up one repository at once, and a part that lost that race left its host before its
# step ran, a second loss no test here arranges
until mkdir "${join(dir, 'ssh.lock')}" 2>/dev/null; do sleep 0.05; done
trap 'rmdir "${join(dir, 'ssh.lock')}"' EXIT
sh -c "$*"`,
  )
  // the first host fails the step of part 2: it is a host failure, not a red
  executable(
    join(dir, 'bin/docker'),
    `[ "$1" = run ] || exit 0
case "$*" in *-install*|*"--entrypoint cat"*) exit 0 ;; esac
echo factory:step-started >&2
shard=$(printf '%s' "$*" | sed -n 's/.*FACTORY_STEP_SHARD=\\([0-9]*\\/[0-9]*\\).*/\\1/p')
echo "$TARGET $shard" >> "${join(dir, 'runs')}"
[ "$TARGET $shard" = "alpha-host 2/3" ] && exit 125
exit 0`,
  )
  git('init', '-q')
  writeFileSync(join(repo, 'package.json'), '{"packageManager":"bun@1.4.3"}')
  writeFileSync(join(repo, 'step.sh'), 'exit 0\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  places = 3
  away = false
  held = new Set()
  asked = []
  costs = []
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      const id = pathname.split('/')[2] ?? ''
      if (request.method === 'DELETE') {
        held.delete(id)
        return Response.json({ released: true })
      }
      if (pathname === '/slots/green') return Response.json({ green: null })
      if (pathname.endsWith('/start')) return Response.json({ released: true })
      if (request.method === 'POST') {
        costs.push(StepCost.parse(await request.json()))
        return Response.json({ released: true })
      }
      const body = SlotBody.parse(await request.json())
      asked.push({ id, notOn: body.notOn ?? [] })
      const granted = held.has(id) || held.size < places
      if (granted) held.add(id)
      const host =
        away && granted && body.remote === true ? ['alpha', 'beta'].find((h) => !body.notOn?.includes(h)) : undefined
      const grant: RemoteGrant | null =
        host === undefined
          ? null
          : {
              target: `${host}-host`,
              repo: 'factory-steps/p.git',
              dir: `factory-steps/p/${[...held].indexOf(id) + 1}`,
              bun: '1.4.3',
              dockerfile: null,
              carry: [],
              network: false,
              memoryMib: 1024,
              cores: 1,
            }
      return Response.json({
        id,
        name: body.name,
        granted,
        slot: granted ? 1 : null,
        leaseMs: 30_000,
        ahead: 0,
        runMs: 60_000,
        why: granted ? null : 'all busy',
        host: host ?? 'mini',
        remote: grant,
        ...(granted ? { split: 3 } : {}),
      })
    },
  })
})

afterEach(async () => {
  await server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

async function slotRun(command: string[]): Promise<{ code: number; out: string; err: string }> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...GIT_ENV,
    PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
    FACTORY_URL: `http://127.0.0.1:${server.port}`,
    FACTORY_TOKEN: 't',
    FACTORY_SLOT_POLL_MS: '100',
    FACTORY_SLOT_KILL_GRACE_MS: '200',
  }
  delete env.FACTORY_SLOT_ACTIVE
  delete env.FACTORY_STEP_SHARD
  delete env.FACTORY_SESSION
  delete env.FACTORY_SLOT_HOST
  delete env.FACTORY_SLOT_REMOTE
  delete env.MAKELEVEL
  const proc = Bun.spawn([process.execPath, CLI, 'slot', 'run', '--name', 'p unit', '--', ...command], {
    cwd: repo,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out, err }
}

describe('a step run in parts', () => {
  test('three places run three parts, printed one after the other under their headings', async () => {
    const run = await slotRun(['sh', '-c', 'echo "a $FACTORY_STEP_SHARD"; echo "b $FACTORY_STEP_SHARD"'])
    expect(run.code).toBe(0)
    for (const shard of ['1/3', '2/3', '3/3']) {
      expect(run.out).toContain(`a ${shard}\nb ${shard}\n`)
      expect(run.err).toContain(`part ${shard} of "p unit" (exit 0)`)
    }
    expect(costs).toHaveLength(3)
    expect(new Set(costs.map((cost) => cost.call)).size).toBe(1)
    expect(costs[0]?.call).toBeDefined()
    expect(costs.every((cost) => cost.commandKey === undefined)).toBe(true)
    expect(held.size).toBe(0)
  })

  test('one place runs the whole step, without waiting for more', async () => {
    places = 1
    const run = await slotRun(['sh', '-c', 'echo "shard=$FACTORY_STEP_SHARD."'])
    expect(run.code).toBe(0)
    expect(run.out).toBe('shard=.\n')
    expect(run.err).not.toContain('parts')
    expect(costs).toHaveLength(1)
    expect(costs[0]?.call).toBeUndefined()
    expect(held.size).toBe(0)
  })

  test('a red part ends its siblings, and the exit code is its own', async () => {
    const started = Date.now()
    const run = await slotRun(['sh', '-c', 'case $FACTORY_STEP_SHARD in 2/3) sleep 1; exit 7 ;; *) sleep 40 ;; esac'])
    expect(run.code).toBe(7)
    expect(Date.now() - started).toBeLessThan(30_000)
    expect(run.err).toContain('part 1/3 of "p unit" (ended: another part was red)')
    expect(run.err).toContain('part 2/3 of "p unit" (exit 7)')
    // the ended siblings are rows with no exit code: one failed run, not three
    expect(costs.map((cost) => cost.exitCode).filter((code) => code !== null)).toEqual([7])
    expect(held.size).toBe(0)
  }, 45_000)

  test('a part its host lost runs again alone, on another', async () => {
    away = true
    const run = await slotRun(['sh', 'step.sh'])
    expect(run.code).toBe(0)
    const runs = readFileSync(join(dir, 'runs'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' '))
    // which host takes which part depends on the order the parallel asks arrive in, so only the shape is fixed:
    // every part ran, and the one part that ran twice ran on two hosts
    const hostsOf = (shard: string) => runs.filter(([, ran]) => ran === shard).map(([host]) => host)
    for (const shard of ['1/3', '2/3', '3/3']) expect(hostsOf(shard).length, run.err).toBeGreaterThan(0)
    const ranAgain = ['1/3', '2/3', '3/3'].filter((shard) => hostsOf(shard).length > 1)
    expect(ranAgain, run.err).toHaveLength(1)
    expect(new Set(hostsOf(ranAgain[0] ?? '')).size).toBe(2)
    // the run's stderr names what a host failed at: a second lost part is otherwise only a count (issue 11848)
    expect(
      asked.filter((ask) => ask.notOn.length > 0).map((ask) => ask.id),
      run.err,
    ).toHaveLength(1)
    expect(asked.find((ask) => ask.notOn.length > 0)?.notOn).toEqual(['alpha'])
  }, 45_000)
})
