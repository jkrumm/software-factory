import { describe, expect, test } from 'bun:test'
import {
  type AdmissionInputs,
  aimRefusal,
  checkAdmission,
  type LeadFit,
  type TestLine,
} from '../../src/domains/capacity/admission.ts'
import { freeMibOf, headroomMib } from '../../src/domains/capacity/costs.ts'
import { waitKindOf } from '../../src/domains/capacity/waits.ts'
import { slotAimPass } from '../../src/app/capacity-aim.ts'
import { startWorld, value } from '../planning/support.ts'
import {
  aimStep,
  LEAD_AIM_STEP_MS,
  type LeadAim,
  type LeadAimSignals,
  leadAimStep,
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
    reserved: null,
    load: 4.3,
    loadCeiling: 36,
    memory: { swapoutMbPer300s: 0, swapUsedPct: 3.5 },
    memoryCeilings: { swapoutMbPer300s: 2048, swapUsedPct: 75 },
    accounts: [reading],
    loaded: new Set(),
    leadsByAccount: new Map(),
    leadsPerAccount: 40,
    ...over,
  } satisfies AdmissionInputs)

/** 2026-11-18 11:48: a shutterflow lead learned at 4.3 GiB, 18 leads running, 2 of them young and still to take 4.8 GiB. */
const fit = (over: Partial<LeadFit>): LeadFit => ({
  repo: 'shutterflow',
  candidateMib: 4_403,
  attempts: 76,
  freeMib: 7_680,
  headroomMib: headroomMib(RAM_MIB),
  running: 18,
  growing: { leads: 2, mib: 4_915 },
  ...over,
})

describe('the state of 2026-11-18 11:48 UTC: pressure normal, swap steady, 22 of 40 seats idle', () => {
  test('the old rule (the factory sum: 7.5 GiB free, the young leads and the headroom taken off) admitted no lead', () => {
    const old = verdict({ leadFit: fit({}) })
    if (old.admit) throw new Error('expected the old rule to refuse')
    expect(old.refusal.kind).toBe('memory')
    expect(old.refusal.part).toBe('fit')
  })

  test('the lead aim admits while fewer leads run than the host takes, the fit left as the guard of what cannot fit', () => {
    const free = freeMibOf({ at: AT, memoryUsedPct: 77.1, kernelFreePct: 57 }, RAM_MIB, AT) as number
    const admitted = verdict({
      leadFit: fit({ freeMib: free, headroomMib: 0 }),
      leadAim: { target: 19, running: 18 },
    })
    expect(admitted.admit).toBe(true)
  })

  test('as many leads as the aim allows run: no more, said in words', () => {
    const refused = verdict({ leadAim: { target: 18, running: 18 } })
    if (refused.admit) throw new Error('expected a refusal')
    expect(refused.refusal.kind).toBe('aim')
    expect(waitKindOf(refused.refusal)).toBe('aim')
    expect(refused.refusal.message).toContain('the host takes 18 leads by its test line and load')
    expect(refused.refusal.message).not.toContain('memory')
  })

  test('a lead that cannot fit at all (its learned peak over the free memory) is refused whatever the aim says', () => {
    const refused = verdict({
      leadFit: fit({ candidateMib: 20_000, freeMib: 18_000, headroomMib: 0, growing: { leads: 0, mib: 0 } }),
      leadAim: { target: 40, running: 18 },
    })
    if (refused.admit) throw new Error('expected a refusal')
    expect(refused.refusal.part).toBe('fit')
    expect(refused.refusal.message).not.toContain('headroom')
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

  test('without an aim the fit decides alone, as before', () => {
    expect(verdict({ leadFit: fit({ freeMib: 18_000 }), leadAim: null }).admit).toBe(true)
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

  test('three minutes at memory pressure level 2 with a short line and a clear tripwire leave the count', async () => {
    const world = await startWorld()
    try {
      await world.reset()
      await world.db.sql`DELETE FROM factory.slot_aim`
      await world.db.sql`DELETE FROM factory.host_samples`
      await world.db.sql`
        INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at, lead_target, lead_since)
        VALUES (1, 4, NULL, ${AT}, 18, ${at(-1)})`
      // swap growing and swapouts over the ceiling too: neither is an input of the lead aim
      const sample = (minute: number) => world.db.sql`
        INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
        VALUES (${at(minute)}, 4, 1000, 900, ${(30 + minute) * 10}, 5000, 2)`
      for (let minute = -5; minute < 0; minute++) await sample(minute)
      for (let minute = 0; minute < 3; minute++) {
        await sample(minute)
        world.clock.set(at(minute))
        const ran = value(
          await slotAimPass({ ...world.deps, slots: 2, slotsMax: 6, loadCeiling: 36, swapoutCeilingMb: 2048 }),
        )
        // the slot aim answers level 2 in the episode's first minute; after it, the growing swap cuts it
        expect(ran).toContain(minute === 0 ? 'pressure level 2: halved' : 'swap growing: halved')
        const [row] = await world.db.sql`SELECT lead_target FROM factory.slot_aim WHERE id = 1`
        expect(row?.lead_target).toBe(18)
      }
    } finally {
      await world.stop()
    }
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
    const step = aimStep(
      state,
      {
        at: AT,
        pressureLevel: 1,
        swapGrowing: false,
        pressuredBefore: false,
        load: 6,
        loadTrip: { tripped: false },
        loadCeiling: 36,
        waiters: 1,
        swapouts: true,
      },
      6,
    )
    expect(step.state).toEqual({ target: 3, quietSince: null })
  })
})
