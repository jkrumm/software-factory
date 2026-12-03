import { expect, test } from 'bun:test'
import { stopCommand } from '../src/slot.ts'

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A shell whose background perl moves into a process group of its own, then waits; the perl's pid is the first line. */
async function commandWithGrandchild() {
  const proc = Bun.spawn(['sh', '-c', "perl -e 'setpgrp(0,0); sleep 300' & echo $!; wait"], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    detached: true,
  })
  const reader = proc.stdout.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes('\n')) {
    const { value, done } = await reader.read()
    if (done) break
    text += decoder.decode(value)
  }
  reader.releaseLock()
  return { proc, grandchild: Number(text.trim()) }
}

test('a failed process listing is said, and the command group is still stopped', async () => {
  const proc = Bun.spawn(['sleep', '300'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', detached: true })
  const warnings: string[] = []
  const survivors = await stopCommand(proc, {
    graceMs: 2_000,
    warn: (line) => warnings.push(line),
    list: async () => null,
  })
  expect(warnings).toHaveLength(1)
  expect(survivors).toEqual([])
  await proc.exited
  expect(proc.signalCode).toBe('SIGTERM')
})

test('a process that left the command group is ended with the command past its limit', async () => {
  const { proc, grandchild } = await commandWithGrandchild()
  expect(alive(grandchild)).toBe(true)
  const warnings: string[] = []
  const survivors = await stopCommand(proc, { graceMs: 2_000, warn: (line) => warnings.push(line) })
  expect(warnings).toEqual([])
  expect(survivors).toEqual([])
  expect(alive(grandchild)).toBe(false)
})
