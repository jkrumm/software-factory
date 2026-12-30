import { describe, expect, test } from 'bun:test'
import { teamShifts } from '../../../apps/server/src/app/team-shifts.ts'
import { teamWakes } from '../../../apps/server/src/app/team-wakes.ts'
import { teamUses } from '../../../apps/server/src/app/team.ts'
import type { UnitOfWork } from '../../../apps/server/src/app/unit-of-work.ts'
import type { TeamStore } from '../../../apps/server/src/domains/team/ports.ts'
import { pausedBy, pauseState } from '../../../apps/server/src/domains/team/record.ts'
import { parseTeamConfig } from '../../../apps/server/src/domains/team/wakes.ts'
import { fixedClock, localDay, weekStart } from '../../../apps/server/src/kernel/clock.ts'
import { sequentialIds } from '../../../apps/server/src/kernel/ids.ts'
import type { MemberName } from '../../../apps/server/src/kernel/events.ts'
import { ok } from '../../../apps/server/src/kernel/result.ts'
import { fakeTerminals } from '../../../apps/server/test/support/member-terminals.ts'
import { memoryTeamStore } from '../../../apps/server/test/support/team-memory-store.ts'

/**
 * The day allowance (row tm-bm-spread-week), the Basalt Maintainer's first week replayed at the limits it ran under ($10 a
 * week, $2 a day; the rest from the shipped `config/team.json`): $3.62 on Monday, $4.40 on Tuesday, then the rest.
 */

const MEMBER = 'basalt-maintainer'
const config = {
  ...parseTeamConfig(await Bun.file(new URL('../../../config/team.json', import.meta.url)).text()),
  weeklyBudgetUsd: { [MEMBER]: 10 },
  dailyBudgetUsd: { [MEMBER]: 2 },
}
/** Host-local; 2026-12-07 is a Monday. */
const local = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute)

function world(member: MemberName = MEMBER) {
  const store = memoryTeamStore()
  const clock = fixedClock(local(7, 7))
  const uow: UnitOfWork<{ team: TeamStore }> = {
    run: async (work) => work({ team: store }),
    inTransaction: () => false,
  }
  const spent: { at: Date; cost: number }[] = []
  const wakes = teamWakes({
    uow,
    clock,
    wakesPerDay: config.wakesPerDay,
    budget: {
      weeklyUsd: config.weeklyBudgetUsd,
      dailyUsd: config.dailyBudgetUsd,
      spend: async (_, now) => {
        const sum = (keep: (at: Date) => boolean) => spent.reduce((n, s) => n + (keep(s.at) ? s.cost : 0), 0)
        return { today: sum((at) => localDay(at) === localDay(now)), week: sum((at) => at >= weekStart(now)) }
      },
    },
  })
  const uses = teamUses({ uow, clock, ids: sequentialIds(), wakesPerDay: config.wakesPerDay })
  const terminals = fakeTerminals()
  const shifts = teamShifts({
    clock,
    wakes,
    log: uses.log,
    terminals,
    uow,
    clearAboveTokens: config.clearAboveTokens,
    role: async () => ok({ tier: 'sonnet', effort: 'high' }),
    home: async () => ok('/factory'),
    folder: async () => ok('/member'),
    account: async () => ok('max-1'),
    token: () => 'token',
  })
  let sent = 0
  return {
    store,
    clock,
    terminals,
    spend: (cost: number) => spent.push({ at: clock.now(), cost }),
    wake: async () => {
      const out = await wakes.enqueue({ member, wake: `w${++sent}`, reason: 'a library release' })
      if (!out.ok) throw new Error(out.error.detail)
      return out.value
    },
    pass: async () => {
      const out = await shifts.pass(member)
      if (!out.ok) throw new Error(out.error.detail)
      return out.value.did
    },
    close: (shift: string) => uses.log({ member, shift, endState: 'acted', line: 'done', issues: [] }),
    pause: () => pausedBy(pauseState(store.rows, clock.now()), member),
    kinds: () => store.rows.map((row) => row.kind).filter((kind) => /parked|warned/.test(kind)),
    failed: () => store.rows.filter((row) => row.kind === 'shift_logged' && row.payload.endState === 'failed'),
  }
}

describe('the day allowance', () => {
  test('the first day parks to 07:00, the second day starts a shift', async () => {
    const w = world()
    await w.wake()
    expect(await w.pass()).toBe('sent')

    // past the allowance while the shift runs: it is not cut, and nothing is parked yet
    w.spend(3.62)
    w.clock.advance(5 * 60_000)
    expect(await w.pass()).toBe('running')
    expect(await w.wake()).toBe('folded')
    expect(w.kinds()).toEqual([])

    await w.close('1')
    // the folded wake is pending, and the next pass parks the member instead of opening a shift on it
    w.clock.advance(1_000)
    expect(await w.pass()).toBe('idle')
    expect(await w.pass()).toBe('closed')
    expect(w.kinds()).toEqual(['day_parked'])
    expect(w.pause()).toMatchObject({
      by: 'budget',
      reason: 'day allowance spent: 3.62 of 2 list dollars; parked until Tue 8 Dec, 07:00',
    })
    w.clock.set(local(8, 6, 59))
    expect(await w.wake()).toBe('refused')
    expect(w.failed()).toEqual([])

    w.clock.set(local(8, 7))
    expect(w.pause()).toBeNull()
    expect(await w.wake()).toBe('queued')
    expect(await w.pass()).toBe('sent')
    expect(w.terminals.typed.at(-1)).toStartWith('Shift 2.')
  })

  test('a week at the cap still parks to Monday', async () => {
    const w = world()
    w.spend(3.62)
    expect(await w.wake()).toBe('refused')
    w.clock.set(local(8, 7))
    w.spend(4.4)
    expect(await w.wake()).toBe('refused')
    w.clock.set(local(9, 7))
    w.spend(2.42)
    expect(await w.wake()).toBe('refused')
    expect(w.kinds()).toEqual(['day_parked', 'budget_warned', 'day_parked', 'budget_parked', 'day_parked'])
    expect(w.pause()?.reason).toBe('weekly budget spent: 10.44 of 10 list dollars; parked until Mon 14 Dec, 00:00')
    w.clock.set(local(13, 23))
    expect(await w.wake()).toBe('refused')
    w.clock.set(local(14, 7))
    expect(await w.wake()).toBe('queued')
  })

  test('the Queue Manager has no day allowance', async () => {
    const w = world('queue-manager')
    w.spend(20)
    expect(await w.wake()).toBe('queued')
    expect(await w.pass()).toBe('sent')
    expect(w.kinds()).toEqual([])
  })
})
