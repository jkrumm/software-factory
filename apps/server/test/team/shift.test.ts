import type { Effort, Tier } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { teamUses } from '../../src/app/team.ts'
import { SHIFT_CLOSE, shiftLine, teamShifts, wakePacket, type TeamShiftDeps } from '../../src/app/team-shifts.ts'
import { teamWakes } from '../../src/app/team-wakes.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import type { TerminalInfo } from '../../src/domains/leads/ports.ts'
import type { TeamStore } from '../../src/domains/team/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { nextShiftNumber } from '../../src/domains/team/wakes.ts'
import { key } from '../../src/kernel/keys.ts'
import { fakeTerminals } from '../support/member-terminals.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const MEMBER = 'queue-manager'

function world(options: { account?: string | null; log?: boolean; context?: number } = {}) {
  const store = memoryTeamStore()
  const clock = fixedClock(new Date(2026, 11, 7, 9))
  const uow: UnitOfWork<{ team: TeamStore }> = {
    run: async (work) => work({ team: store }),
    inTransaction: () => false,
  }
  const uses = teamUses({
    uow,
    clock,
    ids: sequentialIds(),
    wakesPerDay: 12,
    ...(options.context === undefined ? {} : { contextTokens: async () => options.context ?? null }),
  })
  const wakes = teamWakes({ uow, clock, wakesPerDay: 12 })
  const terminals = fakeTerminals()
  const seat: { tier: Tier; effort: Effort } = { tier: 'opus', effort: 'high' }
  const open: { account: string | null } = { account: options.account === undefined ? 'max-1' : options.account }
  const deps: TeamShiftDeps = {
    clock,
    wakes,
    log: uses.log,
    terminals,
    role: async () => ok({ ...seat }),
    home: async () => ok('/factory'),
    folder: async (member) => ok(`/members/${member}`),
    account: async (except) => ok(open.account === except ? null : open.account),
    token: (member) => `token-of-${member}`,
    idleMs: 20 * 60_000,
    uow,
    clearAboveTokens: 175_000,
  }
  const shifts = teamShifts(deps)
  const pass = async () => {
    const out = await shifts.pass(MEMBER)
    if (!out.ok) throw new Error(out.error.detail)
    return out.value
  }
  const wake = (key: string, reason: string) => wakes.enqueue({ member: MEMBER, wake: key, reason })
  const logShift = () => uses.log({ member: MEMBER, shift: undefined, endState: 'acted', line: 'done', issues: [] })
  return { store, clock, terminals, pass, wake, logShift, seat, open }
}

describe('the shift runner', () => {
  test('a busy member gets the same shift on the next pass, typed once', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    w.terminals.typeAnswers.push(ok('busy'))
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: '1' })
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    expect(w.terminals.typed).toEqual([`Shift 1. Wake: a referral. Packet: /beside/shift-1.md. ${SHIFT_CLOSE}`])
    expect(w.terminals.started).toHaveLength(1)
  })

  test('a line that cannot be typed for the idle limit closes its shift failed, and the next wake opens the next', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    w.terminals.typeAnswers.push(ok('busy'), ok('busy'), ok('busy'))
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: '1' })
    w.clock.advance(19 * 60_000)
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: '1' })
    w.clock.advance(60_000)
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
    // the packet's window reads this: a shift the server closed may never have been read
    expect(w.store.rows.find((row) => row.kind === 'shift_logged')?.payload).toMatchObject({ byServer: true })
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(w.terminals.typed).toEqual([`Shift 2. Wake: another referral. Packet: /beside/shift-2.md. ${SHIFT_CLOSE}`])
  })

  test('a line held back by a member that works on is never closed', async () => {
    const w = world({ log: true })
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.logShift()
    // the owner's own turn runs in the tab when the next shift opens: the agent is busy for hours
    const terminal = w.terminals.live.get('team-queue-manager') as TerminalInfo
    terminal.status = 'working'
    w.terminals.typeAnswers.push(...Array.from({ length: 6 }, () => ok('busy' as const)))
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: '2' })
    for (let hour = 0; hour < 5; hour++) {
      // its spinner moves: a screen that changes is output
      w.terminals.shows = `working for ${hour}h`
      w.clock.advance(60 * 60_000)
      expect(await w.pass()).toMatchObject({ did: 'waiting', shift: '2' })
    }
    terminal.status = 'idle'
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
  })

  test('an uncertain send is not typed again', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    w.terminals.typeAnswers.push(err(portError('timeout', 'uncertain: the core did not answer')))
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
  })

  test('with no open account nothing starts and no shift opens; the wake waits', async () => {
    const w = world({ account: null })
    await w.wake('referral:1', 'a referral')
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: null })
    expect(w.terminals.started).toHaveLength(0)
    expect(w.store.rows.some((row) => row.kind === 'shift_started')).toBe(false)
  })

  test('a start the adapter refuses opens no shift', async () => {
    const w = world()
    w.terminals.startError = portError('refused', 'no charter at /factory/team/queue-manager.md')
    await w.wake('referral:1', 'a referral')
    expect(await w.pass()).toEqual({
      did: 'waiting',
      shift: null,
      why: 'no charter at /factory/team/queue-manager.md',
      failed: true,
    })
    expect(w.store.rows.some((row) => row.kind === 'shift_started')).toBe(false)
  })

  test('the member starts as a member: key, tab, charter, refused tools, token, lane, role, no prompt', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    expect(w.terminals.started).toEqual([
      {
        key: 'team-queue-manager',
        cwd: `/members/${MEMBER}`,
        space: '/factory',
        prompt: '',
        tier: 'opus',
        effort: 'high',
        account: 'max-1',
        tabName: 'Queue Manager',
        member: {
          charter: '/factory/team/queue-manager.md',
          disallowedTools: ['Edit', 'Write', 'NotebookEdit'],
          token: 'token-of-queue-manager',
          usageLane: 'team-queue-manager',
          role: 'member-queue-manager',
        },
      },
    ])
  })

  test('a session gone during a shift with no account open is closed by the watchdog', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    w.terminals.live.clear()
    w.terminals.startError = portError('gone', 'the core is down')
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: '1' })
    w.clock.advance(20 * 60_000)
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
  })

  test('a working member is never closed, however long it works', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    const terminal = w.terminals.live.get('team-queue-manager') as TerminalInfo
    terminal.status = 'working'
    for (let hour = 0; hour < 5; hour++) {
      // its spinner moves: a screen that changes is output
      w.terminals.shows = `working for ${hour}h`
      w.clock.advance(60 * 60_000)
      expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    }
  })
})

describe("a standing session that began before today's owner day", () => {
  test("is closed at the next wake, and that wake starts the role table's seat", async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.logShift()
    w.seat.effort = 'medium'
    w.clock.set(new Date(2026, 11, 8, 9))
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(w.terminals.closed).toEqual(['team-queue-manager'])
    expect(w.terminals.started.map((start) => start.effort)).toEqual(['high', 'medium'])
    expect(w.store.rows.filter((row) => row.kind === 'tab_started').at(-1)?.payload).toMatchObject({ why: 'stale' })
  })

  test('from the same owner day is kept, past midnight and before the day begins at 07:00', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.logShift()
    w.clock.set(new Date(2026, 11, 8, 6, 30))
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(w.terminals.closed).toEqual([])
    expect(w.terminals.started).toHaveLength(1)
  })

  test('in a running shift is not closed, however late the day', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    const terminal = w.terminals.live.get('team-queue-manager') as TerminalInfo
    terminal.status = 'working'
    w.clock.set(new Date(2026, 11, 8, 9))
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    expect(w.terminals.closed).toEqual([])
    expect(w.terminals.started).toHaveLength(1)
  })

  test('at a wall on the only open account is kept until that account is free, then started', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.logShift()
    w.clock.set(new Date(2026, 11, 8, 8, 50))
    await w.store.append({
      key: key('wall', MEMBER, '1'),
      member: MEMBER,
      at: w.clock.now(),
      kind: 'hooked',
      payload: { hook: 'limit_stop' },
    })
    w.clock.set(new Date(2026, 11, 8, 9))
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: null })
    expect(w.terminals.closed).toEqual([])
    w.clock.set(new Date(2026, 11, 8, 9, 16))
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(w.terminals.closed).toEqual(['team-queue-manager'])
    expect(w.terminals.started).toHaveLength(2)
  })

  test('with no account open is kept, so the wake is not left with no tab', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.logShift()
    w.open.account = null
    w.clock.set(new Date(2026, 11, 8, 9))
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(w.terminals.closed).toEqual([])
    expect(w.terminals.started).toHaveLength(1)
  })

  test('over the context bound is replaced without a /clear typed into it first', async () => {
    const w = world({ context: 200_000 })
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.store.append({
      key: key('hook', MEMBER, 'transcript', '1'),
      member: MEMBER,
      at: w.clock.now(),
      kind: 'hooked',
      payload: { hook: 'turn_ended', transcriptPath: '/transcripts/queue-manager.jsonl' },
    })
    await w.logShift()
    expect(w.store.rows.find((row) => row.kind === 'shift_logged')?.payload).toMatchObject({ contextTokens: 200_000 })
    w.clock.set(new Date(2026, 11, 8, 9))
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(w.terminals.typed.filter((text) => text === '/clear')).toEqual([])
    expect(w.terminals.started).toHaveLength(2)
  })

  test('with no account open is kept and cleared, and the wake goes to it once cleared', async () => {
    const w = world({ context: 200_000 })
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.store.append({
      key: key('hook', MEMBER, 'transcript', '1'),
      member: MEMBER,
      at: w.clock.now(),
      kind: 'hooked',
      payload: { hook: 'turn_ended', transcriptPath: '/transcripts/queue-manager.jsonl' },
    })
    await w.logShift()
    w.open.account = null
    w.clock.set(new Date(2026, 11, 8, 9))
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'cleared' })
    expect(w.terminals.typed.filter((text) => text === '/clear')).toHaveLength(1)
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(w.terminals.closed).toEqual([])
    expect(w.terminals.started).toHaveLength(1)
  })

  test("with the owner's draft in its box is kept", async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.logShift()
    w.terminals.draft = true
    w.clock.set(new Date(2026, 11, 8, 9))
    await w.wake('referral:2', 'another referral')
    await w.pass()
    expect(w.terminals.closed).toEqual([])
    expect(w.terminals.started).toHaveLength(1)
  })
})

describe('the shift number', () => {
  test('counts the shifts begun and skips a number a shift took by hand', () => {
    const started = (shift: string) => ({
      key: key('shift', MEMBER, shift, 'started'),
      member: MEMBER,
      at: new Date('2026-12-07T08:00:00Z'),
      kind: 'shift_started' as const,
      payload: { shift },
    })
    expect(nextShiftNumber([], MEMBER)).toBe(1)
    expect(nextShiftNumber([started('1'), started('2')], MEMBER)).toBe(3)
    expect(nextShiftNumber([started('2')], MEMBER)).toBe(3)
    expect(nextShiftNumber([started('1'), { ...started('x'), member: 'basalt-maintainer' }], MEMBER)).toBe(2)
  })
})

describe('the shift text', () => {
  test('the packet lists the wakes as facts, and the line names the reasons and the path', () => {
    const wakes = [
      { key: 'referral:1', reason: 'a referral', kind: 'queued' as const, at: new Date('2026-12-07T08:00:00Z') },
      { key: 'owner-note:2', reason: 'an owner note', kind: 'folded' as const, at: new Date('2026-12-07T08:05:00Z') },
    ]
    expect(wakePacket({ member: MEMBER, shift: '3', wakes })).toBe(
      [
        '# Shift 3 of queue-manager',
        '',
        '## Wake',
        '',
        '- a referral (`referral:1`, queued 2026-12-07T08:00:00.000Z)',
        '- an owner note (`owner-note:2`, folded 2026-12-07T08:05:00.000Z)',
        '',
      ].join('\n'),
    )
    expect(shiftLine('3', wakes, '/p/shift-3.md')).toBe(
      `Shift 3. Wake: a referral; an owner note. Packet: /p/shift-3.md. ${SHIFT_CLOSE}`,
    )
  })
})
