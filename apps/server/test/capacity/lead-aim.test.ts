import { describe, expect, test } from 'bun:test'
import {
  type AdmissionInputs,
  aimRefusal,
  checkAdmission,
  type TestLine,
} from '../../src/domains/capacity/admission.ts'
import { freeMibOf, headroomMib } from '../../src/domains/capacity/costs.ts'
import { slotAimPass } from '../../src/app/capacity-aim.ts'
import { startWorld, value } from '../planning/support.ts'
import {
  aimStep,
  LEAD_AIM_STEP_MS,
  LEAD_MEMORY_QUIET_MS,
  type LeadAim,
  type LeadAimSignals,
  leadAimStep,
  memoryTrouble,
} from '../../src/domains/capacity/slot-aim.ts'

const AT = new Date('2026-11-18T11:48:00Z')
const at = (min: number) => new Date(AT.getTime() + min * 60_000)
const RAM_MIB = 32_768

describe('the free memory of a host sample', () => {
  const sample = { at: AT, memoryUsedPct: 77.1, kernelFreePct: 57 }

  test('the kernel figure is taken when the sample has it', () => {
    expect(freeMibOf(sample, RAM_MIB, at(1))).toBe(Math.round(RAM_MIB * 0.57))
  })

  test('the factory sum stays the fallback, and an unread host or a stale sample is unknown', () => {
    expect(freeMibOf({ ...sample, kernelFreePct: null }, RAM_MIB, at(1))).toBe(Math.round(RAM_MIB * (1 - 0.771)))
    expect(freeMibOf({ at: AT, memoryUsedPct: 77.1 }, RAM_MIB, at(1))).toBe(Math.round(RAM_MIB * (1 - 0.771)))
    expect(freeMibOf({ at: AT, memoryUsedPct: null, kernelFreePct: null }, RAM_MIB, at(1))).toBeNull()
    expect(freeMibOf(sample, RAM_MIB, at(6))).toBeNull()
    expect(freeMibOf(sample, null, at(1))).toBeNull()
    expect(freeMibOf(null, RAM_MIB, at(1))).toBeNull()
  })

  test('the headroom is a share of RAM with a floor', () => {
    expect(headroomMib(RAM_MIB)).toBe(2_621)
    expect(headroomMib(8_192)).toBe(2_048)
    expect(headroomMib(null)).toBe(2_048)
  })
})

const reading = {
  account: 'a',
  readAt: AT,
  sampledAt: AT,
  enabled: true,
  authOk: true,
  fiveHourUsed: 10,
  weeklyUsed: 20,
  fiveHourResetsAt: at(60),
  weeklyResetsAt: at(3 * 24 * 60),
  exhaustedUntil: null,
  open: true,
  position: 1,
  reason: 'home',
  closedWhy: null,
  opensAt: null,
  wallResetAt: null,
}
/** A line the admission lets by, and one it does not: more steps wait than run, for longer than a step takes. */
const SHORT_LINE: TestLine = { waiters: 0, holders: 2, medianWaitMs: 0, stepMs: 120_000 }
const LONG_LINE: TestLine = { waiters: 9, holders: 2, medianWaitMs: 600_000, stepMs: 120_000 }

const verdict = (over: Partial<AdmissionInputs>) =>
  checkAdmission({
    now: AT,
    tests: SHORT_LINE,
    state: 'run',
    leads: 40,
    holders: [],
    owed: [],
    candidate: { issue: 'issue_1' as never, urgent: false, since: null },
    lane: null,
    load: 4.3,
    loadCeiling: 36,
    memory: { swapoutMbPer300s: 0, swapUsedPct: 3.5 },
    memoryCeilings: { swapoutMbPer300s: 2048, swapUsedPct: 75 },
    accounts: [reading],
    loaded: new Set(),
    leadsByAccount: new Map(),
    ...over,
  } satisfies AdmissionInputs)

describe('the lead aim in admission', () => {
  test('as many leads as the aim allows run: no more, said in words', () => {
    const refused = verdict({ leadAim: { target: 18, running: 18 } })
    if (refused.admit) throw new Error('expected a refusal')
    expect(refused.refusal.kind).toBe('aim')
    expect(refused.refusal.message).toContain('the host takes 18 leads by its test line, load and memory')
  })

  test('with neither signal read the aim admits nothing beyond what runs: it fails closed', () => {
    const refused = verdict({ leadAim: { target: 40, running: 18 }, tests: null, loadTrip: null })
    if (refused.admit) throw new Error('expected a refusal')
    expect(refused.refusal.kind).toBe('aim')
    expect(refused.refusal.message).toContain('neither the test line nor the load is read')
    expect(aimRefusal({ target: 40, running: 18 }, false)).toContain('no lead beyond the 18 running')
  })

  test('a fix passes a full count under a long line, and waits only with neither signal read', () => {
    const candidate = { issue: 'issue_1' as never, urgent: true, since: null }
    const full = { target: 17, running: 18 }
    expect(verdict({ candidate, leadAim: full, tests: LONG_LINE }).admit).toBe(true)
    expect(verdict({ candidate, leadAim: full, tests: null, loadTrip: null }).admit).toBe(false)
  })

  test('one signal read is enough for the count to gate', () => {
    const leadAim = { target: 40, running: 18 }
    expect(verdict({ leadAim, tests: null, loadTrip: { tripped: false } }).admit).toBe(true)
    expect(verdict({ leadAim, loadTrip: null }).admit).toBe(true)
  })
})

describe('the lead aim', () => {
  const signals = (over: Partial<LeadAimSignals> = {}): LeadAimSignals => ({
    at: AT,
    tests: SHORT_LINE,
    loadTrip: { tripped: false },
    loadCeiling: 36,
    running: 18,
    waiting: 24,
    ...over,
  })
  const clear = (target: number, minutes = 2): LeadAim => ({ target, since: at(-minutes) })
  const TRIPPED = { tripped: true as const, loads: [50, 41, 40, 39, 38] }
  /** The count after the minutes in turn, from a count whose signals have long been clear. */
  const after = (target: number, minutes: Partial<LeadAimSignals>[]) =>
    minutes.reduce<LeadAim>(
      (state, over, i) => leadAimStep(state, signals({ at: at(i), ...over })).state,
      clear(target),
    )

  test('the first minute seeds the count at the leads running, never above what the host was taking', () => {
    expect(leadAimStep(null, signals()).state).toEqual({ target: 18, since: AT })
  })

  test('one lead more after two clear minutes when the count binds and a lead waits for it, and the clear time restarts', () => {
    const step = leadAimStep(clear(18), signals())
    expect(step.state).toEqual({ target: 19, since: AT })
    expect(LEAD_AIM_STEP_MS).toBe(120_000)
    // 19 now allowed, 18 run: not binding, nothing more is added until the 19th runs
    expect(leadAimStep({ target: 19, since: at(-3) }, signals({ running: 18 })).state.target).toBe(19)
    expect(leadAimStep({ target: 19, since: at(-3) }, signals({ running: 19 })).state.target).toBe(20)
  })

  test('one clear minute or nobody waiting for the aim adds nothing', () => {
    expect(leadAimStep(clear(18, 1), signals()).state.target).toBe(18)
    expect(leadAimStep(clear(18), signals({ waiting: 0 })).state.target).toBe(18)
  })

  test('a level 2 on which the slot aim loses a slot steps the stored lead count down and keeps the episode', async () => {
    const world = await startWorld()
    try {
      await world.reset()
      await world.db.sql`DELETE FROM factory.slot_aim`
      await world.db.sql`DELETE FROM factory.host_samples`
      await world.db.sql`
        INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at, lead_target, lead_since)
        VALUES (1, 4, NULL, ${AT}, 18, ${at(-1)})`
      // swap stays flat and the swapouts under the ceiling
      const sample = (minute: number) => world.db.sql`
        INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
        VALUES (${at(minute)}, 4, 1000, 900, 300, 0, 2)`
      for (let minute = -5; minute < 0; minute++) await sample(minute)
      for (let minute = 0; minute < 3; minute++) {
        await sample(minute)
        world.clock.set(at(minute))
        const ran = value(await slotAimPass({ ...world.deps, slots: 4, loadCeiling: 36, swapoutCeilingMb: 2048 }))
        // the slot aim takes one slot off in the episode, then holds
        expect(ran).toContain(
          minute === 0
            ? 'slot aim 4 to 3: pressure level 2 with swap steady: one slot fewer'
            : 'pressure level 2 again within 5 minutes',
        )
        const [row] = await world.db.sql`
          SELECT lead_target, lead_episode_began, lead_episode_last FROM factory.slot_aim WHERE id = 1`
        // no lead runs in the scratch world: the first minute steps to one, the later ones cut nothing more
        expect(row).toMatchObject({ lead_target: 1, lead_episode_began: 0, lead_episode_last: at(0) })
      }
    } finally {
      await world.stop()
    }
  })

  test('swap that is growing in the minute samples steps the stored lead count down', async () => {
    const world = await startWorld()
    try {
      await world.reset()
      await world.db.sql`DELETE FROM factory.slot_aim`
      await world.db.sql`DELETE FROM factory.host_samples`
      await world.db.sql`
        INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at, lead_target, lead_since)
        VALUES (1, 4, NULL, ${AT}, 18, ${at(-1)})`
      const sample = (minute: number, swap: number) => world.db.sql`
        INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
        VALUES (${at(minute)}, 4, 1000, 900, ${swap}, 0, 1)`
      for (let minute = -5; minute < 0; minute++) await sample(minute, 300)
      await sample(0, 400)
      world.clock.set(at(0))
      const ran = value(await slotAimPass({ ...world.deps, slots: 2, loadCeiling: 36, swapoutCeilingMb: 2048 }))
      expect(ran).toContain('swap growing')
      const [row] = await world.db.sql`SELECT lead_target FROM factory.slot_aim WHERE id = 1`
      // no lead runs in the scratch world, so one less than running is the floor
      expect(row?.lead_target).toBe(1)
    } finally {
      await world.stop()
    }
  })

  test('memory trouble is words of its own, and counts only as a sustained sign', () => {
    expect(memoryTrouble(undefined)).toBeNull()
    expect(memoryTrouble({ pressureLevel: 2, swapGrowing: false, swapouts: false })).toBeNull()
    expect(memoryTrouble({ pressureLevel: 4, swapGrowing: true, swapouts: true })).toBe(
      'memory pressure level 4 and swap growing and swapouts over the ceiling',
    )
  })

  test('swap growing steps the count to one less than runs, once per episode, with the test line short', () => {
    const memory = { pressureLevel: 1, swapGrowing: true, swapouts: false }
    const first = leadAimStep(clear(30), signals({ memory }))
    expect(first.state).toEqual({ target: 17, since: null, episode: { began: 18, last: AT } })
    expect(first.reason).toContain('swap growing')
    // on a further minute of it the count follows the leads that still run, with no one-less on top
    expect(after(30, [{ memory }, { memory, running: 12 }]).target).toBe(12)
    // the episode ends when memory is quiet again with both other signals clear: the next trouble steps down again
    expect(after(30, [{ memory }, {}, { memory, running: 10 }]).target).toBe(9)
  })

  test('swapouts over the ceiling and level 4 count as memory trouble, level 2 alone does not', () => {
    for (const memory of [
      { pressureLevel: 1, swapGrowing: false, swapouts: true },
      { pressureLevel: 4, swapGrowing: false, swapouts: false },
    ])
      expect(leadAimStep(clear(30), signals({ memory })).state.target).toBe(17)
    const level2 = { pressureLevel: 2, swapGrowing: false, swapouts: false }
    expect(leadAimStep(clear(18), signals({ memory: level2 })).state.target).toBe(19)
  })

  test('memory trouble brings a count above the leads running down to them, in an open episode too', () => {
    const memory = { pressureLevel: 2, swapGrowing: true, swapouts: false }
    const high = { target: 22, since: null }
    expect(leadAimStep(high, signals({ memory, running: 10 })).state.target).toBe(9)
    expect(leadAimStep(clear(22), signals({ memory, running: 10 })).state.target).toBe(9)
    // inside the episode it follows the leads down, without taking one more each minute
    const first = leadAimStep(clear(22), signals({ memory, running: 15 })).state
    expect(first.target).toBe(14)
    expect(leadAimStep(first, signals({ at: at(1), memory, running: 14 })).state.target).toBe(14)
    expect(leadAimStep(first, signals({ at: at(1), memory, running: 9 })).state.target).toBe(9)
    // a step down never raises the count
    expect(leadAimStep(clear(5), signals({ memory, running: 10 })).state.target).toBe(5)
  })

  test('after an episode that began at 15 the count stays under 15 until memory has been quiet for the stretch', () => {
    const memory = { pressureLevel: 1, swapGrowing: false, swapouts: true }
    let state = leadAimStep(clear(15), signals({ memory, running: 15 })).state
    const quietUntil = (from: number, to: number) => {
      for (let m = from; m < to; m++) {
        state = leadAimStep(state, signals({ at: at(m), running: state.target })).state
        expect(state.target).toBeLessThan(15)
      }
    }
    quietUntil(1, 20)
    // trouble that comes back starts the stretch over, and the episode keeps the count it began at
    state = leadAimStep(state, signals({ at: at(20), memory, running: 12 })).state
    expect(state).toMatchObject({ target: 11, episode: { began: 15, last: at(20) } })
    expect(LEAD_MEMORY_QUIET_MS).toBe(30 * 60_000)
    quietUntil(21, 50)
    expect(state.target).toBe(14)
    const held = leadAimStep(state, signals({ at: at(49), running: 14 }))
    expect(held.reason).toContain('memory trouble began at 15 leads')
    const after = leadAimStep(state, signals({ at: at(50), running: 14 }))
    expect(after.state).toEqual({ target: 15, since: at(50) })
  })

  test('a line step down inside the quiet stretch never raises the count back over the memory episode', () => {
    const memory = { pressureLevel: 1, swapGrowing: true, swapouts: false }
    let state = leadAimStep(clear(15), signals({ memory, running: 10 })).state
    state = leadAimStep(state, signals({ at: at(1), running: state.target })).state
    // resumed leads and fixes pass the aim, so more can run than the episode began with
    const tripped = leadAimStep(state, signals({ at: at(2), running: 13, tests: LONG_LINE }))
    expect(tripped.state).toMatchObject({ target: 9, since: null, episode: { began: 10 } })
  })

  test('a level 2 counts as trouble only when the slot aim lost slots on it', () => {
    const memory = { pressureLevel: 2, swapGrowing: false, swapouts: false, slotsCut: true }
    expect(memoryTrouble(memory)).toBe('pressure level 2 took test slots')
    expect(leadAimStep(clear(22), signals({ memory, running: 10 })).state.target).toBe(9)
  })

  test('a blip at level 2 holds the count for 10 minutes, and never shortens the stretch of real trouble', () => {
    const blip = { pressureLevel: 2, swapGrowing: false, swapouts: false, slotsCut: true }
    const swap = { pressureLevel: 1, swapGrowing: true, swapouts: false }
    let state = leadAimStep(clear(5), signals({ memory: blip, running: 5 })).state
    for (let m = 1; m < 10; m++) state = leadAimStep(state, signals({ at: at(m), running: state.target })).state
    expect(state.target).toBe(4)
    expect(leadAimStep(state, signals({ at: at(9), running: 4 })).reason).toContain('for 1 more quiet minutes')
    expect(leadAimStep(state, signals({ at: at(10), running: 4 })).state.target).toBe(5)

    let real = leadAimStep(clear(5), signals({ memory: swap, running: 5 })).state
    real = leadAimStep(real, signals({ at: at(3), memory: blip, running: 4 })).state
    expect(real.episode).toEqual({ began: 5, last: AT })
  })

  test('no lead is added while the slot aim is below its earlier count and steps wait', () => {
    const slots = (target: number, waiters: number) => ({
      aim: { target, quietSince: null, depressedFrom: 11 },
      waiters,
    })
    const held = leadAimStep(clear(18), signals({ slots: slots(3, 4) }))
    expect(held.state.target).toBe(18)
    expect(held.reason).toBe('clear, but the slot aim is 3 of 11 with 4 steps waiting: held')
    expect(leadAimStep(clear(18), signals({ slots: slots(3, 0) })).state.target).toBe(19)
    expect(leadAimStep(clear(18), signals({ slots: slots(11, 4) })).state.target).toBe(19)
  })

  test('after memory trouble the count returns only after the slot aim', () => {
    const memory = { pressureLevel: 1, swapGrowing: true, swapouts: false }
    const slots = (target: number) => ({ aim: { target, quietSince: null, depressedFrom: 11 }, waiters: 0 })
    let state = leadAimStep(clear(18), signals({ memory, slots: slots(5) })).state
    expect(state).toEqual({ target: 17, since: null, returnTo: 18, episode: { began: 18, last: AT } })
    // nobody waits: it stays one short of the count before, however long the host is clear
    for (let m = 1; m <= 20; m++)
      state = leadAimStep(state, signals({ at: at(m), running: state.target, slots: slots(6) })).state
    expect(state).toMatchObject({ target: 17, returnTo: 18 })
    // the memory episode holds it under 18 for its quiet stretch, then it goes back
    expect(leadAimStep(state, signals({ at: at(21), running: 17, slots: slots(11) })).state.target).toBe(17)
    const back = leadAimStep(state, signals({ at: at(31), running: 17, slots: slots(11) }))
    expect(back.state).toEqual({ target: 18, since: at(31) })
  })

  test('a count lowered further comes back up to one short of the count before while nobody waits for a slot', () => {
    const slots = { aim: { target: 5, quietSince: null, depressedFrom: 11 }, waiters: 0 }
    const state = { ...clear(12), returnTo: 18 }
    expect(leadAimStep(state, signals({ running: 12, slots })).state).toMatchObject({ target: 13, returnTo: 18 })
  })

  test('once the slot aim has forgotten its earlier count, the lead aim goes back to its own', () => {
    const state = { ...clear(15), returnTo: 16 }
    const over = { running: 15, waiting: 1 }
    const forgot = { aim: { target: 112, quietSince: null }, waiters: 0 }
    const back = leadAimStep(state, signals({ ...over, slots: forgot }))
    expect(back.state).toEqual({ target: 16, since: AT })
    const kept = { aim: { target: 112, quietSince: null, depressedFrom: 181 }, waiters: 0 }
    const held = leadAimStep(state, signals({ ...over, slots: kept }))
    expect(held.state).toMatchObject({ target: 15, returnTo: 16 })
    expect(held.reason).toBe('clear, but the slot aim is 112 of 181, and the count goes back to 16 only after it: held')
  })

  test('a line that turns long sets the count to one less than runs, once', () => {
    const first = leadAimStep(clear(30), signals({ tests: LONG_LINE }))
    expect(first.state).toEqual({ target: 17, since: null })
    expect(first.reason).toContain('the test line is long')
    // the same episode: fewer leads run by now, and the count stays
    expect(after(30, [{ tests: LONG_LINE }, { tests: LONG_LINE, running: 12 }]).target).toBe(17)
  })

  test('a tripped load tripwire steps down the same way, and a second signal opens no second episode', () => {
    const first = leadAimStep(clear(30), signals({ loadTrip: TRIPPED }))
    expect(first.state).toEqual({ target: 17, since: null })
    expect(first.reason).toContain('load over 36 in each of the last 5 minutes')
    expect(after(30, [{ loadTrip: TRIPPED }, { tests: LONG_LINE, running: 12 }]).target).toBe(17)
  })

  test('an episode ends only when both signals are clear; the next trouble steps down again', () => {
    const half = [{ tests: LONG_LINE, loadTrip: TRIPPED }, { loadTrip: TRIPPED }, { tests: LONG_LINE, running: 10 }]
    expect(after(30, half).target).toBe(17)
    expect(after(30, [{ tests: LONG_LINE }, {}, { tests: LONG_LINE, running: 10 }]).target).toBe(9)
  })

  test('the count never steps under one', () => {
    expect(leadAimStep(clear(5), signals({ tests: LONG_LINE, running: 1 })).state.target).toBe(1)
    expect(leadAimStep(clear(5), signals({ tests: LONG_LINE, running: 0 })).state.target).toBe(1)
  })

  test('an unread signal holds the count, restarts the clear time and does not end an episode', () => {
    for (const unread of [{ tests: null }, { loadTrip: null }, { tests: null, loadTrip: null }]) {
      expect(leadAimStep(clear(20), signals(unread)).state).toEqual({ target: 20, since: AT })
      expect(leadAimStep({ target: 20, since: null }, signals(unread)).state).toEqual({ target: 20, since: null })
    }
    expect(after(30, [{ tests: LONG_LINE }, { loadTrip: null }, { tests: LONG_LINE, running: 10 }]).target).toBe(17)
  })

  test('with the count stepped below the leads running, the gate admits none until they end', () => {
    const down = leadAimStep(clear(19), signals({ tests: LONG_LINE })).state
    expect(down.target).toBe(17)
    expect(verdict({ leadAim: { target: down.target, running: 18 } }).admit).toBe(false)
  })

  test('the slot aim halves on swapouts too', () => {
    const state = { target: 6, quietSince: at(-10) }
    const step = aimStep(state, {
      at: AT,
      pressureLevel: 1,
      swapGrowing: false,
      pressuredBefore: false,
      load: 6,
      loadTrip: { tripped: false },
      loadCeiling: 36,
      waiters: 1,
      swapouts: true,
    })
    expect(step.state).toEqual({ target: 3, quietSince: null, depressedFrom: 6, loweredAt: AT })
  })
})
