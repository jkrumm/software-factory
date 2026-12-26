import { describe, expect, test } from 'bun:test'
import { sessionScreen } from '../../src/app/lead-live.ts'
import type { TerminalInfo } from '../../src/domains/leads/ports.ts'
import { ok } from '../../src/kernel/result.ts'

type Deps = Parameters<typeof sessionScreen>[0]

/** Lead 7 has one attempt and chat 3 exists; `terminals` is what herdr-core lists for the asked key. */
function deps(terminals: Pick<TerminalInfo, 'address' | 'live'>[], screen = ''): Deps {
  const run = (stores: unknown) => ({ run: async (use: (s: unknown) => unknown) => use(stores) })
  return {
    uow: run({
      leads: { attempt: async (_issue: string, attempt: number) => (attempt === 1 ? {} : null) },
    }),
    threadUow: run({ threads: { thread: async (n: number) => (n === 3 ? {} : null) } }),
    terminals: { find: async () => ok(terminals), screen: async () => ok(screen) },
    clock: { now: () => new Date('2026-12-26T12:00:00Z') },
  } as unknown as Deps
}

const read = async (session: string, from: Deps) => {
  const got = await sessionScreen(from, session)
  if (!got.ok) throw new Error(got.error.detail)
  return got.value
}

describe('sessionScreen', () => {
  test('a session the factory never had is unknown', async () => {
    const from = deps([{ address: 't1', live: true }])
    for (const session of ['lead-7-2', 'thread-4', 'team-queue', '../x'])
      expect((await read(session, from)).kind).toBe('unknown')
  })

  test('a known one with no live terminal has ended', async () => {
    expect((await read('thread-3', deps([{ address: 't1', live: false }]))).kind).toBe('ended')
  })

  test('the last part of the screen is handed out, without its secrets', async () => {
    // built here, so the public scan reads no token in this file
    const token = 'k9Qz'.repeat(8)
    const screen = `${'x'.repeat(30_000)}\nAuthorization: Bearer ${token}`
    const shown = await read('thread-3', deps([{ address: 't1', live: true }], screen))
    if (shown.kind !== 'shown') throw new Error(shown.kind)
    expect(shown.text.length).toBeLessThanOrEqual(20_000)
    expect(shown.text).not.toContain(token)
  })
})
