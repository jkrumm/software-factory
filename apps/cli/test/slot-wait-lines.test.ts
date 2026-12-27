import { expect, test } from 'bun:test'
import type { Slot } from '@software-factory/contract'
import { type Io } from '../src/operation.ts'
import { acquire } from '../src/slot.ts'

/** Each poll gets the next answer: the server's reason for the wait, or `granted`. The last answer repeats. */
function server(answers: string[]) {
  let poll = 0
  return async () => {
    const answer = answers[Math.min(poll, answers.length - 1)] ?? 'granted'
    poll += 1
    if (answer === 'granted')
      return { kind: 'slot' as const, slot: { granted: true, why: null, ahead: 0, slot: 1 } as Slot }
    return { kind: 'slot' as const, slot: { granted: false, why: answer, ahead: 1, slot: null } as Slot }
  }
}

async function waitFor(answers: string[]) {
  const lines: string[] = []
  const io: Io = {
    env: {},
    out: () => undefined,
    err: (text) => void lines.push(text),
    stdin: async () => '',
    readFile: async () => '',
  }
  const result = await acquire({
    ask: server(answers),
    io,
    waitMs: 60_000,
    pollMs: 1,
    open: false,
    restartWaitMs: () => 0,
    takeLocal: () => {
      throw new Error('no outage in this test')
    },
    engage: () => undefined,
    stopped: () => false,
    offMini: false,
  })
  return { result, lines }
}

/** The lines a queued caller is told about its wait: the first and each new reason. */
const queuedLines = (lines: string[]) => lines.filter((line) => line.includes('queued for a test slot'))

test('a load figure that moves on five polls is one reason: one line', async () => {
  const { result, lines } = await waitFor([
    'load 6.1 of 8 cores',
    'load 6.4 of 8 cores',
    'load 7.0 of 8 cores',
    'load 7.2 of 8 cores',
    'load 7.9 of 8 cores',
    'granted',
  ])
  expect(result).toBe('granted')
  expect(queuedLines(lines)).toHaveLength(1)
  expect(queuedLines(lines)[0]).toContain('load 6.1 of 8 cores')
  expect(lines.some((line) => line.startsWith('factory: got a test slot after'))).toBe(true)
})

test('a reason that turns from load to memory and back prints two lines', async () => {
  const { result, lines } = await waitFor([
    'load 6 of 8 cores',
    'memory 10 GiB free',
    'load 7 of 8 cores',
    'memory 9 GiB free',
    'load 6 of 8 cores',
    'granted',
  ])
  expect(result).toBe('granted')
  const said = queuedLines(lines)
  expect(said).toHaveLength(2)
  expect(said[0]).toContain('load 6 of 8 cores')
  expect(said[1]).toContain('still queued')
  expect(said[1]).toContain('memory 10 GiB free')
})
