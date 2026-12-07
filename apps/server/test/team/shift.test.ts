import { describe, expect, test } from 'bun:test'
import { teamUses } from '../../src/app/team.ts'
import { shiftLine, teamShifts, wakePacket, type TeamShiftDeps } from '../../src/app/team-shifts.ts'
import { teamWakes } from '../../src/app/team-wakes.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import type { StartTerminal, TerminalInfo } from '../../src/domains/leads/ports.ts'
import type { TeamStore } from '../../src/domains/team/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { err, ok, portError, type PortError, type Result } from '../../src/kernel/result.ts'
import { nextShiftNumber } from '../../src/domains/team/wakes.ts'
import { key } from '../../src/kernel/keys.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const MEMBER = 'queue-manager'

const info = (address: string): TerminalInfo => ({
  address,
  live: true,
  agent: true,
  reported: true,
  status: 'idle',
  turn: 0,
  exitCode: null,
  tab: 'tb-1',
  tabName: 'Queue Manager',
  space: 'sp-1',
})

/** herdr-core as the runner sees it: one terminal per key, typing answers scripted per call. */
function fakeTerminals() {
  const fake = {
    live: new Map<string, TerminalInfo>(),
    started: [] as StartTerminal[],
    typed: [] as string[],
    typeAnswers: [] as Result<'typed' | 'busy'>[],
    startError: null as PortError | null,
    find: async (key: string) => ok(fake.live.has(key) ? [fake.live.get(key) as TerminalInfo] : []),
    start: async (input: StartTerminal) => {
      if (fake.startError) return err(fake.startError)
      fake.started.push(input)
      const made = info(`t${fake.started.length}`)
      fake.live.set(input.key, made)
      return ok(made)
    },
    type: async (input: { terminal: string; text: string }) => {
      const answer = fake.typeAnswers.shift() ?? ok('typed' as const)
      if (answer.ok && answer.value === 'typed') fake.typed.push(input.text)
      return answer
    },
    put: async (input: { name: string }) => ok(`/beside/${input.name}`),
    nameTab: async () => {},
  }
  return fake
}

function world(options: { account?: string | null; log?: boolean } = {}) {
  const store = memoryTeamStore()
  const clock = fixedClock(new Date(2026, 11, 7, 9))
  const uow: UnitOfWork<{ team: TeamStore }> = {
    run: async (work) => work({ team: store }),
    inTransaction: () => false,
  }
  const uses = teamUses({ uow, clock, ids: sequentialIds(), wakesPerDay: 12 })
  const wakes = teamWakes({ uow, clock, wakesPerDay: 12 })
  const terminals = fakeTerminals()
  const deps: TeamShiftDeps = {
    clock,
    wakes,
    log: uses.log,
    terminals,
    role: async () => ok({ tier: 'opus', effort: 'high' }),
    home: async () => ok('/factory'),
    account: async () => ok(options.account === undefined ? 'max-1' : options.account),
    token: (member) => `token-of-${member}`,
    idleMs: 20 * 60_000,
  }
  const shifts = teamShifts(deps)
  const pass = async () => {
    const out = await shifts.pass(MEMBER)
    if (!out.ok) throw new Error(out.error.detail)
    return out.value
  }
  const wake = (key: string, reason: string) => wakes.enqueue({ member: MEMBER, wake: key, reason })
  const logShift = () => uses.log({ member: MEMBER, shift: undefined, endState: 'acted', line: 'done', issues: [] })
  return { store, clock, terminals, pass, wake, logShift }
}

describe('the shift runner', () => {
  test('a busy member gets the same shift on the next pass, typed once', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    w.terminals.typeAnswers.push(ok('busy'))
    expect(await w.pass()).toMatchObject({ did: 'waiting', shift: '1' })
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    expect(w.terminals.typed).toEqual(['Shift 1. Wake: a referral. Packet: /beside/shift-1.md.'])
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
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(w.terminals.typed).toEqual(['Shift 2. Wake: another referral. Packet: /beside/shift-2.md.'])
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
        cwd: '/factory',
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

  test('a session gone during a shift counts as no output: the watchdog closes the shift', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    w.terminals.live.clear()
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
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
      w.clock.advance(60 * 60_000)
      expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    }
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
      'Shift 3. Wake: a referral; an owner note. Packet: /p/shift-3.md.',
    )
  })
})
