import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CannotExecute, EXIT_STOPPED, EXIT_TIMEOUT, gitIn, GitTimeout, runProcess } from '../src/adapters/process.ts'

/** A killed process that nobody has reaped yet is a zombie: signal 0 still reaches it, but it has ended. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z'
  } catch {
    return true
  }
}

test('stdout comes back, stderr only when asked for', async () => {
  const cmd = ['sh', '-c', 'echo out; echo err >&2; exit 3']
  expect(await runProcess(cmd, 5_000)).toMatchObject({ exitCode: 3, stdout: 'out\n', stderr: '', timedOut: false })
  expect(await runProcess(cmd, 5_000, { stderr: 'capture' })).toMatchObject({ stdout: 'out\n', stderr: 'err\n' })
})

test('input reaches stdin and cwd is the working directory', async () => {
  expect((await runProcess(['cat'], 5_000, { input: 'hello' })).stdout).toBe('hello')
  expect((await runProcess(['pwd'], 5_000, { cwd: '/' })).stdout).toBe('/\n')
})

test('a program past its time limit is killed: EXIT_TIMEOUT and timedOut', async () => {
  const done = await runProcess(['sleep', '30'], 100)
  expect(done).toMatchObject({ exitCode: EXIT_TIMEOUT, timedOut: true, stdout: '' })
})

test('a program that cannot start throws CannotExecute', async () => {
  expect(await runProcess(['/no/such/binary'], 1_000).catch((error: unknown) => error)).toBeInstanceOf(CannotExecute)
})

test("the caller's signal stops it with EXIT_STOPPED, and an aborted signal never starts it", async () => {
  const controller = new AbortController()
  const pending = runProcess(['sleep', '30'], 30_000, { group: true, signal: controller.signal })
  controller.abort()
  expect(await pending).toMatchObject({ exitCode: EXIT_STOPPED, timedOut: true })
  expect(await runProcess(['sleep', '30'], 30_000, { signal: controller.signal })).toMatchObject({
    exitCode: EXIT_STOPPED,
  })
})

test('a group kill reaches what the program started', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'process-test-'))
  try {
    const pidFile = join(dir, 'pid')
    const controller = new AbortController()
    const pending = runProcess(
      ['sh', '-c', `sleep 30 & echo $! > "${pidFile}.tmp"; mv "${pidFile}.tmp" "${pidFile}"; wait`],
      30_000,
      {
        group: true,
        signal: controller.signal,
      },
    )
    try {
      for (let waited = 0; !existsSync(pidFile) && waited < 5_000; waited += 20) await Bun.sleep(20)
      expect(existsSync(pidFile)).toBe(true)
      const pid = readFileSync(pidFile, 'utf8').trim()
      expect(pid).toMatch(/^[1-9]\d*$/)
      const grandchild = Number(pid)
      controller.abort()
      expect(await pending).toMatchObject({ exitCode: EXIT_STOPPED })
      for (let waited = 0; alive(grandchild) && waited < 5_000; waited += 20) await Bun.sleep(20)
      expect(alive(grandchild)).toBe(false)
    } finally {
      controller.abort()
      await pending
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('git in a repo throws GitTimeout when the limit is hit and returns the exit code otherwise', async () => {
  const slow = (async () => ({ exitCode: EXIT_TIMEOUT, stdout: '' })) as never
  expect(await gitIn('/', ['status'], { run: slow }).catch((error: unknown) => error)).toBeInstanceOf(GitTimeout)
  const done = await gitIn('/', ['rev-parse', '--is-inside-work-tree'], { timeoutMs: 5_000 })
  expect(typeof done.exitCode).toBe('number')
})

test('a stop with a grace asks first, so a program ends the process group it started itself', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'process-test-'))
  try {
    const pidFile = join(dir, 'pid')
    // like `factory slot run`: its command leads a group of its own, which no kill of the caller's group reaches
    const script = `
      const child = Bun.spawn(['sleep', '30'], { detached: true })
      process.on('SIGTERM', () => process.kill(-child.pid, 'SIGTERM'))
      await Bun.write(${JSON.stringify(pidFile)}, String(child.pid))
      await child.exited
    `
    const controller = new AbortController()
    const pending = runProcess([process.execPath, '-e', script], 30_000, {
      group: true,
      signal: controller.signal,
      stopGraceMs: 10_000,
    })
    while (!existsSync(pidFile) || !readFileSync(pidFile, 'utf8')) await Bun.sleep(10)
    const nested = Number(readFileSync(pidFile, 'utf8'))
    controller.abort()
    expect(await pending).toMatchObject({ exitCode: EXIT_STOPPED })
    expect(() => process.kill(nested, 0)).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 20_000)

test('a program that ignores the stop is killed when its grace is over', async () => {
  const controller = new AbortController()
  const pending = runProcess(['sh', '-c', "trap '' TERM; sleep 30"], 30_000, {
    group: true,
    signal: controller.signal,
    stopGraceMs: 200,
  })
  await Bun.sleep(100)
  const started = Date.now()
  controller.abort()
  expect(await pending).toMatchObject({ exitCode: EXIT_STOPPED })
  expect(Date.now() - started).toBeLessThan(5_000)
})

test('a git command the stop ends is asked first, so it can clean up after itself', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'process-test-'))
  try {
    // stands for git: it holds a lock file while it runs and removes it when asked to end
    const git = join(dir, 'git')
    const lock = join(dir, 'lock')
    writeFileSync(git, `#!/bin/sh\ntrap 'rm -f ${lock}; exit 143' TERM\n: > ${lock}\nwhile :; do sleep 0.05; done\n`)
    chmodSync(git, 0o755)
    const controller = new AbortController()
    const pending = gitIn(dir, ['fetch'], { git, signal: controller.signal })
    while (!existsSync(lock)) await Bun.sleep(10)
    controller.abort()
    expect(await pending).toMatchObject({ exitCode: EXIT_STOPPED })
    expect(existsSync(lock)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 20_000)
