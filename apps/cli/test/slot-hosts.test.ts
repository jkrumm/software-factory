import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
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
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type RemoteGrant, SlotBody, StepCost, StepStart } from '@software-factory/contract'

/**
 * `factory slot run` with two step hosts: the server grants the first one the caller has not named as failed, else the
 * mini. Both are this machine: `ssh` runs the line in a directory of its own and tells `docker` which target it is.
 */
const CLI = resolve(import.meta.dir, '../bin/factory.ts')
const HOSTS = ['alpha', 'beta']
// the hosts the fake server has, and how many confirm asks it answers with "wait" first
let hosts: string[]
let busy: number
/** the server keeps the mini's places while the other host is full: its waiting answer says `host` */
let holdsForHost = false
let learned: boolean

let dir: string
let repo: string
let asked: ReturnType<typeof SlotBody.parse>[]
let costs: StepCost[]
let starts: StepStart[]
let server: ReturnType<typeof Bun.serve>
// the slot asks the fake answers: `away` of them with a 503 (a restart), `refusing` with a 403, and `attempts` counts them all
let away: number
let refusing: boolean
let attempts: number
// the ids that hold a place, as the server would keep them, and how long it takes over a renewal
let held: Set<string>
let renewalMs: number
let renewals: number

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
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'slot-hosts-')))
  repo = join(dir, 'repo')
  for (const sub of ['repo', 'host', 'bin']) mkdirSync(join(dir, sub))
  executable(
    join(dir, 'bin/ssh'),
    `while [ $# -gt 0 ]; do case "$1" in -o) shift 2 ;; -n) shift ;; *) break ;; esac; done
TARGET="$1"; export TARGET; shift
HOME="${join(dir, 'host')}"; export HOME; cd "$HOME" && exec sh -c "$*"`,
  )
  // a step container answers with the exit code its target is given, and each run names its target and platform
  executable(
    join(dir, 'bin/docker'),
    `[ "$1" = run ] || exit 0
case "$*" in *-install*) if [ -n "$BROKEN_INSTALL" ] && [ "$TARGET" = alpha-host ]; then echo "error: failed to download x@1.0.0: DNSResolveFailed" >&2; exit 125; fi; exit 0 ;; *"--entrypoint cat"*) exit 0 ;; esac
echo factory:step-started >&2
{ printf '%s' "$TARGET \${DOCKER_HOST:-default} $*" | tr '\\n' ' '; echo; } >> "${join(dir, 'runs')}"
# a step whose child the memory ceiling killed: the cgroup's count lands in the run directory beside its exit code
if [ -n "$OOM" ]; then for word in "$@"; do case "$word" in *:/factory) echo 1 > "\${word%:/factory}/oom" ;; esac; done; fi
if [ -n "$NAP" ]; then sleep "$NAP"; fi
if [ -n "$SAY" ]; then echo "$SAY"; fi
if [ -n "$WRITES" ]; then for word in "$@"; do case "$word" in *:/factory) echo ./out.txt > "\${word%:/factory}/wrote" ;; esac; done; fi
case "$TARGET" in alpha-host) exit "$ALPHA_EXIT" ;; *) exit "$BETA_EXIT" ;; esac`,
  )
  git('init', '-q')
  writeFileSync(join(repo, 'package.json'), '{"packageManager":"bun@1.4.3"}')
  writeFileSync(join(repo, 'step.sh'), 'exit 0\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  asked = []
  costs = []
  starts = []
  away = 0
  refusing = false
  attempts = 0
  held = new Set()
  renewalMs = 0
  renewals = 0
  hosts = HOSTS
  busy = 0
  holdsForHost = false
  learned = false
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const place = new URL(request.url).pathname
      if (request.method === 'DELETE') return Response.json({ released: held.delete(place) })
      if (new URL(request.url).pathname === '/slots/green') return Response.json({ green: null })
      if (new URL(request.url).pathname.endsWith('/start')) {
        starts.push(StepStart.parse(await request.json()))
        return Response.json({ released: true })
      }
      if (request.method === 'POST') {
        costs.push(StepCost.parse(await request.json()))
        return Response.json({ released: true })
      }
      attempts++
      if (refusing) return new Response('forbidden', { status: 403 })
      if (away > 0) {
        away--
        return new Response('restarting', { status: 503 })
      }
      const body = SlotBody.parse(await request.json())
      asked.push(body)
      if (body.holding === true) {
        renewals++
        await Bun.sleep(renewalMs)
      }
      if (body.confirms === true && busy > 0) {
        busy--
        return Response.json({
          id: 'c',
          name: body.name,
          granted: false,
          slot: null,
          leaseMs: 30_000,
          ahead: 1,
          runMs: 60_000,
          why: 'waiting',
          ...(holdsForHost ? { kind: 'host; not on beta: beta has no idle cores for it' } : {}),
          host: 'mini',
          remote: null,
        })
      }
      held.add(place)
      const host = body.remote === true ? hosts.find((name) => !body.notOn?.includes(name)) : undefined
      const grant: RemoteGrant | null =
        host === undefined
          ? null
          : {
              target: `${host}-host`,
              repo: 'factory-steps/p.git',
              dir: 'factory-steps/p/1',
              bun: '1.4.3',
              dockerfile: null,
              carry: [],
              network: false,
              ...(learned ? { learned } : {}),
              memoryMib: 1024,
              cores: 2,
              ...(host === 'beta' ? { platform: 'linux/amd64' as const, docker: 'unix:///run/beta.sock' } : {}),
            }
      return Response.json({
        id: 'c',
        name: body.name,
        granted: true,
        slot: 1,
        leaseMs: 30_000,
        ahead: 0,
        runMs: 60_000,
        why: null,
        host: host ?? 'mini',
        remote: grant,
      })
    },
  })
})

afterEach(async () => {
  await server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

async function slotRun(
  exits: { alpha: number; beta: number },
  flags: string[] = [],
  oom = '',
  broken = '',
  extra: Record<string, string> = {},
) {
  const proc = Bun.spawn(['bun', CLI, 'slot', 'run', ...flags, '--name', 'layout-fast', '--', 'sh', 'step.sh'], {
    cwd: repo,
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      FACTORY_URL: `http://127.0.0.1:${server.port}`,
      FACTORY_TOKEN: 'test',
      ALPHA_EXIT: String(exits.alpha),
      BETA_EXIT: String(exits.beta),
      OOM: oom,
      BROKEN_INSTALL: broken,
      ...extra,
      ...GIT_ENV,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  return { stderr, exitCode }
}

const runs = () => readFileSync(join(dir, 'runs'), 'utf8').trim().split('\n')
// the waits of these tests are a tenth of a second, not a second
const FAST = { FACTORY_SLOT_POLL_MS: '100' }

describe('factory slot run with two step hosts', () => {
  test("a run the caller's signal ends is stopped, not failed; a red one stays failed", async () => {
    hosts = []
    const started = join(dir, 'started')
    writeFileSync(join(repo, 'step.sh'), `touch ${started}; sleep 30\n`)
    const proc = Bun.spawn(['bun', CLI, 'slot', 'run', '--name', 'layout-fast', '--', 'sh', 'step.sh'], {
      cwd: repo,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        FACTORY_URL: `http://127.0.0.1:${server.port}`,
        FACTORY_TOKEN: 'test',
        ...GIT_ENV,
      },
      stdout: 'ignore',
      stderr: 'ignore',
    })
    while (!existsSync(started)) await Bun.sleep(20)
    proc.kill('SIGTERM')
    await proc.exited
    expect(costs).toMatchObject([{ exitCode: null, stopped: true }])

    writeFileSync(join(repo, 'step.sh'), 'exit 2\n')
    await slotRun({ alpha: 0, beta: 0 })
    expect(costs[1]).toMatchObject({ exitCode: 2 })
    expect(costs[1]?.stopped).toBeUndefined()
  })

  test('an install that fails is reported as no start, with its last error, and a step that ran as a start', async () => {
    const run = await slotRun({ alpha: 0, beta: 0 }, [], '', '1')
    expect(run.exitCode).toBe(0)
    expect(starts).toMatchObject([
      { host: 'alpha', started: false, error: 'error: failed to download x@1.0.0: DNSResolveFailed' },
      { host: 'beta', started: true },
    ])
  })

  test.each([255, 125])(
    'a host lost mid-step (exit %i) is named as failed and the other takes the step',
    async (exit) => {
      const run = await slotRun({ alpha: exit, beta: 0 })
      expect(run.exitCode).toBe(0)
      expect(run.stderr).toContain('alpha failed the step')
      expect(run.stderr).toContain('left alpha; back in the line')
      expect(run.stderr).toContain('running "layout-fast" on beta')
      expect(run.stderr).toContain('ended on beta (exit 0)')
      expect(asked.at(-1)).toMatchObject({ remote: true, notOn: ['alpha'] })
      // no red is recorded: the one cost is the green run on the other host
      expect(costs).toMatchObject([{ host: 'beta', exitCode: 0 }])
      expect(costs[0]?.disagreed).toBeUndefined()
      // the host's platform and docker endpoint reach its docker calls
      expect(runs().at(-1)).toStartWith('beta-host unix:///run/beta.sock run --name')
      expect(runs().at(-1)).toContain('--platform linux/amd64')
    },
  )

  test('both hosts lost: the mini runs it, and no red is recorded', async () => {
    const run = await slotRun({ alpha: 255, beta: 125 })
    expect(run.exitCode).toBe(0)
    expect(asked.at(-1)?.notOn).toEqual(['alpha', 'beta'])
    expect(run.stderr).toContain('factory: "layout-fast" runs on mini')
    expect(run.stderr).toContain('ended on mini (exit 0)')
    expect(costs).toMatchObject([{ exitCode: 0 }])
    expect(costs[0]?.host).toBeUndefined()
    expect(costs[0]?.disagreed).toBeUndefined()
  })

  test('red on one host and red on the other is the answer: the mini runs nothing', async () => {
    const run = await slotRun({ alpha: 1, beta: 1 })
    expect(run.exitCode).toBe(1)
    expect(asked.at(-1)).toMatchObject({ remote: true, confirms: true, notOn: ['alpha'] })
    expect(runs()).toHaveLength(2)
    expect(run.stderr).toContain('the red of alpha is confirmed')
    expect(run.stderr).not.toContain('runs on mini')
    expect(costs).toMatchObject([
      { host: 'alpha', exitCode: 1 },
      { host: 'beta', exitCode: 1, disagreed: false, disagreedWith: 'alpha' },
    ])
    expect(costs[0]?.disagreed).toBeUndefined()
  })

  test('red on one host and green on the other runs once on the mini, and that result counts', async () => {
    const run = await slotRun({ alpha: 1, beta: 0 })
    expect(run.exitCode).toBe(0)
    expect(runs()).toHaveLength(2)
    expect(run.stderr.split('factory: "layout-fast" runs on mini')).toHaveLength(2)
    // said last, after the red run's own output: the exit 0 is not a red that got lost
    expect(run.stderr.trimEnd().split('\n').at(-1)).toMatch(/was red on alpha.* and green on mini: .*\(exit 0\)/)
    expect(asked.at(-1)?.remote).toBeUndefined()
    // the second host's green proves nothing until the mini has judged: it answers no later call
    expect(costs[1]).toMatchObject({ host: 'beta', exitCode: 0 })
    expect(costs[1]?.commandKey).toBeUndefined()
    expect(costs[1]?.disagreed).toBeUndefined()
    expect(costs.at(-1)).toMatchObject({ exitCode: 0, disagreed: true, disagreedWith: 'alpha' })
  })

  test('the switch of slot home: a red stands, no run on the mini and no second host', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString()
    const locks = join(dir, 'locks')
    mkdirSync(locks)
    writeFileSync(join(locks, 'slot-home.off'), `off until ${until}\n`)
    const run = await slotRun({ alpha: 1, beta: 0 }, [], '', '', { FACTORY_DEPLOY_LOCK_DIR: locks })
    expect(run.exitCode).toBe(1)
    expect(runs()).toHaveLength(1)
    expect(run.stderr).toContain('this red is the answer')
  })

  test('the switch of slot home: a memory kill is no verdict, the step is confirmed as ever', async () => {
    const locks = join(dir, 'locks')
    mkdirSync(locks)
    writeFileSync(join(locks, 'slot-home.off'), `off until ${new Date(Date.now() + 3_600_000).toISOString()}\n`)
    const run = await slotRun({ alpha: 137, beta: 0 }, [], '', '', { FACTORY_DEPLOY_LOCK_DIR: locks })
    expect(run.stderr).not.toContain('this red is the answer')
    expect(runs()).toHaveLength(2)
  })

  test("the switch of slot home: a red of a learned step that wrote files is still the mini's to judge", async () => {
    learned = true
    const locks = join(dir, 'locks')
    mkdirSync(locks)
    writeFileSync(join(locks, 'slot-home.off'), `off until ${new Date(Date.now() + 3_600_000).toISOString()}\n`)
    const run = await slotRun({ alpha: 1, beta: 0 }, [], '', '', { FACTORY_DEPLOY_LOCK_DIR: locks, WRITES: '1' })
    expect(run.stderr).not.toContain('this red is the answer')
    expect(run.stderr).toContain('runs on mini')
  })

  test('the switch of slot home: --quick queues for a host like any step, and not after its end', async () => {
    const locks = join(dir, 'locks')
    mkdirSync(locks)
    writeFileSync(join(locks, 'slot-home.off'), `off until ${new Date(Date.now() + 3_600_000).toISOString()}\n`)
    const run = await slotRun({ alpha: 0, beta: 0 }, ['--quick'], '', '', { FACTORY_DEPLOY_LOCK_DIR: locks })
    expect(run.stderr).toContain('--quick queues like any step')
    expect(run.stderr).toContain('running "layout-fast" on alpha')
    expect(costs.at(-1)?.name).toBe('layout-fast quick')
    writeFileSync(join(locks, 'slot-home.off'), `off until ${new Date(Date.now() - 1000).toISOString()}\n`)
    asked = []
    await slotRun({ alpha: 0, beta: 0 }, ['--quick', '--again'], '', '', { FACTORY_DEPLOY_LOCK_DIR: locks })
    expect(asked).toHaveLength(0)
  })

  test('no other host: the mini confirms at once', async () => {
    hosts = ['alpha']
    const run = await slotRun({ alpha: 1, beta: 0 })
    expect(run.exitCode).toBe(0)
    expect(runs()).toHaveLength(1)
    expect(asked).toHaveLength(2)
    expect(asked[1]).toMatchObject({ confirms: true, stays: 'back on the mini after a red on alpha' })
    expect(costs.at(-1)).toMatchObject({ exitCode: 0, disagreed: true, disagreedWith: 'alpha' })
  })

  test('the other host takes no step now: the caller waits for the mini, not for that host', async () => {
    busy = 1
    const run = await slotRun({ alpha: 1, beta: 1 }, [], '', '', FAST)
    expect(run.exitCode).toBe(0)
    expect(runs()).toHaveLength(1)
    expect(asked.at(-1)?.confirms).toBeUndefined()
    expect(asked.at(-1)?.remote).toBeUndefined()
  })

  test('the server waits for a host: the confirm keeps asking for that host', async () => {
    busy = 2
    holdsForHost = true
    const run = await slotRun({ alpha: 1, beta: 1 }, [], '', '', FAST)
    expect(run.exitCode).toBe(1)
    expect(asked.at(-1)).toMatchObject({ remote: true, confirms: true, notOn: ['alpha'] })
    expect(run.stderr).toContain('the red of alpha is confirmed')
  })

  test.each([
    ['wanted the network', { SAY: 'error: getaddrinfo EAI_AGAIN example.com' }, false],
    ['wrote files a host does not return', { WRITES: '1' }, true],
    ['could not download a dependency', { SAY: 'error: DNSResolveFailed downloading tarball ms@2.1.3' }, false],
  ])('a red that %s is for the mini, not for another host', async (_, env, isLearned) => {
    learned = isLearned
    const run = await slotRun({ alpha: 1, beta: 1 }, [], '', '', env)
    expect(run.exitCode).toBe(0)
    expect(runs()).toHaveLength(1)
    expect(asked.at(-1)?.confirms).toBeUndefined()
    expect(asked.at(-1)?.remote).toBeUndefined()
  })

  test('a red for a package that was not installed is not confirmed by another host: the mini judges', async () => {
    const run = await slotRun({ alpha: 1, beta: 1 }, [], '', '', {
      SAY: "error: Cannot find package 'pele' from '/repo/server/src/adapters/diagram.ts'",
    })
    expect(run.exitCode).toBe(0)
    expect(run.stderr).not.toContain('is confirmed')
    expect(run.stderr).toContain('ended on mini (exit 0)')
  })

  test("a renewal answered after the run's end leaves no holder", async () => {
    renewalMs = 1_500
    const run = await slotRun({ alpha: 0, beta: 0 }, [], '', '', { NAP: '1.5', FACTORY_SLOT_RENEW_MS: '1000' })
    expect(run.exitCode).toBe(0)
    expect(renewals).toBeGreaterThan(0)
    await Bun.sleep(renewalMs)
    expect([...held]).toEqual([])
  })

  test('a red whose wait for the mini runs out is named in the last line, and the exit stays 75', async () => {
    busy = 1
    const run = await slotRun({ alpha: 1, beta: 1 }, [], '', '', {
      ...FAST,
      FACTORY_SLOT_WAIT_MS: '0',
      SAY: 'error: the layout moved',
    })
    expect(run.exitCode).toBe(75)
    expect(run.stderr).toContain('not running')
    const last = run.stderr.trim().split('\n').at(-1)
    expect(last).toContain('was red (error: the layout moved) on alpha')
    expect(last).toContain('exit 75')
  })

  test('--confirm asks for the mini, not for another host', async () => {
    const run = await slotRun({ alpha: 1, beta: 1 }, ['--confirm'])
    expect(run.exitCode).toBe(0)
    expect(runs()).toHaveLength(1)
    expect(asked.at(-1)?.remote).toBeUndefined()
  })
})

describe('factory slot run --off-mini --relayed', () => {
  const RELAYED = ['--off-mini', '--relayed']

  test('a red that the second host answers green is no answer: exit 75, and the mini runs nothing', async () => {
    const run = await slotRun({ alpha: 1, beta: 0 }, RELAYED)
    expect(run.exitCode).toBe(75)
    expect(runs()).toHaveLength(2)
    expect(run.stderr).toContain('neither is the answer')
    expect(run.stderr).toContain('no second step host confirmed it')
    expect(run.stderr).not.toContain('running it again on the mini')
  })

  test('a red on the second host too is the answer', async () => {
    const run = await slotRun({ alpha: 1, beta: 1 }, RELAYED)
    expect(run.exitCode).toBe(1)
    expect(runs()).toHaveLength(2)
    expect(run.stderr).toContain('is confirmed')
    expect(costs.at(-1)).toMatchObject({ host: 'beta', disagreed: false, disagreedWith: 'alpha' })
  })

  test('a red with no second host is no answer', async () => {
    hosts = ['alpha']
    const run = await slotRun({ alpha: 1, beta: 0 }, RELAYED)
    expect(run.exitCode).toBe(75)
    expect(runs()).toHaveLength(1)
    expect(run.stderr).toContain('no verdict: red on alpha')
  })

  test('a red while the second host is busy is no answer', async () => {
    busy = 1
    const run = await slotRun({ alpha: 1, beta: 1 }, RELAYED)
    expect(run.exitCode).toBe(75)
    expect(runs()).toHaveLength(1)
    expect(run.stderr).toContain('no second step host confirmed it')
  })

  test('a full disk judges nothing: exit 75, and the lead runs the step itself', async () => {
    const run = await slotRun({ alpha: 1, beta: 0 }, RELAYED, '', '', { SAY: 'ENOSPC: mkdtemp' })
    expect(run.exitCode).toBe(75)
    expect(run.stderr).toContain('had no disk left')
    expect(costs).toEqual([])
  })

  test('--relayed goes with --off-mini alone', async () => {
    const run = await slotRun({ alpha: 0, beta: 0 }, ['--relayed'])
    expect(run.exitCode).not.toBe(0)
    expect(run.stderr).toContain('--relayed goes with --off-mini')
  })
})

describe('factory slot run --off-mini', () => {
  test('a full disk is said to the server though no run follows that would carry its cost', async () => {
    const run = await slotRun({ alpha: 1, beta: 0 }, ['--off-mini'], '', '', { SAY: 'write: no space left on device' })
    expect(run.exitCode).toBe(75)
    expect(starts).toMatchObject([{ host: 'alpha', diskFull: true }])
    expect(costs).toEqual([])
  })

  test('a red on a host is the answer: the mini runs nothing', async () => {
    const run = await slotRun({ alpha: 1, beta: 0 }, ['--off-mini'])
    expect(run.exitCode).toBe(1)
    expect(asked.at(0)).toMatchObject({ offMini: true })
    expect(runs()).toHaveLength(1)
    expect(costs).toMatchObject([{ host: 'alpha', exitCode: 1 }])
    expect(run.stderr).not.toContain('runs on mini')
  })

  test('a red for a dependency a host did not get goes to the other host, and records no red', async () => {
    const run = await slotRun({ alpha: 1, beta: 1 }, ['--off-mini'], '', '', {
      SAY: 'error: DNSResolveFailed downloading tarball ms@2.1.3',
    })
    expect(run.exitCode).toBe(75)
    expect(runs()).toHaveLength(2)
    expect(run.stderr).toContain('alpha did not get a dependency of the step')
    expect(costs).toEqual([])
  })

  test('a child killed at the memory ceiling judges nothing, though make exits 2', async () => {
    const run = await slotRun({ alpha: 2, beta: 0 }, ['--off-mini'], '1')
    expect(run.exitCode).toBe(75)
    // the kill is recorded as the ceiling it reached, so the next grant is larger
    expect(costs).toMatchObject([{ host: 'alpha', peakRssMib: 1024 }])
    // the step's container writes that count: the fake only stands in for the kernel's number
    expect(runs().at(-1)).toContain('/sys/fs/cgroup/memory.events > /factory/oom')
  })

  test('a command that cannot start in the factory image is told the calls of the steps with their own image', async () => {
    writeFileSync(
      join(repo, 'project.yaml'),
      'steps:\n  ui-shots: { make: ui-shots-update, dockerfile: step.Dockerfile }\n  lab: { make: lab, remote: false }\n',
    )
    const run = await slotRun({ alpha: 127, beta: 0 }, ['--off-mini'])
    expect(run.exitCode).toBe(75)
    expect(run.stderr).toContain('factory slot run --off-mini -- <call>: make ui-shots-update\n')
    expect(run.stderr).not.toContain("back in the mini's line")
  })

  test('both hosts lost and a server that then grants the mini: exit 75, the command never runs here', async () => {
    const run = await slotRun({ alpha: 255, beta: 125 }, ['--off-mini'])
    expect(run.exitCode).toBe(75)
    expect(run.stderr).toContain('the server granted the mini')
    expect(run.stderr).not.toContain('runs on mini')
  })

  test('a server away for a restart is waited for, then a step host takes the step, never a host-local slot', async () => {
    away = 2
    const run = await slotRun({ alpha: 0, beta: 0 }, ['--off-mini'], '', '', FAST)
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('waiting for it to come back')
    expect(run.stderr).not.toContain('host-local')
    expect(attempts).toBeGreaterThanOrEqual(3)
    expect(runs()).toHaveLength(1)
    expect(runs()[0]).toStartWith('alpha-host')
  })

  test('a server away past restartWaitMs: exit 75 after the wait, the command never runs', async () => {
    away = 1000
    const run = await slotRun({ alpha: 0, beta: 0 }, ['--off-mini'], '', '', {
      ...FAST,
      FACTORY_RESTART_WAIT_MS: '400',
    })
    expect(run.exitCode).toBe(75)
    expect(run.stderr).toContain('waiting for it to come back')
    expect(attempts).toBeGreaterThan(1)
    expect(run.stderr).toContain('no step off the mini')
    expect(run.stderr).not.toContain('host-local')
    expect(starts).toEqual([])
    expect(existsSync(join(dir, 'runs'))).toBe(false)
  })

  test('a server that refuses the token: exit 75 at once, no wait, the command never runs', async () => {
    refusing = true
    const run = await slotRun({ alpha: 0, beta: 0 }, ['--off-mini'], '', '', FAST)
    expect(run.exitCode).toBe(75)
    expect(run.stderr).toContain('the server refused the token (403)')
    expect(run.stderr).not.toContain('waiting for it to come back')
    expect(attempts).toBe(1)
    expect(existsSync(join(dir, 'runs'))).toBe(false)
  })
})
