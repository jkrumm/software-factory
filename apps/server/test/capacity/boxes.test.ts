import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boxReaper, endScript, listScript, overOf, parseBoxes } from '../../src/adapters/remote/boxes.ts'
import { trimScript } from '../../src/adapters/remote/trim.ts'
import type { RunProcess } from '../../src/adapters/intake/process.ts'

/**
 * The host's scripts run here with a fake docker: its containers are the lines of a file (`<dir> <state>`), and what it
 * was asked is written down. `df` and `awk` are the host's own; the figures the lines judge are given to `overOf`.
 */
const DOCKER = `#!/bin/sh
echo "$*" >> "$FAKE/asked"
case "$1 $2" in
  "ps -a") cat "$FAKE/containers" 2>/dev/null ;;
  "ps -q") case "$*" in *factory.box*) ;; esac ;;
  "ps --filter") awk '$2 == "running" { print $1 }' "$FAKE/containers" 2>/dev/null ;;
  "inspect -f")
    dir=$(grep "/\${4#factory-} " "$FAKE/containers" 2>/dev/null)
    case "$dir" in *running) echo true ;; *) exit 1 ;; esac ;;
  "rm -f")
    grep -v "/\${3#factory-} " "$FAKE/containers" > "$FAKE/left"; mv "$FAKE/left" "$FAKE/containers" ;;
esac
exit 0
`

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'boxes-'))
  mkdirSync(join(home, 'bin'))
  writeFileSync(join(home, 'bin/docker'), DOCKER)
  chmodSync(join(home, 'bin/docker'), 0o755)
  writeFileSync(join(home, 'containers'), '')
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const sh = (script: string): { code: number; stdout: string } => {
  const done = Bun.spawnSync(['sh', '-c', script], {
    env: { HOME: home, FAKE: home, PATH: `${join(home, 'bin')}:/usr/bin:/bin:/usr/sbin` },
  })
  return { code: done.exitCode ?? 1, stdout: done.stdout.toString() }
}

const minutesAgo = (path: string, minutes: number): void => {
  const at = new Date(Date.now() - minutes * 60_000)
  utimesSync(path, at, at)
}

/** A box as `openBox` leaves it: its checkout, its run directory and, with a container, its line. */
function box(name: string, options: { used?: number; container?: boolean; run?: 'ended' | 'going' } = {}): string {
  const dir = `factory-steps/p/box-${name}`
  const at = join(home, dir)
  mkdirSync(at, { recursive: true })
  mkdirSync(`${at}.run/state/runs`, { recursive: true })
  const worktree = join(home, `worktree-${name}`)
  mkdirSync(worktree)
  writeFileSync(`${at}.run/worktree`, worktree)
  writeFileSync(`${at}.run/used`, '')
  minutesAgo(`${at}.run/used`, options.used ?? 0)
  if (options.run !== undefined) {
    const run = `${at}.run/state/runs/r1`
    mkdirSync(run, { recursive: true })
    if (options.run === 'going') writeFileSync(`${run}/running`, '')
    if (options.run === 'ended') {
      writeFileSync(`${run}/end.json`, '{}')
      minutesAgo(`${run}/end.json`, options.used ?? 0)
    }
  }
  if (options.container !== false) writeFileSync(join(home, 'containers'), `${dir} running\n`, { flag: 'a' })
  return dir
}

const listed = () => parseBoxes(sh(listScript({ root: 'factory-steps', kind: 'server' })).stdout)

/**
 * One pass of the reaper over the fake host; the host's two lines are given. `disk` as a list is one reading per look at
 * the disk (the listing, then after each removal). Answers the routine lines; the faults go to `warned`. `endExit` fails
 * every removal without running it.
 */
async function tend(
  host: { memory?: number; disk?: number | number[]; endExit?: number } = {},
  warned: string[] = [],
): Promise<string[]> {
  const said: string[] = []
  await reaper(host, said, warned).tend()
  return said
}

/** A reaper over the fake host that outlives one pass; each look is a minute after the last. */
function reaper(
  host: { memory?: number; disk?: number | number[]; endExit?: number },
  said: string[],
  warned: string[],
) {
  let at = Date.now()
  const readings = [host.disk ?? 0].flat()
  const run: RunProcess = async (command) => {
    const script = command.at(-1) ?? ''
    if (host.endExit !== undefined && script.includes('end() {')) return { exit: host.endExit, stdout: '' }
    const done = sh(script)
    const stdout = done.stdout
      .replace(/^memory .*$/m, `memory ${host.memory ?? 0}`)
      .replace(/^disk .*$/m, () => `disk ${(readings.length > 1 ? readings.shift() : readings[0]) ?? 0}`)
    return { exit: done.code, stdout }
  }
  return boxReaper({
    name: 'mac',
    now: () => new Date((at += 61_000)),
    target: 'host',
    root: 'factory-steps',
    kind: 'server',
    docker: () => null,
    memoryLine: async () => 10,
    worktreeExists: existsSync,
    log: (line) => said.push(line),
    warn: (line) => warned.push(line),
    run,
  })
}

describe('the boxes of a step host', () => {
  test('one ends after 30 idle minutes, not before, and a run resets the clock', async () => {
    const old = box('0a', { used: 31 })
    const young = box('0b', { used: 29 })
    const ran = box('0c', { used: 40, run: 'ended' })
    minutesAgo(join(home, `${ran}.run/state/runs/r1/end.json`), 5)
    expect(await tend()).toEqual([`mac: box ${old} ended: idle`])
    expect(existsSync(join(home, old))).toBe(false)
    expect(existsSync(join(home, `${old}.run`))).toBe(false)
    expect(existsSync(join(home, young))).toBe(true)
    expect(existsSync(join(home, ran))).toBe(true)
  })

  test('an ended box is a routine line, not a warning', async () => {
    const dir = box('0d', { used: 31 })
    const warned: string[] = []
    expect(await tend({}, warned)).toEqual([`mac: box ${dir} ended: idle`])
    expect(warned).toEqual([])
  })

  test('a removal that failed is a warning', async () => {
    box('0e', { used: 31 })
    const warned: string[] = []
    expect(await tend({ endExit: 255 }, warned)).toEqual([])
    expect(warned).toEqual(['mac: ending boxes failed (exit 255)'])
  })

  test('pressure ends settled boxes only: not one with a run, one being set up or one just used', async () => {
    const idle = box('1a', { used: 5 })
    const running = box('1b', { used: 90, run: 'going' })
    const locked = box('1c', { used: 90 })
    mkdirSync(join(home, `${locked}.lock`))
    const fresh = box('1d', { used: 1 })
    expect(await tend({ memory: 20 })).toEqual([`mac: box ${idle} ended: memory pressure`])
    expect(await tend({ disk: 90 })).toEqual([])
    for (const dir of [running, locked, fresh]) expect(existsSync(join(home, dir))).toBe(true)
  })

  test('at 78 % a box used 5 minutes ago stays: the trim line is not the boxes line', async () => {
    const dir = box('2a', { used: 5 })
    expect(await tend({ disk: 78 })).toEqual([])
    expect(existsSync(join(home, dir))).toBe(true)
  })

  test('over the higher line the least recently used box goes first, and the look stops once under it', async () => {
    const newest = box('2b', { used: 5 })
    const oldest = box('2c', { used: 20 })
    const middle = box('2d', { used: 10, run: 'ended' })
    expect(await tend({ disk: [83, 82] })).toEqual([`mac: box ${oldest} ended: the disk line`])
    for (const dir of [newest, middle]) expect(existsSync(join(home, dir))).toBe(true)
    expect(await tend({ disk: [88, 83, 80] })).toEqual([
      `mac: box ${middle} ended: the disk line`,
      `mac: box ${newest} ended: the disk line`,
    ])
  })

  test('a disk that ending boxes does not lower costs a bounded number of them, across passes', async () => {
    const dirs = ['8a', '8b', '8c', '8d', '8e'].map((name, i) => box(name, { used: 25 - i }))
    const said: string[] = []
    const warned: string[] = []
    const disk = [90]
    const host = reaper({ disk }, said, warned)
    await host.tend()
    await host.tend()
    expect(said).toEqual(dirs.slice(0, 3).map((dir) => `mac: box ${dir} ended: the disk line`))
    expect(warned).toEqual(['mac: the disk stays at 90 percent after 3 boxes ended: none ends for it until it drops'])
    for (const dir of dirs.slice(3)) expect(existsSync(join(home, dir))).toBe(true)
  })

  test('once the disk drops or goes under its line the boxes end for it again', async () => {
    const dirs = ['9a', '9b', '9c', '9d', '9e'].map((name, i) => box(name, { used: 25 - i }))
    const said: string[] = []
    const readings = [90, 90, 90, 90, 89, 89, 80]
    const host = reaper({ disk: readings }, said, [])
    await host.tend()
    await host.tend()
    expect(said).toEqual(dirs.map((dir) => `mac: box ${dir} ended: the disk line`))
  })

  test('the boxes that are over anyway go first: none in use ends if that brought the disk under', async () => {
    const idle = box('2e', { used: 45 })
    const used = box('2f', { used: 5 })
    expect(await tend({ disk: [90, 80] })).toEqual([`mac: box ${idle} ended: idle`])
    expect(existsSync(join(home, used))).toBe(true)
  })

  test('no box is left once its worktree is removed: container, checkout, volume and run directory go', async () => {
    const dir = box('3a', { used: 1 })
    const left = box('3b', { used: 1, container: false })
    rmSync(join(home, 'worktree-3a'), { recursive: true })
    rmSync(join(home, 'worktree-3b'), { recursive: true })
    expect((await tend()).sort()).toEqual([
      `mac: box ${dir} ended: its worktree is gone`,
      `mac: box ${left} ended: its worktree is gone`,
    ])
    expect(existsSync(join(home, dir))).toBe(false)
    expect(existsSync(join(home, left))).toBe(false)
    expect(readFileSync(join(home, 'containers'), 'utf8')).toBe('')
    const asked = readFileSync(join(home, 'asked'), 'utf8')
    expect(asked).toContain('rm -f factory-box-3a factory-box-3a-install')
    expect(asked).toContain('volume ls -q --filter label=factory.copy=p/box-3a')
  })

  test('what no container has is removed, and an unfinished run of a gone container does not keep it', async () => {
    const left = box('4a', { used: 10, container: false, run: 'going' })
    expect(await tend()).toEqual([`mac: box ${left} ended: no container has it`])
  })

  test('the removal looks again: a caller that came back keeps the box', () => {
    const dir = box('5a', { used: 1 })
    expect(sh(endScript([{ dir, why: 'idle' }], 'server')).stdout).not.toContain('ended')
    expect(existsSync(join(home, dir))).toBe(true)
  })

  // `git worktree add` makes `worktrees/<n>` before it locks it: a `git worktree prune` beside it deletes that entry
  test('the box reaper and the retention remove their own worktree record, never one an add is making', () => {
    const bare = join(home, 'factory-steps/p.git')
    const git = (...args: string[]): string => {
      const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false']
      const env = { HOME: home, PATH: '/usr/bin:/bin' }
      const done = Bun.spawnSync(['git', ...identity, '--git-dir', bare, ...args], { env })
      if (done.exitCode !== 0) throw new Error(done.stderr.toString())
      return done.stdout.toString().trim()
    }
    mkdirSync(bare, { recursive: true })
    git('init', '-q', '--bare')
    // the empty tree, which every repository has
    git('update-ref', 'refs/heads/main', git('commit-tree', '-m', 'base', '4b825dc642cb6eb9a060e54bf8d69288fbee4904'))
    const reaped = box('9a', { used: 45 })
    rmSync(join(home, reaped), { recursive: true })
    git('worktree', 'add', '-q', '--detach', join(home, reaped), 'main')
    git('worktree', 'add', '-q', '--detach', join(home, 'factory-steps/p/1'), 'main')
    mkdirSync(join(home, 'factory-steps/p/1.run'))
    utimesSync(join(home, 'factory-steps/p/1.run'), 0, 0)
    const records = () => readdirSync(join(bare, 'worktrees')).sort()

    mkdirSync(join(bare, 'worktrees/2'))
    expect(sh(endScript([{ dir: reaped, why: 'idle' }], 'server')).stdout).toContain(`ended ${reaped}`)
    expect(records()).toEqual(['1', '2'])

    writeFileSync(join(home, 'containers'), '')
    sh(trimScript({ stepLabel: 'factory.step', scratch: false, diskPct: 100 }))
    expect(existsSync(join(home, 'factory-steps/p/1'))).toBe(false)
    expect(records()).toEqual(['2'])
  })

  test('the listing says what is busy and what idles', () => {
    box('6a', { used: 45, run: 'going' })
    expect(listed().boxes).toMatchObject([{ busy: true, idle: true, settled: true, left: false }])
    const [found] = listed().boxes
    expect(found && overOf(found, { memory: true, worktreeExists: () => false })).toBeNull()
  })

  test('every git of the retention and the reaper is told where the repository is', () => {
    const script = [
      trimScript({ stepLabel: 'factory.step' }),
      endScript([{ dir: 'factory-steps/p/box-8a', why: 'idle' }], 'server'),
    ].join('\n')
    const gits = [...script.replaceAll(/echo "trim: [^\n]*/g, '').matchAll(/.*(?<![\w./-])git .*/g)].map(
      ([line]) => line,
    )
    expect(gits).toHaveLength(1)
    for (const line of gits) expect(line).toMatch(/GIT_COMMON_DIR=\S+ GIT_DIR=\S+ (?:\$low )?git -C /)
  })

  test('the retention touches nothing while a box has a run', () => {
    box('7a', { run: 'going' })
    mkdirSync(join(home, 'factory-steps/p/1.run'), { recursive: true })
    const script = trimScript({ stepLabel: 'factory.step', scratch: false }).replace(
      /docker ps -q --filter label=factory\.step/,
      'true',
    )
    expect(sh(script).stdout).toContain('trim: a step is running')
  })
})
