import { describe, expect, test } from 'bun:test'
import { SHIFTS_LOOP, shiftsLoop } from '../../src/app/loops/shifts.ts'
import type { ShiftPass } from '../../src/app/team-shifts.ts'
import type { MemberName } from '../../src/kernel/events.ts'
import { ok, type PortError, type Result } from '../../src/kernel/result.ts'

describe('the shifts loop', () => {
  test('a wait for the member is a warning, a session that could not be started an error', async () => {
    const problems: unknown[] = []
    const loop = shiftsLoop(
      { intervalMs: 10_000, said: (_, said) => problems.push(...said) },
      {
        members: ['queue-manager', 'basalt-maintainer'],
        pass: async (member) =>
          ok<ShiftPass>(
            member === 'queue-manager'
              ? { did: 'waiting', shift: '1', why: 'not at its prompt' }
              : { did: 'waiting', shift: null, why: 'no charter', failed: true },
          ),
      },
    )
    await loop.run()
    expect(problems).toEqual([
      { level: 'warn', code: 'shift_waiting', line: 'queue-manager waits: not at its prompt' },
      { level: 'error', code: 'shift_session', line: 'basalt-maintainer waits: no charter' },
    ])
  })

  test('its declaration lets the next beat start beside a held one', () => {
    expect(SHIFTS_LOOP.maxPasses).toBeGreaterThan(1)
  })

  test('a member held in its pass is not run twice and does not delay the other', async () => {
    const ran: MemberName[] = []
    const held = Promise.withResolvers<Result<ShiftPass, PortError>>()
    const loop = shiftsLoop(
      { intervalMs: 10_000, said: () => {} },
      {
        members: ['queue-manager', 'basalt-maintainer'],
        pass: (member) => {
          ran.push(member)
          return member === 'queue-manager' ? held.promise : Promise.resolve(ok<ShiftPass>({ did: 'idle' }))
        },
      },
    )

    const first = loop.run()
    await Bun.sleep(0)
    const second = await loop.run()
    expect(second).toEqual(ok('basalt-maintainer idle'))
    expect(ran).toEqual(['queue-manager', 'basalt-maintainer', 'basalt-maintainer'])

    held.resolve(ok({ did: 'sent', shift: '1', terminal: 't1' }))
    expect(await first).toEqual(ok('queue-manager sent 1, basalt-maintainer idle'))
    await loop.run()
    expect(ran.filter((member) => member === 'queue-manager')).toHaveLength(2)
  })
})
