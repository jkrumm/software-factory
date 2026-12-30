import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { endHost, git, home, startHost, step, worktree, write } from './fake-host.ts'

beforeEach(startHost)
afterEach(endHost)

describe('a step in a warm box', () => {
  test('runs on the tree sent, reports its result, and the next run is warm with the changes', async () => {
    const first = await step('cat a.txt; echo "$FACTORY_STEP_CORES $TERM"; echo x > "$FACTORY_JUNIT_DIR/r.xml"; exit 3')
    expect(first.run).toMatchObject({ exitCode: 3, hostFailed: false, started: true })
    expect(first.run.output).toEqual(['one', '2 dumb'])
    expect(first.run.phases).toMatchObject({ box: 'started' })
    expect(first.said).toMatch(
      /reached the step host in [\d.]+ s \(a box started, host setup [\d.]+ s, push of [\d.]+ (bytes|KiB) [\d.]+ s\)/,
    )
    expect(existsSync(join(first.junitDir, 'r.xml'))).toBe(true)

    write('a.txt', 'two\n')
    write('new.txt', 'new\n')
    git(worktree, 'commit', '-qam', 'two')
    const second = await step(
      'cat a.txt new.txt; git status --porcelain; git rev-parse HEAD^; ls "$FACTORY_JUNIT_DIR"; echo made > made.txt',
    )
    expect(second.run).toMatchObject({ exitCode: 0, copied: ['made.txt'] })
    expect(second.run.phases).toMatchObject({ box: 'reused' })
    expect(second.said).toContain('(a warm box, push of ')
    expect(second.run.output).toEqual(['two', 'new', git(worktree, 'rev-parse', 'HEAD')])

    // what a run wrote came back, and is gone for the next one once the worktree drops it
    rmSync(join(worktree, 'made.txt'))
    const third = await step('ls made.txt 2>/dev/null; echo end')
    expect(third.run.output).toEqual(['end'])
  }, 60_000)

  test('a dirty worktree survives a step that changes its uncommitted files, and the mini is asked to run it', async () => {
    write('a.txt', 'uncommitted\n')
    write('mine.txt', 'untracked\n')
    const { run } = await step('echo host > a.txt; rm mine.txt; echo made > made.txt')
    expect(run).toMatchObject({ exitCode: 255, hostFailed: true, stayHome: true })
    expect(run.why).toContain('uncommitted work (a.txt, mine.txt)')
    expect(readFileSync(join(worktree, 'a.txt'), 'utf8')).toBe('uncommitted\n')
    expect(readFileSync(join(worktree, 'mine.txt'), 'utf8')).toBe('untracked\n')
    expect(existsSync(join(worktree, 'made.txt'))).toBe(false)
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

  // the hard limit: macOS starts with a soft one of 0 already, and a child could raise that one again
  test('a crash of a step leaves no core file: the step cannot dump one', async () => {
    const { run } = await step('ulimit -c; ulimit -H -c')
    expect(run.output).toEqual(['0', '0'])
  }, 60_000)

  test('a stopped run ends in the box', async () => {
    const { run } = await step('echo on; sleep 30; echo after', {}, 3_000)
    expect(run).toMatchObject({ exitCode: 143, output: ['on'] })
    expect(run.phases?.stepMs).toBeLessThan(15_000)
  }, 60_000)

  test('output past what the box keeps still brings back what the run wrote', async () => {
    const { run, said } = await step('yes | head -c 70000000; echo x > made.txt')
    expect(said).toContain('the box keeps 64 MiB of output')
    expect(run.copied).toEqual(['made.txt'])
  }, 60_000)

  test('a command that is not there was still reached, as in a container of its own', async () => {
    const { run } = await step('no-such-command')
    expect(run).toMatchObject({ exitCode: 127, started: true, hostFailed: true })
  }, 60_000)

  test('a box that stops answering is a failed host, which sends the step back to the line', async () => {
    await step('true')
    const before = Date.now()
    // the agent is stopped only once this side has read its word: written to stderr after the start mark, so the mark is
    // read by then too. Stopped at once, a loaded machine stops it before it has sent the mark on
    const { run } = await step(
      `echo stopping >&2; until grep -q stopping ${join(home, 'out.log')}; do sleep 0.05; done; kill -STOP "$(cat ${join(home, 'agent.pid')})"; sleep 30`,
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
