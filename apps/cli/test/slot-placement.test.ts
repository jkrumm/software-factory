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
import { type RemoteGrant, SlotBody, STEP_IMAGE_REVISION, StepCost, StepStart } from '@software-factory/contract'

/**
 * `factory slot run` end to end against a server that grants the step host to every caller that offers to run there.
 * The step host is this machine: `ssh` runs the line in a directory of its own, and `docker` answers the step's container
 * with the exit code and output the test names, so only the run on the mini executes the command.
 */
const CLI = resolve(import.meta.dir, '../bin/factory.ts')

let dir: string
let repo: string
let asked: ReturnType<typeof SlotBody.parse>[]
let costs: StepCost[]
let starts: StepStart[]
let server: ReturnType<typeof Bun.serve>
let redCounts: boolean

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
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'slot-placement-')))
  repo = join(dir, 'repo')
  for (const sub of ['repo', 'host', 'bin']) mkdirSync(join(dir, sub))
  // the options are ssh's own: past them come the target and the line
  executable(
    join(dir, 'bin/ssh'),
    `while [ $# -gt 0 ]; do case "$1" in -o) shift 2 ;; -n) shift ;; *) break ;; esac; done
shift
HOME="${join(dir, 'host')}"; export HOME; cd "$HOME" && exec sh -c "$*"`,
  )
  executable(
    join(dir, 'bin/docker'),
    `[ "$1" = run ] || exit 0
case "$*" in *-install*|*"--entrypoint cat"*) exit 0 ;; esac
[ -z "$STEP_TOUCH" ] || printf 'edited\\n' >> "$STEP_TOUCH"
printf '%s\\n' "$STEP_OUTPUT" >&2
exit "$STEP_EXIT"`,
  )
  git('init', '-q')
  writeFileSync(join(repo, 'package.json'), '{"packageManager":"bun@1.4.3"}')
  writeFileSync(join(repo, 'step.sh'), 'exit 0\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  asked = []
  costs = []
  starts = []
  redCounts = false
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method === 'DELETE') return Response.json({ released: true })
      if (new URL(request.url).pathname === '/slots/green') return Response.json({ green: null })
      if (new URL(request.url).pathname.endsWith('/start')) {
        starts.push(StepStart.parse(await request.json()))
        return Response.json({ released: true })
      }
      if (request.method === 'POST') {
        costs.push(StepCost.parse(await request.json()))
        return Response.json({ released: true })
      }
      const body = SlotBody.parse(await request.json())
      asked.push(body)
      const away = body.remote === true && !body.notOn?.includes('vps')
      const grant: RemoteGrant = {
        target: 'step-host',
        repo: 'factory-steps/p.git',
        dir: 'factory-steps/p/1',
        bun: '1.4.3',
        dockerfile: null,
        carry: [],
        network: false,
        memoryMib: 1024,
        cores: 2,
        ...(redCounts ? { redCounts: true } : {}),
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
        host: away ? 'vps' : 'mini',
        remote: away ? grant : null,
      })
    },
  })
})

afterEach(async () => {
  await server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

async function slotRun(
  command: string[],
  step: { exit: number; output: string; touch?: string } = { exit: 0, output: '' },
  extraEnv: Record<string, string> = {},
  flags: readonly string[] = [],
  name: readonly string[] = ['--name', 'layout-fast'],
) {
  const proc = Bun.spawn(['bun', CLI, 'slot', 'run', ...flags, ...name, '--', ...command], {
    cwd: repo,
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      FACTORY_URL: `http://127.0.0.1:${server.port}`,
      FACTORY_TOKEN: 'test',
      STEP_EXIT: String(step.exit),
      STEP_OUTPUT: step.output,
      STEP_TOUCH: step.touch ?? '',
      ...GIT_ENV,
      ...extraEnv,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  return { stderr, exitCode }
}

const onMini = () => costs.filter((cost) => cost.host === undefined)

describe('where factory slot run runs a command', () => {
  test('only the step of the landing that holds the merge window says so: a land proving ahead says nothing', async () => {
    for (const landing of ['window', 'line', ''])
      await slotRun(['true'], undefined, { FACTORY_LANDING: landing, FACTORY_SLOT_REMOTE: '0' })
    expect(asked.map((body) => body.landing)).toEqual(['window', undefined, undefined])
  })

  test('a compound line with tsc that sets FACTORY_SLOT_REMOTE=0 inside runs on the mini', async () => {
    const line = '(true && echo tsc) > seen.txt; FACTORY_SLOT_REMOTE=0 true'
    const run = await slotRun(['env', 'FACTORY_SLOT_ACTIVE=1', '/bin/sh', '-c', line], { exit: 9, output: '' })
    expect(run.exitCode).toBe(0)
    expect(asked[0]?.remote).toBeUndefined()
    expect(asked[0]?.stays).toBe('the command sets FACTORY_SLOT_REMOTE=0')
    expect(readFileSync(join(repo, 'seen.txt'), 'utf8')).toBe('tsc\n')
  })

  test('--mac keeps a run on the mini with a reason that names macOS', async () => {
    expect((await slotRun(['true'], undefined, {}, ['--mac'])).exitCode).toBe(0)
    expect(asked[0]?.remote).toBeUndefined()
    expect(asked[0]?.stays).toBe('it needs macOS (--mac), which only the mini has')
  })

  test("a lead's wrapped make target that takes its own slot prints the fix", async () => {
    writeFileSync(join(repo, 'Makefile'), `slotted:\n\t@bun ${CLI} slot run -- true\nplain:\n\t@true\n`)
    const lead = { FACTORY_SESSION: 'lead-5744-1', FACTORY_SLOT_REMOTE: '0' }
    const fix = 'run it unwrapped: make slotted'
    const wrapped = await slotRun(['make', 'slotted'], undefined, lead)
    expect(wrapped.exitCode).toBe(0)
    expect(wrapped.stderr).toContain(fix)
    // not a lead (agw check, a job), a slot a recipe took (MAKELEVEL), and a target without slots of its own
    const others = [
      await slotRun(['make', 'slotted'], undefined, { FACTORY_SLOT_REMOTE: '0' }),
      await slotRun(['make', 'slotted'], undefined, { ...lead, MAKELEVEL: '1' }),
      await slotRun(['make', 'plain'], undefined, lead),
    ]
    for (const run of others) {
      expect(run.exitCode).toBe(0)
      expect(run.stderr).not.toContain('run it unwrapped')
    }
  })

  test('a step declared remote that runs inside a held slot says why it stays', async () => {
    writeFileSync(
      join(repo, 'project.yaml'),
      'steps:\n  defaults: { network: true }\n  core: { remote: true }\n  web: { make: test-web, remote: true, vars: [SHARD] }\n  home: { make: home }\n  layout-fast: { make: core, remote: true, vars: [SHARD] }\n  layout: { make: core }\n',
    )
    writeFileSync(join(repo, 'Makefile'), 'core test-web home:\n\t@true\n')
    const held = { FACTORY_SLOT_ACTIVE: '1' }
    const line = 'is declared remote: true but stays on this host'
    const said = async (command: string[], env: Record<string, string> = held) => {
      const run = await slotRun(command, undefined, env)
      expect(run.exitCode).toBe(0)
      return run.stderr.includes(line)
    }
    expect(await said(['make', 'core'])).toBe(true)
    expect(await said(['make', 'test-web', 'SHARD=1/3'])).toBe(true)
    // the name's step keeps the call though its vars do not fit, as the server reads it
    expect(await said(['make', 'core', 'OTHER=1'])).toBe(true)
    // unnamed, the target of three steps names none of them; of one step, it is that step
    const unnamed = async (command: string[]) => (await slotRun(command, undefined, held, [], [])).stderr.includes(line)
    expect(await unnamed(['make', 'core'])).toBe(false)
    expect(await unnamed(['make', 'test-web'])).toBe(true)
    // not declared remote, a variable the step does not take, a step host, and a caller that asked to stay
    expect(await said(['make', 'home'])).toBe(false)
    expect(await said(['make', 'test-web', 'OTHER=1'])).toBe(false)
    expect(await said(['make', 'core'], { ...held, FACTORY_STEP_CORES: '2' })).toBe(false)
    expect(await said(['make', 'core'], { ...held, FACTORY_SLOT_HOST: 'mini' })).toBe(false)
    expect(asked).toHaveLength(0)
  })

  test('a wrapped check that takes its own slots holds none around them; any other wrapped make keeps the one', async () => {
    writeFileSync(
      join(repo, 'Makefile'),
      `check-fast:\n\t@bun ${CLI} slot run --name inner -- sh -c 'exit $(RC)'\nother:\n\t@bun ${CLI} slot run --name inner -- true\n`,
    )
    const local = { FACTORY_SLOT_REMOTE: '0' }
    const names = () => [...new Set(asked.splice(0).map((body) => body.name))]

    await slotRun(['make', 'check-fast', 'RC=0'], undefined, local)
    expect(names()).toEqual(['layout-fast'])

    writeFileSync(join(repo, 'project.yaml'), 'checks: { fast: make check-fast, ownSlots: true }\n')
    // not a lead (a hygiene pass): it keeps the outer slot
    await slotRun(['make', 'check-fast', 'RC=0'], undefined, local)
    expect(names()).toEqual(['layout-fast'])
    const lead = { ...local, FACTORY_SESSION: 'lead-1-1' }
    const own = await slotRun(['make', 'check-fast', 'RC=0'], undefined, lead)
    expect(own.stderr).toContain('takes its own test slots')
    expect(names()).toEqual(['inner'])
    expect((await slotRun(['make', 'check-fast', 'RC=1'], undefined, lead)).exitCode).toBe(2)
    expect(names()).toEqual(['inner'])

    await slotRun(['make', 'other'], undefined, lead)
    expect(names()).toEqual(['layout-fast'])
  })

  test('a command naming a path outside the worktree is not offered the step host: it runs on the mini', async () => {
    const script = join(dir, 'outside.sh')
    writeFileSync(script, 'exit 0\n')
    const run = await slotRun(['sh', script])
    expect(run.exitCode).toBe(0)
    expect(asked.map((body) => body.remote)).not.toContain(true)
    expect(costs).toHaveLength(1)
    expect(onMini()).toHaveLength(1)
  })

  test('a command naming a URL of another host stays on the mini: a step off it has no network', async () => {
    const run = await slotRun(['sh', '-c', 'exit 0', 'E2E_BASE_URL=https://next.example.com'])
    expect(run.exitCode).toBe(0)
    expect(asked[0]?.remote).toBeUndefined()
    expect(asked[0]?.stays).toBe('the command reaches https://next.example.com, and a step off the mini has no network')
    expect(onMini()).toHaveLength(1)
  })

  test('a command that reads a secret stays on the mini, and the reason does not repeat the reference', async () => {
    const run = await slotRun(['sh', '-c', 'exit 0', 'op://vault/item/field'])
    expect(run.exitCode).toBe(0)
    expect(asked[0]?.remote).toBeUndefined()
    expect(asked[0]?.stays).toBe('it reads a secret, and none leaves the mini')
    expect(onMini()).toHaveLength(1)
  })

  test('a make target whose URL comes from the Makefile or the environment is never offered the step host', async () => {
    writeFileSync(
      join(repo, 'Makefile'),
      [
        'E2E_BASE_URL ?= https://next.example.com',
        'e2e:',
        '\t@echo smoke against $(E2E_BASE_URL)',
        '\t@true $(E2E_BASE_URL)',
        'shell-env:',
        '\t@true "$$BETA_URL"',
        'nested:',
        '\t@$(MAKE) e2e && touch dry-run-ran',
        'chained:',
        '\t@echo smoke && true $(E2E_BASE_URL)',
        'substituted:',
        '\t@echo "$$(true $(E2E_BASE_URL))"',
        'docs:',
        '\t@echo see https://docs.example.com',
        '',
      ].join('\n'),
    )
    const stays = (url: string) => `the command reaches ${url}, and a step off the mini has no network`
    const fromMakefile = 'https://next.example.com'
    const fromEnv = 'https://beta.example.com'
    const cases: [string[], Record<string, string>, string | undefined][] = [
      [['make', 'e2e'], {}, stays(fromMakefile)],
      [['env', 'A=1', '/bin/zsh', '-c', 'make e2e'], {}, stays(fromMakefile)],
      [['make', 'e2e'], { E2E_BASE_URL: fromEnv }, stays(fromEnv)],
      [['make', 'shell-env'], { BETA_URL: fromEnv }, stays(fromEnv)],
      [['make', 'chained'], {}, stays(fromMakefile)],
      [['make', 'substituted'], {}, stays(fromMakefile)],
      // a URL a recipe only prints keeps nothing home, and the dry run runs no line
      [['make', 'docs'], {}, undefined],
    ]
    for (const [command, env, expected] of cases) {
      asked.length = 0
      await slotRun(command, undefined, env)
      expect(asked[0]?.stays).toBe(expected)
      expect(asked[0]?.remote).toBe(expected === undefined ? true : undefined)
    }
    await slotRun(['make', 'nested'], undefined, { FACTORY_SLOT_HOST: 'vps' })
    expect(existsSync(join(repo, 'dry-run-ran'))).toBe(false)
  })

  test("the owner's standard log redirect travels, and the mini writes the file from the output", async () => {
    const run = await slotRun(['/bin/zsh', '-c', `make check > '${repo}'/.check.log 2>&1`], {
      exit: 0,
      output: 'all green',
    })
    expect(run.exitCode).toBe(0)
    expect(asked[0]?.remote).toBe(true)
    expect(readFileSync(join(repo, '.check.log'), 'utf8')).toContain('all green')
    expect(run.stderr).not.toContain('all green')
    asked.length = 0
    // a target outside the worktree is written here too
    const log = join(dir, 'outside.log')
    await slotRun(['/bin/zsh', '-c', `make check > ${log} 2>&1`], { exit: 0, output: 'green again' })
    expect(asked[0]?.remote).toBe(true)
    expect(readFileSync(log, 'utf8')).toContain('green again')
  })

  test('a red run with a redirect is confirmed on the mini over an old log, and appends nothing of its own', async () => {
    writeFileSync(join(repo, '.check.log'), 'left from an earlier run\n')
    const red = await slotRun(['/bin/sh', '-c', 'echo mini > .check.log 2>&1'], { exit: 1, output: 'host red' })
    expect(red.exitCode).toBe(0)
    expect(onMini()[0]?.disagreed).toBe(true)
    await slotRun(['/bin/sh', '-c', 'echo again >> .check.log 2>&1'], { exit: 1, output: 'host red' })
    expect(readFileSync(join(repo, '.check.log'), 'utf8')).toBe('mini\nagain\n')
  })

  test('a package install leaves the mini only for a warm box: granted a host without one, it runs on the mini', async () => {
    const bun = join(repo, 'bun')
    executable(bun, 'exit 0')
    const run = await slotRun([bun, 'install', '--frozen-lockfile'])
    expect(run.exitCode).toBe(0)
    expect(asked[0]).toMatchObject({ remote: true, installs: true })
    expect(onMini()).toHaveLength(1)
    asked.length = 0
    await slotRun([bun, '--cwd', 'pkg', 'install'])
    expect(asked[0]).toMatchObject({ remote: true, installs: true })
  })

  test('make by its path on this host ($(MAKE)) is offered as a host tool; a path outside is said', async () => {
    writeFileSync(join(repo, 'Makefile'), 'all:\n\t@true\n')
    const run = await slotRun(['/usr/bin/make', 'all'])
    expect(run.exitCode).toBe(0)
    expect(asked[0]).toMatchObject({ remote: true, hostTool: true })
    asked.length = 0
    await slotRun(['sh', '-c', 'exit 0', '/opt/elsewhere/x'])
    expect(asked[0]?.remote).toBeUndefined()
    expect(asked[0]?.stays).toBe('the command names /opt/elsewhere/x, outside the worktree')
  })

  test('a browser test is said to the server, also when only the make recipe names it', async () => {
    // `make -n` prints the line; the run itself never reaches its second half
    writeFileSync(join(repo, 'Makefile'), 'e2e:\n\t@true || bunx playwright test\n')
    await slotRun(['make', 'e2e'])
    expect(asked[0]).toMatchObject({ remote: true, browser: true })
    asked.length = 0
    await slotRun(['sh', '-c', 'exit 0'])
    expect(asked[0]?.browser).toBeUndefined()
    asked.length = 0
    // a dry run make cannot finish counts: it may hide the test
    await slotRun(['make', 'no-such-target'])
    expect(asked[0]?.browser).toBe(true)
  })

  test('a shell named by its path, as the test-slot hook wraps a command, keeps nothing home', async () => {
    await slotRun(['env', 'FACTORY_SLOT_ACTIVE=1', '/bin/zsh', '-c', 'exit 0'])
    expect(asked[0]?.remote).toBe(true)
    expect(asked[0]?.hostTool).toBeUndefined()
    asked.length = 0
    // an install inside the wrapped line is said to be one too
    await slotRun(['env', 'A=1', '/bin/zsh', '-c', 'true && : bun install'])
    expect(asked[0]).toMatchObject({ installs: true })
    asked.length = 0
    await slotRun(['/bin/zsh', '-c', 'cat /opt/elsewhere/x'])
    expect(asked[0]?.stays).toBe('the command names /opt/elsewhere/x, outside the worktree')
  })

  test("the bun of the repo's package.json goes with the request; none is said as null", async () => {
    await slotRun(['sh', join(repo, 'step.sh')])
    expect(asked[0]?.repoBun).toBe('1.4.3')
    asked.length = 0
    writeFileSync(join(repo, 'package.json'), '{}')
    await slotRun(['sh', join(repo, 'step.sh')])
    expect(asked[0]?.repoBun).toBeNull()
  })

  test('a tree offers a native run only where its own project.yaml declares a native step', async () => {
    await slotRun(['sh', join(repo, 'step.sh')])
    writeFileSync(join(repo, 'project.yaml'), 'steps:\n  layout-fast: { make: test, needs: [mac] }\n')
    await slotRun(['sh', join(repo, 'step.sh')])
    writeFileSync(join(repo, 'project.yaml'), 'steps:\n  layout-fast: { make: test, needs: [mac], native: true }\n')
    await slotRun(['sh', join(repo, 'step.sh')])
    expect(asked.map((body) => body.native)).toEqual([false, false, true])
  })

  test('a path inside the worktree travels with it', async () => {
    const run = await slotRun(['sh', join(repo, 'step.sh')])
    expect(run.exitCode).toBe(0)
    expect(asked[0]?.remote).toBe(true)
    expect(costs.map((cost) => cost.host)).toEqual(['vps'])
  })

  test.each([
    { exit: 127, output: 'sh: 1: bun: not found' },
    { exit: 126, output: 'sh: 1: ./step.sh: Permission denied' },
    { exit: 2, output: 'sh: 0: cannot open step.sh: No such file' },
  ])('a command that cannot start there (exit $exit) is a placement fault, not a disagreement', async (step) => {
    const run = await slotRun(['sh', 'step.sh'], step)
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('placement fault')
    // the run that never started teaches no cost; the mini's carries the fault and nothing that benches the step
    expect(costs).toEqual(onMini())
    expect(onMini()).toMatchObject([{ exitCode: 0, placementFault: true }])
    expect(onMini()[0]?.disagreed).toBeUndefined()
  })

  test.each([
    'ENOSPC: mkdtemp',
    'write: no space left on device',
    'EDQUOT, write',
    '\u001b[31mENOSPC\u001b[0m: write failed',
  ])('a red that says "%s" is a placement fault that names the host to trim', async (output) => {
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output })
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('had no disk left')
    expect(onMini()).toMatchObject([{ exitCode: 0, placementFault: true }])
    expect(starts).toMatchObject([{ host: 'vps', diskFull: true }])
    expect(onMini()[0]?.disagreed).toBeUndefined()
  })

  test('a red whose output names a full disk only in the name of a test is a disagreement', async () => {
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: '(pass) a red with ENOSPC\n(fail) a test' })
    expect(run.stderr).not.toContain('had no disk left')
    expect(onMini()).toMatchObject([{ disagreed: true }])
  })

  test.each([
    'Failed to spawn type-aware linter at /w/tsgolint: Cannot allocate memory (os error 12)',
    'Error: spawn ENOMEM',
    'fork/exec /usr/bin/git: cannot allocate memory',
  ])('a red that says "%s" is the host\'s, not the step\'s: nothing is recorded against it', async (output) => {
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output })
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('could not be spawned for want of memory')
    expect(onMini()).toMatchObject([{ exitCode: 0 }])
    expect(onMini()[0]?.disagreed).toBeUndefined()
  })

  const NO_SESSION = 'Error: Failed to connect to the browser session "a1-b2" [chromium] within the timeout.'

  test("a red that is only a browser that did not connect is the host's: it runs again and counts for nothing", async () => {
    redCounts = true
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: `${NO_SESSION}\n      Tests  no tests` })
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('its browser did not connect in time')
    expect(costs).toEqual(onMini())
    expect(onMini()[0]?.disagreed).toBeUndefined()
  })

  test.each(['(fail) a test', ' × a test 3ms', '      Tests  1 failed | 2 passed (3)'])(
    'a browser that did not connect beside "%s" leaves the red the step\'s',
    async (failed) => {
      redCounts = true
      const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: `${failed}\n${NO_SESSION}` })
      expect(run.exitCode).toBe(1)
      expect(run.stderr).toContain('is not run again')
    },
  )

  test('a red off the mini that is green on the mini is still a disagreement', async () => {
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: '(fail) a test' })
    expect(run.exitCode).toBe(0)
    expect(onMini()).toMatchObject([
      { exitCode: 0, disagreed: true, disagreement: { tests: [], imageRevision: STEP_IMAGE_REVISION } },
    ])
    expect(onMini()[0]?.placementFault).toBeUndefined()
  })

  test('a red on the mini too is recorded as an agreement', async () => {
    writeFileSync(join(repo, 'step.sh'), 'exit 3\n')
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: '(fail) a test' })
    expect(run.exitCode).toBe(3)
    expect(onMini()).toMatchObject([{ exitCode: 3, disagreed: false, disagreedWith: 'vps' }])
  })

  test('a red whose host is trusted is the answer, with no run on the mini', async () => {
    redCounts = true
    const run = await slotRun(['sh', 'step.sh'], { exit: 3, output: '(fail) a test' })
    expect(run.exitCode).toBe(3)
    expect(run.stderr).toContain('is not run again')
    expect(costs).toMatchObject([{ host: 'vps', exitCode: 3, redTrusted: true }])
    expect(costs).toHaveLength(1)
  })

  test.each([
    { flags: ['--confirm'], env: {} as Record<string, string> },
    { flags: [], env: { FACTORY_SLOT_CONFIRM: '1' } as Record<string, string> },
  ])('a trusted red is still confirmed when the caller asks ($flags$env)', async ({ flags, env }) => {
    redCounts = true
    const run = await slotRun(['sh', 'step.sh'], { exit: 3, output: '(fail) a test' }, env, flags)
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('to confirm')
  })

  test.each([
    { exit: 1, output: 'curl: (6) Could not resolve host: example.com' },
    { exit: 137, output: 'killed' },
    { exit: 125, output: 'docker: error' },
  ])("a trusted host's red that looks like its own fault (exit $exit) is run again", async (step) => {
    redCounts = true
    const run = await slotRun(['sh', 'step.sh'], step)
    expect(run.exitCode).toBe(0)
    expect(costs.some((cost) => cost.redTrusted === true)).toBe(false)
    expect(onMini()).toHaveLength(1)
  })

  test('a red off the mini, then a green run on a tree that changed since the red, is no disagreement', async () => {
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: '(fail) a test', touch: join(repo, 'step.sh') })
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('on another step host, else on the mini, to confirm')
    expect(costs).toMatchObject([{ host: 'vps', exitCode: 1 }, { exitCode: 0 }])
    expect(onMini()[0]?.disagreed).toBeUndefined()
  })

  test('a green run on the mini that edits the tree while it runs is no disagreement', async () => {
    writeFileSync(join(repo, 'step.sh'), 'echo more >> step.sh\nexit 0\n')
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: '(fail) a test' })
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('on another step host, else on the mini, to confirm')
    expect(onMini()).toMatchObject([{ exitCode: 0 }])
    expect(onMini()[0]?.disagreed).toBeUndefined()
  })
})
