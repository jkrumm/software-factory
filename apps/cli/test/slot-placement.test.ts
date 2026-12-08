import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type RemoteGrant, SlotBody, STEP_IMAGE_REVISION, StepCost } from '@software-factory/contract'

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
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.method === 'DELETE') return Response.json({ released: true })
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
) {
  const proc = Bun.spawn(['bun', CLI, 'slot', 'run', '--name', 'layout-fast', '--', ...command], {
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
  test('a lead wrapping a Makefile with slots gets a fix, without changing the run or warning automation', async () => {
    writeFileSync(join(repo, 'Makefile'), 'slot = factory slot run --\ncheck:\n\t@true\n')
    const step = { exit: 0, output: '' }
    const lead = { FACTORY_SESSION: 'lead-5744-1', FACTORY_SLOT_REMOTE: '0' }
    const run = await slotRun(['make', 'check'], step, lead)
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('run make directly without the outer factory slot run')
    const automation = await slotRun(['make', 'check'], step, { FACTORY_SLOT_REMOTE: '0' })
    expect(automation.exitCode).toBe(0)
    expect(automation.stderr).not.toContain('this Makefile calls')
    const nested = await slotRun(['make', 'check'], step, { ...lead, MAKELEVEL: '1' })
    expect(nested.exitCode).toBe(0)
    expect(nested.stderr).not.toContain('this Makefile calls')
    const held = await slotRun(['make', 'check'], step, { ...lead, FACTORY_SLOT_ACTIVE: '1' })
    expect(held.exitCode).toBe(0)
    expect(held.stderr).not.toContain('this Makefile calls')
  })

  test('make directory and file options select the Makefile; a Makefile without slots is quiet', async () => {
    mkdirSync(join(repo, 'sub'))
    writeFileSync(join(repo, 'sub', 'custom.mk'), 'slot = factory slot run --\ncheck:\n\t@true\n')
    const step = { exit: 0, output: '' }
    const lead = { FACTORY_SESSION: 'lead-5744-1', FACTORY_SLOT_REMOTE: '0' }
    const run = await slotRun(['make', '-C', 'sub', '-f', 'custom.mk', 'check'], step, lead)
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('run make directly without the outer factory slot run')
    const bundled = await slotRun(['make', '-sC', 'sub', '-sf', 'custom.mk', 'check'], step, lead)
    expect(bundled.exitCode).toBe(0)
    expect(bundled.stderr).toContain('run make directly without the outer factory slot run')
    mkdirSync(join(repo, 'subCdir'))
    writeFileSync(join(repo, 'subCdir', 'prof.mk'), 'slot = factory slot run --\ncheck:\n\t@true\n')
    const attached = await slotRun(['make', '-sCsubCdir', '-sfprof.mk', 'check'], step, lead)
    expect(attached.exitCode).toBe(0)
    expect(attached.stderr).toContain('run make directly without the outer factory slot run')
    writeFileSync(join(repo, 'Makefile'), '# factory slot run is not used here\ncheck:\n\t@true\n')
    const quiet = await slotRun(['make', 'check'], step, lead)
    expect(quiet.exitCode).toBe(0)
    expect(quiet.stderr).not.toContain('this Makefile calls')
  })

  test('the advisory scan does not block on a makefile that is a FIFO', async () => {
    const fifo = join(repo, 'fifo')
    expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0)
    const make = join(repo, 'make')
    executable(make, 'exit 0')
    const run = await slotRun([make, '-f', fifo], undefined, {
      FACTORY_SESSION: 'lead-5744-1',
      FACTORY_SLOT_REMOTE: '0',
    })
    expect(run.exitCode).toBe(0)
    expect(run.stderr).not.toContain('this Makefile calls')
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

  test('a package install is kept on the mini: a step host returns no node_modules, so its copy is the one installed', async () => {
    const bun = join(repo, 'bun')
    executable(bun, 'exit 0')
    const run = await slotRun([bun, 'install', '--frozen-lockfile'])
    expect(run.exitCode).toBe(0)
    expect(asked[0]?.remote).toBeUndefined()
    expect(asked[0]?.stays).toBe('an install writes node_modules into its tree, which a step host does not return')
    expect(onMini()).toHaveLength(1)
    asked.length = 0
    await slotRun([bun, '--cwd', 'pkg', 'install'])
    expect(asked[0]?.remote).toBeUndefined()
    expect(asked[0]?.stays).toBe('an install writes node_modules into its tree, which a step host does not return')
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

  test("the bun of the repo's package.json goes with the request; none is said as null", async () => {
    await slotRun(['sh', join(repo, 'step.sh')])
    expect(asked[0]?.repoBun).toBe('1.4.3')
    asked.length = 0
    writeFileSync(join(repo, 'package.json'), '{}')
    await slotRun(['sh', join(repo, 'step.sh')])
    expect(asked[0]?.repoBun).toBeNull()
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

  test('a red off the mini that is green on the mini is still a disagreement', async () => {
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: '(fail) a test' })
    expect(run.exitCode).toBe(0)
    expect(onMini()).toMatchObject([
      { exitCode: 0, disagreed: true, disagreement: { tests: [], imageRevision: STEP_IMAGE_REVISION } },
    ])
    expect(onMini()[0]?.placementFault).toBeUndefined()
  })

  test('a red off the mini, then a green run on a tree that changed since the red, is no disagreement', async () => {
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: '(fail) a test', touch: join(repo, 'step.sh') })
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('running it again on the mini to confirm')
    expect(costs).toMatchObject([{ host: 'vps', exitCode: 1 }, { exitCode: 0 }])
    expect(onMini()[0]?.disagreed).toBeUndefined()
  })

  test('a green run on the mini that edits the tree while it runs is no disagreement', async () => {
    writeFileSync(join(repo, 'step.sh'), 'echo more >> step.sh\nexit 0\n')
    const run = await slotRun(['sh', 'step.sh'], { exit: 1, output: '(fail) a test' })
    expect(run.exitCode).toBe(0)
    expect(run.stderr).toContain('running it again on the mini to confirm')
    expect(onMini()).toMatchObject([{ exitCode: 0 }])
    expect(onMini()[0]?.disagreed).toBeUndefined()
  })
})
