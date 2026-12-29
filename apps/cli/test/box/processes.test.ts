import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { endProcesses, RUN_MARK } from '../../src/box/processes.ts'

/** A made-up `/proc` over real processes: the window in which Linux reads `environ` empty cannot be hit on demand. */

const made: (() => void)[] = []
afterEach(() => {
  for (const undo of made.splice(0)) undo()
})

const stray = (): Bun.Subprocess => {
  const child = Bun.spawn(['sleep', '30'], { detached: true })
  made.push(() => child.kill('SIGKILL'))
  return child
}

/** A group nobody is in: that of a process that has ended. */
const emptyGroup = async (): Promise<number> => {
  const child = Bun.spawn(['true'], { detached: true })
  await child.exited
  return child.pid
}

const fakeProc = (pid: number, state: string, vsize: number): { proc: string; environ: string } => {
  const proc = mkdtempSync(join(tmpdir(), 'proc-'))
  made.push(() => rmSync(proc, { recursive: true, force: true }))
  mkdirSync(join(proc, String(pid)))
  const environ = join(proc, String(pid), 'environ')
  writeFileSync(environ, '')
  writeFileSync(join(proc, String(pid), 'stat'), `${pid} (a (b) c) ${state} ${'0 '.repeat(19)}${vsize} 0\n`)
  return { proc, environ }
}

test('a stray that is inside execve during the cancel is ended', async () => {
  const child = stray()
  const { proc, environ } = fakeProc(child.pid, 'R', 4096)
  setTimeout(() => writeFileSync(environ, `A=1\0${RUN_MARK}=run\0`), 120)
  await endProcesses({ mark: 'run', group: await emptyGroup(), graceMs: 2_000, proc })
  await child.exited
  expect(child.signalCode).toBe('SIGTERM')
})

test('a process that has no environment is left alone, and waited for only so long', async () => {
  const child = stray()
  const { proc } = fakeProc(child.pid, 'S', 4096)
  const from = Date.now()
  await endProcesses({ mark: 'run', group: await emptyGroup(), graceMs: 10_000, proc })
  expect(Date.now() - from).toBeLessThan(5_000)
  expect(child.killed).toBe(false)
})

test('a zombie or a kernel thread is not waited for', async () => {
  const group = await emptyGroup()
  for (const [state, vsize] of [
    ['Z', 4096],
    ['S', 0],
  ] as const) {
    const { proc } = fakeProc(1, state, vsize)
    const from = Date.now()
    await endProcesses({ mark: 'run', group, graceMs: 10_000, proc })
    expect(Date.now() - from).toBeLessThan(400)
  }
})
