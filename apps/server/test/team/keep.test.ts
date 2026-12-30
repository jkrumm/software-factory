import type { SpoolLine } from '@software-factory/contract/spool'
import { describe, expect, test } from 'bun:test'
import { memberHooks } from '../../src/app/team-hooks.ts'
import { teamUses } from '../../src/app/team.ts'
import { SHIFT_CLOSE, teamShifts } from '../../src/app/team-shifts.ts'
import { teamWakes } from '../../src/app/team-wakes.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import type { TerminalInfo } from '../../src/domains/leads/ports.ts'
import { memberOfKey } from '../../src/domains/team/keep.ts'
import type { TeamStore } from '../../src/domains/team/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { fakeTerminals } from '../support/member-terminals.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const MEMBER = 'queue-manager'
const KEY = 'team-queue-manager'
const IDLE_MS = 20 * 60_000

function world(
  member: 'queue-manager' | 'throughput-manager' = MEMBER,
  clearAboveTokensOf: { 'queue-manager'?: number } = {},
) {
  const sessionKey = `team-${member}`
  const store = memoryTeamStore()
  const clock = fixedClock(new Date(2026, 11, 7, 9))
  const uow: UnitOfWork<{ team: TeamStore }> = {
    run: async (work) => work({ team: store }),
    inTransaction: () => false,
  }
  const context = { tokens: null as number | null }
  const uses = teamUses({
    uow,
    clock,
    ids: sequentialIds(),
    wakesPerDay: 12,
    contextTokens: async () => context.tokens,
  })
  const wakes = teamWakes({ uow, clock, wakesPerDay: 12 })
  const terminals = fakeTerminals()
  const accounts = { open: ['max-1', 'max-2'] as string[] }
  const marked: string[] = []
  const shifts = teamShifts({
    clock,
    wakes,
    log: uses.log,
    terminals,
    uow,
    role: async () => ok({ tier: 'opus' as const, effort: 'high' as const }),
    home: async () => ok('/factory'),
    folder: async (member) => ok(`/members/${member}`),
    account: async (except) => ok(accounts.open.find((account) => account !== except) ?? null),
    token: () => 'token',
    clearAboveTokens: 175_000,
    clearAboveTokensOf,
    idleMs: IDLE_MS,
  })
  const hooks = memberHooks({ uow, hit: async (account) => marked.push(account) })
  const lines: SpoolLine[] = []
  const send = async (line: SpoolLine) => expect((await hooks(member, line)).ok).toBe(true)
  const hook = async (kind: 'turn_ended' | 'limit_stop') => {
    const line = {
      key: `${sessionKey}:${kind}:${lines.length + 1}`,
      session: sessionKey,
      kind,
      at: clock.now().toISOString(),
      payload: { transcriptPath: '/projects/s1.jsonl' },
    }
    lines.push(line)
    await send(line)
  }
  /** The spool read again from the start, as after a restart of the server. */
  const replay = async () => {
    for (const line of lines) await send(line)
  }
  const pass = async () => {
    const out = await shifts.pass(member)
    if (!out.ok) throw new Error(out.error.detail)
    return out.value
  }
  const wake = (key: string, reason: string) => wakes.enqueue({ member, wake: key, reason })
  const log = async (tokens: number | null) => {
    context.tokens = tokens
    await hook('turn_ended')
    await uses.log({ member, shift: undefined, endState: 'acted', line: 'done', issues: [] })
  }
  const kinds = (kind: string) => store.rows.filter((row) => row.kind === kind).map((row) => row.payload)
  const tab = () => terminals.live.get(sessionKey) as TerminalInfo
  return { store, clock, uses, terminals, accounts, marked, hook, replay, pass, wake, log, kinds, tab }
}

describe('the context bound', () => {
  test('a shift that left 190k tokens is cleared before the next wake is sent, once', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.log(190_000)
    await w.wake('referral:2', 'another')
    expect(await w.pass()).toEqual({ did: 'cleared', shift: '1' })
    expect(w.terminals.typed.at(-1)).toBe('/clear')
    expect(w.kinds('cleared')).toEqual([{ shift: '1', contextTokens: 190_000 }])
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(w.terminals.typed.filter((text) => text === '/clear')).toHaveLength(1)
  })

  test('90,000 tokens clear the Queue Manager, with a bound of its own, and not the Throughput Manager', async () => {
    for (const [member, typed] of [
      ['queue-manager', 1],
      ['throughput-manager', 0],
    ] as const) {
      const w = world(member, { 'queue-manager': 80_000 })
      await w.wake('referral:1', 'a referral')
      await w.pass()
      await w.log(90_000)
      await w.wake('referral:2', 'another')
      await w.pass()
      expect(w.terminals.typed.filter((text) => text === '/clear')).toHaveLength(typed)
    }
  })

  test('120k is not cleared, and nothing is cleared during a shift', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.log(120_000)
    expect(await w.pass()).toEqual({ did: 'idle' })
    await w.wake('referral:2', 'another')
    await w.pass()
    await w.hook('turn_ended')
    expect(await w.pass()).toEqual({ did: 'running', shift: '2' })
    expect(w.terminals.typed).not.toContain('/clear')
  })

  test('a tab that never takes the clear is replaced by a fresh one after the idle limit', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.log(190_000)
    w.terminals.typeAnswers.push(ok('busy'), ok('busy'))
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: null })
    w.clock.advance(IDLE_MS)
    expect(await w.pass()).toEqual({ did: 'idle' })
    expect(w.terminals.closed).toEqual([KEY])
  })
})

describe('a session lost or walled', () => {
  test('a session gone mid-shift starts again and is sent the same shift', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    w.terminals.live.clear()
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    expect(w.terminals.started).toHaveLength(2)
    expect(w.terminals.typed).toEqual([
      `Shift 1. Wake: a referral. Packet: /beside/shift-1.md. ${SHIFT_CLOSE}`,
      `Shift 1. Wake: a referral. Packet: /beside/shift-1.md. ${SHIFT_CLOSE}`,
    ])
  })

  test('a session that dies again and again closes the shift after three restarts', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    for (let restart = 0; restart < 3; restart++) {
      w.terminals.live.clear()
      expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    }
    w.terminals.live.clear()
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
  })

  test('the restart limit holds while the line is still untyped', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    w.terminals.live.clear()
    for (let restart = 0; restart < 3; restart++) {
      w.terminals.typeAnswers.push(ok('busy'))
      expect(await w.pass()).toMatchObject({ did: 'waiting', shift: '1' })
      w.terminals.live.clear()
    }
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
  })

  test('a limit_stop marks the account and moves the shift to the next one', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    w.clock.advance(60_000)
    await w.hook('limit_stop')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    expect(w.marked).toEqual(['max-1'])
    expect(w.terminals.closed).toEqual([KEY])
    expect(w.terminals.started.map((start) => start.account)).toEqual(['max-1', 'max-2'])
    expect(w.kinds('tab_started').at(-1)).toEqual({ account: 'max-2', why: 'wall', shift: '1' })
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
  })

  test('a replayed limit_stop marks nothing, and a lone account is taken again once its mark is read', async () => {
    const w = world()
    w.accounts.open = ['max-1']
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.hook('limit_stop')
    await w.replay()
    expect(w.marked).toEqual(['max-1'])
    w.clock.advance(15 * 60_000)
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    expect(w.terminals.started.map((start) => start.account)).toEqual(['max-1', 'max-1'])
  })

  test('with no other account open the walled tab is left as it is', async () => {
    const w = world()
    w.accounts.open = ['max-1']
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.hook('limit_stop')
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: '1' })
    expect(w.terminals.closed).toEqual([])
  })
})

describe('a hung or paused shift', () => {
  test('no hook and no screen change for 20 minutes while working: interrupted, failed, replaced', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    w.tab().status = 'working'
    await w.pass()
    w.clock.advance(IDLE_MS - 60_000)
    // a hook is a sign of life
    await w.hook('turn_ended')
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    w.clock.advance(IDLE_MS)
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
    expect(w.terminals.interrupted).toEqual(['t1'])
    expect(w.tab().address).toBe('t2')
    expect(w.kinds('tab_started').at(-1)).toEqual({ account: 'max-1', why: 'hung' })
  })

  test('pause all ends the running shift on the next pass and starts nothing', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    w.tab().status = 'working'
    await w.uses.pause({ member: 'owner', target: 'all', reason: 'a drill', by: 'owner' })
    w.clock.advance(30_000)
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
    expect(w.terminals.interrupted).toEqual(['t1'])
    expect(w.kinds('shift_logged')).toMatchObject([{ endState: 'failed', line: expect.stringContaining('a drill') }])
    w.terminals.live.clear()
    expect(await w.pass()).toEqual({ did: 'idle' })
    expect(w.terminals.started).toHaveLength(1)
  })

  test('a turn that goes on after the stop key takes its tab with it', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    w.terminals.interruptAnswer = 'still_working'
    await w.uses.pause({ member: 'owner', target: MEMBER, reason: 'a drill', by: 'owner' })
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
    expect(w.terminals.closed).toEqual([KEY])
  })
})

describe('whose hook line it is', () => {
  test('only a member key names a member', () => {
    expect(memberOfKey(KEY)).toBe(MEMBER)
    expect(memberOfKey('team-nobody')).toBeNull()
    expect(memberOfKey('lead-1-1')).toBeNull()
  })
})
