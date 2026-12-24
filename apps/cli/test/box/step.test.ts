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
import { join } from 'node:path'
import type { RemoteGrant } from '@software-factory/contract'
import { runStep } from '../../src/box/step.ts'

/**
 * A step host in a temp directory behind a fake ssh: git, rsync and the box's agent are the real ones, and a fake docker
 * starts the agent on the checkout the start script made. A container of the old way only says what it was asked.
 */
const AGENT = join(import.meta.dir, '../../src/box/agent.ts')

const docker = (home: string): string => `#!/bin/sh
echo "$*" >> "${home}/asked"
last() { for word; do :; done; echo "$word"; }
dir() { for word; do case "$word" in "$HOME"/*:"${home}"/w) echo "\${word%%:*}" ;; esac; done; }
case "$1" in
  inspect) [ -f "${home}/up" ] && echo true || exit 1 ;;
  image) exit 0 ;;
  run)
    case "$*" in
      *"--entrypoint cat"*) echo 'root:x:0:0::/root:/bin/sh' ;;
      *"run -d"*)
        [ ! -f "${home}/broken" ] || exit 1
        copy=$(dir "$@")
        FACTORY_JUNIT_DIR="$copy.run/junit" bun "${AGENT}" serve "$copy" "$copy.run/state" "${home}/s" > "${home}/agent.log" 2>&1 &
        echo $! > "${home}/agent.pid"; touch "${home}/up" ;;
      *) case "$*" in *install*) ;; *) [ ! -f "${home}/broken" ] || { echo factory:step-started >&2; echo old way; } ;; esac ;;
    esac ;;
  exec)
    case "$3" in
      test) [ -S "${home}/s" ] ;;
      *) exec bun "${AGENT}" connect "${home}/s" ;;
    esac ;;
  info) exit 0 ;;
esac
`

/** ssh as the step's calls use it: the options and the target dropped, the rest run by a shell in the host's home. */
const ssh = (home: string): string => `#!/bin/sh
while :; do case "$1" in -o) shift 2 ;; -n) shift ;; *) break ;; esac; done
shift
export HOME="${home}" PATH="${home}/bin:$PATH"
cd "$HOME" && exec sh -c "$*"
`

let home: string
let worktree: string

const git = (cwd: string, ...args: string[]): string => {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...env } = process.env
  const done = Bun.spawnSync(['git', '-C', cwd, ...args], { env })
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

const write = (path: string, content: string): void => writeFileSync(join(worktree, path), content)

beforeEach(() => {
  // a socket's path is short on macOS
  home = realpathSync(mkdtempSync('/tmp/bs-'))
  mkdirSync(join(home, 'bin'))
  for (const [name, script] of [
    ['docker', docker(home)],
    ['ssh', ssh(home)],
  ] as const) {
    writeFileSync(join(home, 'bin', name), script)
    chmodSync(join(home, 'bin', name), 0o755)
  }
  worktree = join(home, 'w')
  mkdirSync(worktree)
  write('a.txt', 'one\n')
  write('.gitignore', 'out/\n')
  git(worktree, 'init', '-q')
  git(worktree, 'config', 'user.email', 't@example.com')
  git(worktree, 'config', 'user.name', 't')
  git(worktree, 'add', '-A')
  git(worktree, 'commit', '-qm', 'one')
})
afterEach(() => {
  const pid = join(home, 'agent.pid')
  if (existsSync(pid)) process.kill(Number(readFileSync(pid, 'utf8')))
  rmSync(home, { recursive: true, force: true })
})

let runs = 0
async function step(
  script: string,
  over: Partial<RemoteGrant> = {},
  stopAfterMs?: number,
  finished = () => true,
  cut?: object,
) {
  const said: string[] = []
  const junitDir = join(home, 'junit')
  mkdirSync(junitDir, { recursive: true })
  const log = join(home, 'out.log')
  const run = await runStep({
    id: `${process.pid}-${++runs}`,
    grant: {
      target: 'host',
      repo: 'factory-steps/p.git',
      dir: 'factory-steps/p/1',
      bun: '1.5.0',
      dockerfile: null,
      carry: [],
      memoryMib: 2048,
      cores: 2,
      network: false,
      box: true,
      ...over,
    },
    root: worktree,
    cwd: worktree,
    command: ['sh', '-c', script],
    env: { ...process.env, GIT_SSH_VARIANT: 'ssh', TERM: 'dumb' },
    junitDir,
    err: (line) => said.push(line),
    spawned: () => {},
    finished,
    redirect: { file: log, append: false, merged: true },
    limitMs: 60_000,
    stoppable: (stop) => {
      if (stopAfterMs !== undefined) setTimeout(stop, stopAfterMs)
    },
    ssh: [join(home, 'bin/ssh')],
    ...(cut === undefined ? {} : { cut }),
  })
  return { run, said: said.join(''), junitDir }
}

describe('a step in a warm box', () => {
  test('runs on the tree sent, reports its result, and the next run is warm with the changes', async () => {
    const first = await step('cat a.txt; echo "$FACTORY_STEP_CORES $TERM"; echo x > "$FACTORY_JUNIT_DIR/r.xml"; exit 3')
    expect(first.run).toMatchObject({ exitCode: 3, hostFailed: false, started: true })
    expect(first.run.output).toEqual(['one', '2 dumb'])
    expect(first.run.phases).toMatchObject({ box: 'started' })
    expect(existsSync(join(first.junitDir, 'r.xml'))).toBe(true)

    write('a.txt', 'two\n')
    write('new.txt', 'new\n')
    git(worktree, 'commit', '-qam', 'two')
    const second = await step(
      'cat a.txt new.txt; git status --porcelain; git rev-parse HEAD^; ls "$FACTORY_JUNIT_DIR"; echo made > made.txt',
    )
    expect(second.run).toMatchObject({ exitCode: 0, wrote: ['made.txt'] })
    expect(second.run.phases).toMatchObject({ box: 'reused' })
    expect(second.run.output).toEqual(['two', 'new', git(worktree, 'rev-parse', 'HEAD')])

    // what a run wrote is gone for the next one
    const third = await step('ls made.txt 2>/dev/null; echo end')
    expect(third.run.output).toEqual(['end'])
  }, 60_000)

  test('copies back what the step returns, and nothing an earlier run left there', async () => {
    await step('mkdir -p out && echo stale > out/stale')
    const { run, said } = await step('mkdir -p out && echo fresh > out/fresh', { returns: ['out'] })
    expect(run.exitCode).toBe(0)
    expect(said).toContain('factory: copied back out')
    expect(readFileSync(join(worktree, 'out/fresh'), 'utf8')).toBe('fresh\n')
    expect(existsSync(join(worktree, 'out/stale'))).toBe(false)
  }, 60_000)

  test('a box that cannot start falls back to the old way once, and says so', async () => {
    writeFileSync(join(home, 'broken'), '')
    const { run, said } = await step('echo box')
    expect(said).toContain('factory: the warm box did not take the step')
    expect(run.output).toEqual(['old way'])
    expect(run.phases?.box).toBeUndefined()
  }, 60_000)

  test('a stopped run ends in the box', async () => {
    const { run } = await step('echo on; sleep 30; echo after', {}, 3_000)
    expect(run).toMatchObject({ exitCode: 143, output: ['on'] })
    expect(run.phases?.stepMs).toBeLessThan(15_000)
  }, 60_000)

  test('a file a run writes again is named again, an ignored one too', async () => {
    await step('mkdir -p out && echo same > out/built')
    const { run } = await step('mkdir -p out && echo same > out/built; git ls-files --others --exclude-standard')
    expect(run.wrote).toEqual(['out/built'])
    expect(run.output).toEqual([])
  }, 60_000)

  test('output past what the box keeps still names what the run wrote', async () => {
    const { run, said } = await step('yes | head -c 70000000; echo x > made.txt')
    expect(said).toContain('the box keeps 64 MiB of output')
    expect(run.wrote).toEqual(['made.txt'])
    const nothing = await step('yes | head -c 70000000')
    expect(nothing.run.wrote).toEqual([])
  }, 60_000)

  test('a command that is not there was still reached, as in a container of its own', async () => {
    const { run } = await step('no-such-command')
    expect(run).toMatchObject({ exitCode: 127, started: true, hostFailed: true })
  }, 60_000)

  test('a box that stops answering is a failed host, which sends the step back to the line', async () => {
    await step('true')
    const before = Date.now()
    const { run } = await step(
      'echo on; kill -STOP "$(cat ' + join(home, 'agent.pid') + ')"; sleep 30',
      {},
      undefined,
      undefined,
      {
        beatMs: 200,
        silentMs: 1_000,
        lostMs: 3_000,
      },
    )
    process.kill(Number(readFileSync(join(home, 'agent.pid'), 'utf8')), 'SIGCONT')
    expect(run).toMatchObject({ exitCode: 255, hostFailed: true, started: true })
    expect(run.why).toContain('answered nothing')
    expect(Date.now() - before).toBeLessThan(20_000)
  }, 60_000)

  test('a run ended while the box was asked for starts nothing the old way', async () => {
    writeFileSync(join(home, 'broken'), '')
    const { run, said } = await step('echo box', {}, undefined, () => false)
    expect(run).toMatchObject({ exitCode: 130, output: [] })
    expect(said).not.toContain('old way')
  }, 60_000)
})
