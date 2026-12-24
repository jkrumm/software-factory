import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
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

/** One pass of the reaper over the fake host; the host's two lines are given. */
async function tend(host: { memory?: number; disk?: number } = {}): Promise<string[]> {
  const said: string[] = []
  const run: RunProcess = async (command) => {
    const script = command.at(-1) ?? ''
    const done = sh(script)
    const stdout = done.stdout
      .replace(/^memory .*$/m, `memory ${host.memory ?? 0}`)
      .replace(/^disk .*$/m, `disk ${host.disk ?? 0}`)
    return { exit: done.code, stdout }
  }
  await boxReaper({
    target: 'host',
    root: 'factory-steps',
    kind: 'server',
    docker: () => null,
    memoryLine: async () => 10,
    worktreeExists: existsSync,
    log: (line) => said.push(line),
    run,
  }).tend()
  return said
}

describe('the boxes of a step host', () => {
  test('one ends after 30 idle minutes, not before, and a run resets the clock', async () => {
    const old = box('0a', { used: 31 })
    const young = box('0b', { used: 29 })
    const ran = box('0c', { used: 40, run: 'ended' })
    minutesAgo(join(home, `${ran}.run/state/runs/r1/end.json`), 5)
    expect(await tend()).toEqual([`box ${old} ended: idle`])
    expect(existsSync(join(home, old))).toBe(false)
    expect(existsSync(join(home, `${old}.run`))).toBe(false)
    expect(existsSync(join(home, young))).toBe(true)
    expect(existsSync(join(home, ran))).toBe(true)
  })

  test('pressure ends idle boxes only: not one with a run, one being set up or one just used', async () => {
    const idle = box('1a', { used: 5 })
    const running = box('1b', { used: 90, run: 'going' })
    const locked = box('1c', { used: 90 })
    mkdirSync(join(home, `${locked}.lock`))
    const fresh = box('1d', { used: 1 })
    expect(await tend({ memory: 20 })).toEqual([`box ${idle} ended: memory pressure`])
    expect(await tend({ disk: 90 })).toEqual([])
    for (const dir of [running, locked, fresh]) expect(existsSync(join(home, dir))).toBe(true)
  })

  test('the disk line ends an idle box too', async () => {
    const idle = box('2a', { used: 5 })
    expect(await tend({ disk: 90 })).toEqual([`box ${idle} ended: the disk line`])
  })

  test('no box is left once its worktree is removed: container, checkout, volume and run directory go', async () => {
    const dir = box('3a', { used: 1 })
    const left = box('3b', { used: 1, container: false })
    rmSync(join(home, 'worktree-3a'), { recursive: true })
    rmSync(join(home, 'worktree-3b'), { recursive: true })
    expect((await tend()).sort()).toEqual([
      `box ${dir} ended: its worktree is gone`,
      `box ${left} ended: its worktree is gone`,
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
    expect(await tend()).toEqual([`box ${left} ended: no container has it`])
  })

  test('the removal looks again: a caller that came back keeps the box', () => {
    const dir = box('5a', { used: 1 })
    expect(sh(endScript([{ dir, why: 'idle' }])).stdout).toBe('')
    expect(existsSync(join(home, dir))).toBe(true)
  })

  test('the listing says what is busy and what idles', () => {
    box('6a', { used: 45, run: 'going' })
    expect(listed().boxes).toMatchObject([{ busy: true, idle: true, settled: true, left: false }])
    const [found] = listed().boxes
    expect(found && overOf(found, { memory: true, disk: true, worktreeExists: () => false })).toBeNull()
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
