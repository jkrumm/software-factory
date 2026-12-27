import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { slotAimPass } from '../../src/app/capacity-aim.ts'
import { touchSlot } from '../../src/app/capacity-slots.ts'
import {
  AIM_QUIET_MS,
  type AimSignals,
  type AimState,
  aimStep,
  sameMemoryEvent,
  swapGrowing,
} from '../../src/domains/capacity/slot-aim.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, value, type World } from '../planning/support.ts'

const AT = new Date('2026-11-14T12:00:00Z')
const at = (min: number) => new Date(AT.getTime() + min * 60_000)
const signals = (over: Partial<AimSignals> = {}): AimSignals => ({
  at: AT,
  pressureLevel: 1,
  swapGrowing: false,
  pressuredBefore: false,
  load: 6,
  loadTrip: { tripped: false },
  loadCeiling: 36,
  waiters: 1,
  ...over,
})

describe('the aim moves by AIMD on the host pressure', () => {
  const quiet = (target: number, minutes = 5): AimState => ({ target, quietSince: at(-minutes) })

  test('one slot more after five quiet minutes at level 1 with a waiter, then one each quiet minute', () => {
    const step = aimStep(quiet(2), signals())
    expect(step.state).toEqual({ target: 3, quietSince: AT, calmSince: at(-5) })
    expect(aimStep(step.state, signals({ at: at(1) })).state.target).toBe(4)
  })

  test('four quiet minutes, no waiter, an unread load or the tripped load tripwire add nothing', () => {
    expect(aimStep(quiet(2, 4), signals()).state.target).toBe(2)
    expect(aimStep(quiet(2), signals({ waiters: 0 })).state.target).toBe(2)
    const tripped = aimStep(quiet(2), signals({ load: 50, loadTrip: { tripped: true, loads: [50, 41, 40, 39, 38] } }))
    expect(tripped.state.target).toBe(2)
    expect(tripped.reason).toContain('load over 36 in each of the last 5 minutes')
    // one peak over the ceiling (the tripwire clear) still adds: a peak is no reason to hold back
    expect(aimStep(quiet(2), signals({ load: 60 })).state.target).toBe(3)
    expect(aimStep(quiet(2), signals({ load: null })).state.target).toBe(2)
  })

  test('the first quiet minute starts the clock', () => {
    expect(aimStep({ target: 2, quietSince: null }, signals()).state).toEqual({
      target: 2,
      quietSince: AT,
      calmSince: AT,
    })
    expect(AIM_QUIET_MS).toBe(300_000)
  })

  test('a level 2 with swap flat and no swapouts takes one slot off (never below 1) and ends the quiet', () => {
    const step = aimStep(quiet(6), signals({ pressureLevel: 2, swapouts: false }))
    expect(step.state).toEqual({
      target: 5,
      quietSince: null,
      depressedFrom: 6,
      loweredAt: AT,
      blip: { from: 6, back: false },
    })
    expect(step.reason).toBe('pressure level 2 with swap steady: one slot fewer')
    expect(aimStep(quiet(1), signals({ pressureLevel: 2 })).state.target).toBe(1)
  })

  test('a level 2 with swap growing or swapouts over the ceiling still halves, as do both without it', () => {
    expect(aimStep(quiet(6), signals({ pressureLevel: 2, swapGrowing: true }))).toEqual({
      state: { target: 3, quietSince: null, depressedFrom: 6, loweredAt: AT },
      reason: 'swap growing: halved',
    })
    expect(aimStep(quiet(6), signals({ pressureLevel: 2, swapouts: true })).state.target).toBe(3)
    expect(aimStep(quiet(5), signals({ swapGrowing: true })).state).toMatchObject({ target: 2, quietSince: null })
  })

  test('a level 2 that goes on holds the count it stepped down to; swap, swapouts and level 4 still cut it', () => {
    const again = signals({ pressureLevel: 2, pressuredBefore: true })
    expect(aimStep({ target: 4, quietSince: null }, again).state).toEqual({ target: 4, quietSince: null })
    expect(aimStep({ target: 4, quietSince: null }, { ...again, swapGrowing: true }).state.target).toBe(2)
    expect(aimStep({ target: 4, quietSince: null }, { ...again, swapouts: true }).state.target).toBe(2)
    expect(aimStep({ target: 4, quietSince: null }, { ...again, pressureLevel: 4 }).state.target).toBe(1)
  })

  test('level 4 drops to one slot', () => {
    expect(aimStep(quiet(6), signals({ pressureLevel: 4 })).state).toEqual({
      target: 1,
      quietSince: null,
      depressedFrom: 6,
      loweredAt: AT,
    })
  })

  test('an unread pressure holds the count and is not quiet', () => {
    expect(aimStep(quiet(4), signals({ pressureLevel: null })).state).toEqual({ target: 4, quietSince: null })
  })

  test('there is no ceiling: a waiter, a quiet host and a clear tripwire take the count past 8', () => {
    let state = quiet(7)
    for (let m = 0; m <= 20; m++) state = aimStep(state, signals({ at: at(m) })).state
    expect(state.target).toBe(28)
    // a count that high is still held by the tripwire and halved by pressure
    const loads = [50, 41, 40, 39, 38]
    expect(aimStep(quiet(12), signals({ loadTrip: { tripped: true, loads } })).state.target).toBe(12)
    expect(aimStep(quiet(12), signals({ pressureLevel: 2 })).state.target).toBe(11)
  })

  test('swap grows when the newest reading is half a point above the lowest of the older ones', () => {
    const s = (...pcts: (number | null)[]) => pcts.map((swapUsedPct) => ({ swapUsedPct }))
    expect(swapGrowing(s(40.5, 40, 40, 40))).toBe(true)
    expect(swapGrowing(s(40.4, 40, 40.2))).toBe(false)
    expect(swapGrowing(s(40.5))).toBe(false)
    expect(swapGrowing(s(null, 40, 41))).toBe(false)
    expect(swapGrowing(s(41, null, 40))).toBe(true)
    // only the newest five count: an old low reading says nothing
    expect(swapGrowing(s(41, 41, 41, 41, 41, 10))).toBe(false)
  })
})

describe('the count starts at the slots in use and comes back to them (NL97)', () => {
  const far: AimState = { target: 79, quietSince: null }
  const growing = (over: Partial<AimSignals> = {}) => signals({ swapGrowing: true, holders: 7, base: 3, ...over })

  test('the first lowering starts from the slots held, and level 4 still gives 1', () => {
    expect(aimStep(far, growing()).state).toMatchObject({ target: 3, depressedFrom: 7 })
    expect(aimStep(far, signals({ pressureLevel: 2, holders: 7, base: 3 })).state).toMatchObject({ target: 6 })
    expect(aimStep(far, growing({ pressureLevel: 4 })).state).toMatchObject({ target: 1, depressedFrom: 7 })
    // an aim already under what is held is lowered from itself
    expect(aimStep({ target: 4, quietSince: null }, growing()).state).toMatchObject({ target: 2, depressedFrom: 4 })
  })

  test('a later lowering of the episode halves the count, not what is held now', () => {
    const first = aimStep(far, growing()).state
    expect(aimStep(first, growing({ holders: 2 })).state).toMatchObject({ target: 1, depressedFrom: 7 })
  })

  test('few steps held never start the count under the base slots', () => {
    expect(aimStep(far, signals({ pressureLevel: 2, holders: 0, base: 3 })).state).toMatchObject({
      target: 2,
      depressedFrom: 3,
    })
  })

  test('an unread holder count behaves as before', () => {
    expect(aimStep(far, signals({ swapGrowing: true })).state).toMatchObject({ target: 39, depressedFrom: 79 })
  })

  test('quiet minutes bring 1 back to the 7 held, two minutes a slot and from the sixth one each minute', () => {
    let state: AimState = { target: 1, quietSince: null, depressedFrom: 7, loweredAt: at(0) }
    const counts: number[] = []
    for (let m = 1; m <= 18; m++) {
      state = aimStep(state, signals({ at: at(m), holders: state.target, waiters: 8 })).state
      counts.push(state.target)
    }
    expect(counts.slice(0, 9)).toEqual([1, 1, 2, 2, 3, 4, 5, 6, 7])
    expect(counts.slice(9)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16])
    expect(state).not.toHaveProperty('depressedFrom')
  })

  test('the count climbs no higher than the slots held and waiting plus the margin', () => {
    const quiet = { target: 14, quietSince: at(-5) }
    expect(aimStep(quiet, signals({ holders: 7, waiters: 3 })).state.target).toBe(14)
    expect(aimStep(quiet, signals({ holders: 7, waiters: 4 })).state.target).toBe(15)
    // a count far above is not lowered by it, and the way back to the count the episode began at is not held by it
    expect(aimStep({ ...quiet, target: 79 }, signals({ holders: 2 })).state.target).toBe(79)
    const back = { target: 6, quietSince: at(-2), depressedFrom: 12, loweredAt: at(-9) }
    expect(aimStep(back, signals({ holders: 1, waiters: 0, leadsHeld: true })).state.target).toBe(7)
  })
})

describe('the count comes back within minutes after a level 2 alone (NL98)', () => {
  // factory.slot_shadow, 26 December 15:18 to 16:00Z: minute, pressure level, slots held, steps waiting
  const READINGS: [number, number, number, number][] = [
    [0, 1, 7, 6],
    [1, 1, 6, 7],
    [2, 2, 6, 7],
    [3, 1, 4, 7],
    [4, 1, 3, 6],
    [5, 1, 3, 5],
    [6, 1, 4, 5],
    [7, 1, 4, 7],
    [8, 1, 3, 8],
    [9, 1, 3, 6],
    [10, 1, 2, 7],
    [11, 1, 1, 11],
    [12, 1, 1, 12],
    [13, 1, 1, 12],
    [14, 1, 0, 11],
    [15, 1, 3, 8],
    [16, 1, 2, 8],
    [17, 1, 2, 8],
    [18, 1, 4, 4],
    [19, 1, 3, 5],
    [20, 1, 4, 6],
    [21, 1, 5, 7],
    [22, 1, 5, 7],
    [23, 1, 5, 7],
    [24, 2, 4, 6],
    [25, 1, 4, 6],
    [26, 2, 4, 7],
    [27, 1, 3, 6],
    [28, 1, 3, 6],
    [29, 1, 3, 8],
    [30, 1, 4, 8],
    [31, 2, 4, 8],
    [32, 1, 3, 9],
    [33, 1, 3, 9],
    [34, 1, 3, 10],
    [35, 1, 4, 5],
    [36, 1, 4, 3],
    [37, 1, 4, 3],
    [38, 2, 4, 4],
    [39, 1, 3, 7],
    [40, 1, 3, 7],
    [41, 1, 3, 8],
  ]
  const run = (swapGrowsAt?: number) => {
    let state: AimState = { target: 18, quietSince: at(-5) }
    let pressuredAt = Number.NEGATIVE_INFINITY
    return READINGS.map(([minute, pressureLevel, holders, waiters]) => {
      const step = aimStep(
        state,
        signals({
          at: at(minute),
          pressureLevel,
          holders,
          waiters,
          base: 3,
          swapGrowing: minute === swapGrowsAt,
          pressuredBefore: minute - pressuredAt <= 5,
        }),
      )
      if (pressureLevel >= 2) pressuredAt = minute
      state = step.state
      return { minute, pressureLevel, holders, waiters, target: state.target, state }
    })
  }

  test('each blip cuts from the slots in use, and the count is back at held plus waiting plus 4 within 3 minutes', () => {
    const minutes = run()
    const [cut] = minutes.filter((m) => m.pressureLevel === 2)
    expect(cut).toMatchObject({ minute: 2, target: 5 })
    const [back] = minutes.filter((m) => m.minute > 2 && m.target > 5)
    expect(back?.minute).toBeLessThanOrEqual(5)
    expect(back?.target).toBe(Math.min(18, (back?.holders ?? 0) + (back?.waiters ?? 0) + 4))
    expect(back?.state.blip).toEqual({ from: 18, back: true })
    // every later level 2 of the hour is answered as well, and given back
    for (const m of minutes.filter((m) => m.pressureLevel === 2))
      expect(m.target).toBeLessThanOrEqual(Math.max(3, m.holders))
    expect(minutes.at(-1)?.target).toBeGreaterThan(5)
  })

  test('swap growing after a blip halves from the slots in use and climbs back one slot at a time', () => {
    const minutes = run(8)
    const swap = minutes[8]
    expect(swap?.target).toBe(Math.floor(Math.max(3, swap?.holders ?? 0) / 2))
    expect(swap?.state).not.toHaveProperty('blip')
    let previous = swap?.target ?? 0
    for (const m of minutes.filter((m) => m.minute > 8 && m.minute < 20)) {
      expect(m.target - previous).toBeLessThanOrEqual(1)
      previous = m.target
    }
  })

  test('the return waits out two quiet minutes and the load tripwire, and needs no waiter', () => {
    const cut: AimState = { target: 5, quietSince: at(-1), blip: { from: 18, back: false } }
    expect(aimStep(cut, signals({ holders: 4, waiters: 0 })).state.target).toBe(5)
    const due = { ...cut, quietSince: at(-2) }
    expect(aimStep(due, signals({ holders: 4, waiters: 0 })).state.target).toBe(8)
    expect(aimStep(due, signals({ holders: 4, waiters: 20 })).state.target).toBe(18)
    const tripped = signals({ holders: 4, loadTrip: { tripped: true, loads: [50, 41, 40, 39, 38] } })
    expect(aimStep(due, tripped).state).toMatchObject({ target: 5, blip: { back: false } })
  })

  test('level 4, growing swap and swapouts drop the count to go back to', () => {
    const cut: AimState = { target: 5, quietSince: null, blip: { from: 18, back: false } }
    for (const over of [
      { pressureLevel: 4 },
      { swapGrowing: true },
      { swapouts: true },
      { swapGrowing: true, sameEvent: true },
    ])
      expect(aimStep(cut, signals(over)).state).not.toHaveProperty('blip')
  })
})

describe('from five quiet minutes on the count climbs one slot a minute (NL99)', () => {
  // factory.slot_shadow, 27 December 01:12 to 01:47Z (02:12 local on), one row a minute: level, slots held, steps waiting
  const READINGS: [number, number, number][] = [
    [2, 2, 12], // 01:12
    [2, 2, 11], // 01:13
    [2, 2, 10], // 01:14
    [1, 1, 9], // 01:15
    [1, 1, 13], // 01:16
    [1, 1, 12], // 01:17
    [1, 1, 11], // 01:18
    [1, 1, 11], // 01:19
    [1, 1, 11], // 01:20
    [1, 1, 11], // 01:21
    [1, 2, 10], // 01:22
    [1, 2, 9], // 01:23
    [1, 3, 8], // 01:24
    [1, 3, 10], // 01:25
    [1, 3, 10], // 01:26
    [1, 3, 8], // 01:27
    [1, 3, 8], // 01:28
    [1, 4, 7], // 01:29
    [2, 4, 7], // 01:30
    [2, 3, 7], // 01:31
    [1, 3, 7], // 01:32
    [1, 2, 7], // 01:33
    [1, 2, 7], // 01:34
    [1, 3, 8], // 01:35
    [1, 3, 8], // 01:36
    [2, 3, 9], // 01:37
    [1, 3, 8], // 01:38
    [1, 2, 11], // 01:39
    [1, 2, 11], // 01:40
    [1, 4, 9], // 01:41
    [1, 4, 7], // 01:42
    [1, 3, 7], // 01:43
    [1, 4, 4], // 01:44
    [1, 4, 3], // 01:45
    [1, 5, 4], // 01:46
    [1, 5, 4], // 01:47
  ]
  // the same rows: swap grew 01:13 to 01:18 (01:14 and 01:16 on the same event), the load tripwire 01:12 to 01:19 and 01:30 to 01:36
  const SWAP_GREW = [1, 2, 3, 4, 5, 6]
  const SAME_EVENT = [2, 4, 5, 6]
  const tripped = (m: number) => m <= 7 || (m >= 18 && m <= 24)
  /** 01:37, the last minute of trouble */
  const LAST = 25
  const run = (over: (minute: number) => Partial<AimSignals> = () => ({})) => {
    let state: AimState = { target: 16, quietSince: at(-1) }
    let pressuredAt = Number.NEGATIVE_INFINITY
    return READINGS.map(([pressureLevel, holders, waiters], minute) => {
      const step = aimStep(
        state,
        signals({
          at: at(minute),
          pressureLevel,
          holders,
          waiters,
          base: 3,
          swapGrowing: SWAP_GREW.includes(minute),
          sameEvent: SAME_EVENT.includes(minute),
          loadTrip: tripped(minute) ? { tripped: true, loads: [50, 41, 40, 39, 38] } : { tripped: false },
          pressuredBefore: minute - pressuredAt <= 5,
          ...over(minute),
        }),
      )
      if (pressureLevel >= 2) pressuredAt = minute
      state = step.state
      return { target: state.target, reason: step.reason, state }
    })
  }
  const targets = (minutes: { target: number }[], from: number, to: number) =>
    minutes.slice(LAST + from, LAST + to + 1).map((m) => m.target)

  test('the aim is at 8 or more ten minutes after the last trouble, one slot a minute from the fifth', () => {
    const minutes = run()
    // quiet from LAST + 1: back from the level 2 at LAST + 3, then from the sixth quiet minute a slot each minute up to
    // the 4 over what is held and waiting (LAST + 8 is that margin)
    expect(targets(minutes, 6, 10)).toEqual([10, 11, 11, 12, 13])
    expect(minutes[LAST + 10]?.target).toBeGreaterThanOrEqual(8)
  })

  test('swap growing in the fast climb halves the count and starts the five minutes again', () => {
    const minutes = run((m) => (m === LAST + 8 ? { swapGrowing: true } : {}))
    expect(targets(minutes, 7, 10)).toEqual([11, 2, 2, 2])
    expect(minutes[LAST + 8]?.state).not.toHaveProperty('calmSince')
  })

  test('the load tripwire holds the climb, which goes on once it clears', () => {
    const trip = { tripped: true, loads: [50, 41, 40, 39, 38] }
    const minutes = run((m) => (m === LAST + 6 || m === LAST + 7 ? { loadTrip: trip } : {}))
    expect(targets(minutes, 6, 9)).toEqual([9, 9, 10, 11])
    expect(minutes[LAST + 6]?.reason).toContain('load over 36')
  })

  test('the fast climb needs a step waiting and stops at the slots held and waiting plus 4', () => {
    const calm = (target: number): AimState => ({ target, quietSince: at(-1), calmSince: at(-9) })
    expect(aimStep(calm(8), signals({ holders: 3, waiters: 2 })).state.target).toBe(9)
    expect(aimStep(calm(9), signals({ holders: 3, waiters: 2 })).state.target).toBe(9)
    expect(aimStep(calm(8), signals({ holders: 3, waiters: 0 })).state.target).toBe(8)
  })
})

describe('one memory event halves once, and the count it fell from is kept', () => {
  const growing = (over: Partial<AimSignals> = {}) => signals({ swapGrowing: true, ...over })

  test('the same event holds the count; new trouble halves again', () => {
    const state = { target: 5, quietSince: null }
    expect(aimStep(state, growing({ sameEvent: true })).state.target).toBe(5)
    expect(aimStep(state, signals({ swapouts: true, sameEvent: true })).state.target).toBe(5)
    expect(aimStep(state, growing({ sameEvent: false })).state.target).toBe(2)
    expect(aimStep(state, growing({ sameEvent: true, pressureLevel: 4 })).state.target).toBe(1)
  })

  test('a lead held until the count is back counts as a waiter', () => {
    const state = { target: 5, quietSince: at(-5), depressedFrom: 10 }
    expect(aimStep(state, signals({ waiters: 0 })).state.target).toBe(5)
    const step = aimStep(state, signals({ waiters: 0, leadsHeld: true }))
    expect(step.state).toMatchObject({ target: 6, depressedFrom: 10 })
    expect(step.reason).toBe('quiet 2 minutes with a lead waiting for the slots: 5 to 6')
  })

  test('a lowering keeps the first count until the aim is back there', () => {
    const first = aimStep({ target: 10, quietSince: null }, growing()).state
    expect(first).toEqual({ target: 5, quietSince: null, depressedFrom: 10, loweredAt: AT })
    expect(aimStep(first, growing()).state).toMatchObject({ target: 2, depressedFrom: 10 })
    const almost = { target: 9, quietSince: at(-5), depressedFrom: 10 }
    expect(aimStep(almost, signals()).state).toEqual({ target: 10, quietSince: AT, calmSince: at(-5) })
    expect(aimStep({ ...almost, target: 8 }, signals()).state).toMatchObject({ target: 9, depressedFrom: 10 })
  })

  test('30 minutes without a new lowering forget the count it fell from', () => {
    const state = (minutesAgo: number) => ({
      target: 112,
      quietSince: at(-1),
      depressedFrom: 181,
      loweredAt: at(-minutesAgo),
    })
    expect(aimStep(state(31), signals()).state).toEqual({ target: 112, quietSince: at(-1), calmSince: at(-1) })
    expect(aimStep(state(30), signals()).state).not.toHaveProperty('depressedFrom')
    expect(aimStep(state(29), signals()).state).toMatchObject({ depressedFrom: 181, loweredAt: at(-29) })
  })

  test('a new lowering restarts the stretch, and one after it ran out keeps the count it just fell from', () => {
    const state = { target: 100, quietSince: null, depressedFrom: 181, loweredAt: at(-29) }
    expect(aimStep(state, growing()).state).toMatchObject({ target: 50, depressedFrom: 181, loweredAt: AT })
    const old = { ...state, loweredAt: at(-31) }
    expect(aimStep(old, growing()).state).toMatchObject({ target: 50, depressedFrom: 100, loweredAt: AT })
  })

  test('a count kept without the time of its lowering starts the stretch now', () => {
    const state = { target: 112, quietSince: null, depressedFrom: 181 }
    expect(aimStep(state, signals()).state).toMatchObject({ depressedFrom: 181, loweredAt: AT })
  })

  test('one jump of swap, still in the window a minute later, is the same event; a further rise is not', () => {
    const samples = (...rows: [number, number?][]) =>
      rows.map(([swapUsedPct, swapoutMbPer300s = 0], i) => ({ at: at(-i), swapUsedPct, swapoutMbPer300s }))
    // 5 December 01:16Z: one jump, then flat or falling
    expect(sameMemoryEvent(samples([18.3, 4834], [16.9], [16.9]), 2048)).toBe(false)
    expect(sameMemoryEvent(samples([18.1], [18.3, 4834], [16.9], [16.9]), 2048)).toBe(true)
    expect(sameMemoryEvent(samples([25.9], [18.3], [16.9]), 2048)).toBe(false)
    // swapouts over the ceiling in the last minute are new trouble with the swap in use flat
    expect(sameMemoryEvent(samples([18.1, 9000], [18.3], [16.9]), 2048)).toBe(false)
    // a burst that only the window still holds is the one already halved for
    expect(sameMemoryEvent(samples([18, 0], [18, 11_000], [18]), 2048)).toBe(true)
  })
})

describe('the aim pass and the grant', () => {
  let world: World
  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(async () => {
    await world.stop()
  })
  beforeEach(async () => {
    await world.reset()
    // the world's roomy aim and calm sample (admission's) are replaced by what each test seeds
    await world.db.sql`DELETE FROM factory.slot_aim`
    await world.db.sql`DELETE FROM factory.host_samples`
  })

  const aimDeps = () => ({
    ...world.deps,
    slots: 2,
    loadCeiling: 36,
  })
  const sample = async (min: number, over: { level?: number | null; swap?: number; load?: number } = {}) => {
    await world.db.sql`
      INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
      VALUES (${at(min)}, ${over.load ?? 5}, 1000, 400, ${(over.swap ?? 30) * 10}, 0, ${over.level === undefined ? 1 : over.level})`
    world.clock.set(at(min))
  }
  const waiter = (id: string) => world.db.sql`
    INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at) VALUES (${id}, ${id}, ${world.clock.now()}, ${world.clock.now()})`
  const shadow = async () =>
    (await world.db.sql`SELECT aim_slots, live_slots, waiters, reason FROM factory.slot_shadow ORDER BY at`) as {
      aim_slots: number
      live_slots: number
      waiters: number
      reason: string
    }[]

  test('the shadow row records the minute the load tripwire was tripped', async () => {
    for (let m = 0; m <= 8; m++) {
      await sample(m, { load: m < 5 ? 40 : 5 })
      value(await slotAimPass(aimDeps()))
    }
    const rows = (await world.db.sql`SELECT load_tripped FROM factory.slot_shadow ORDER BY at`) as {
      load_tripped: boolean
    }[]
    // five minute samples over the ceiling trip it at minute 4; it holds until the third calm sample, at minute 7
    expect(rows.map((r) => r.load_tripped)).toEqual([false, false, false, false, true, true, true, false, false])
  })

  test('the shadow row counts the waiters an exclusive group holds back apart from the line', async () => {
    await sample(0)
    await waiter('w1')
    await world.db.sql`
      INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, why, why_kind)
      VALUES ('w2', 'x-apple', ${world.clock.now()}, ${world.clock.now()}, 'an exclusive apple step holds a slot', 'class')`
    value(await slotAimPass(aimDeps()))
    const [row] = await world.db.sql`SELECT waiters, class_waiters FROM factory.slot_shadow`
    expect(row).toMatchObject({ waiters: 2, class_waiters: 1 })
  })

  test('six quiet minutes with a waiter in line add a slot, one shadow row a minute beside the live base', async () => {
    for (let m = 0; m <= 6; m++) {
      await sample(m)
      if (m === 0) await waiter('w1')
      else await world.db.sql`UPDATE factory.capacity_slots SET seen_at = ${at(m)}`
      value(await slotAimPass(aimDeps()))
    }
    const rows = await shadow()
    expect(rows.map((r) => r.aim_slots)).toEqual([2, 2, 2, 2, 2, 3, 4])
    expect(rows.every((r) => r.live_slots === 2 && r.waiters === 1)).toBe(true)
    expect(rows[5]?.reason).toContain('2 to 3')
    const [aim] = await world.db.sql`SELECT target FROM factory.slot_aim WHERE id = 1`
    expect(aim?.target).toBe(4)
  })

  test('a lowering starts from the steps holding a slot on the mini', async () => {
    await world.db.sql`
      INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at) VALUES (1, 79, NULL, ${AT})`
    await sample(0)
    for (let n = 0; n < 7; n++)
      await world.db.sql`
        INSERT INTO factory.step_costs (at, name, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code)
        VALUES (${AT}, ${`s${n}`}, 1, 1, 1000, 0, 0)`
    const slotDeps = { ...world.deps, slots: 2, slotExtraLoad: 12, cores: 12, loadCeiling: 360 }
    for (let n = 0; n < 7; n++)
      expect(value(await touchSlot(slotDeps, { id: `s${n}`, name: `s${n}` })).granted).toBe(true)
    await sample(0.5, { level: 2 })
    world.clock.set(at(0.5))
    value(await slotAimPass(aimDeps()))
    const [row] = await world.db.sql`SELECT holders, aim_slots FROM factory.slot_shadow`
    expect(row).toMatchObject({ holders: 7, aim_slots: 6 })
  })

  test('the stored count before a level 2 alone brings the aim back two quiet minutes later', async () => {
    await world.db.sql`
      INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at) VALUES (1, 18, NULL, ${AT})`
    const aims: number[] = []
    for (const [minute, level] of [2, 1, 1, 1].entries()) {
      await sample(minute, { level })
      value(await slotAimPass(aimDeps()))
      const [row] = await world.db.sql`SELECT target FROM factory.slot_aim WHERE id = 1`
      aims.push(row?.target as number)
    }
    expect(aims).toEqual([1, 1, 1, 4])
    const [stored] = await world.db.sql`SELECT blip_from, blip_back FROM factory.slot_aim WHERE id = 1`
    expect(stored).toMatchObject({ blip_from: 18, blip_back: true })
  })

  test('one swap jump halves the stored aim once, and both marks are stored', async () => {
    await world.db.sql`
      INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at, lead_target, lead_since)
      VALUES (1, 10, NULL, ${AT}, 15, ${at(-1)})`
    for (let m = -4; m < 0; m++) await sample(m)
    for (const [minute, swap] of [
      [0, 40],
      [1, 39],
      [2, 38],
    ] as const) {
      await sample(minute, { swap })
      value(await slotAimPass({ ...aimDeps(), slots: 10 }))
    }
    const [row] = await world.db
      .sql`SELECT target, depressed_from, lowered_at, lead_return_to FROM factory.slot_aim WHERE id = 1`
    expect(row).toMatchObject({ target: 5, depressed_from: 10, lowered_at: at(0), lead_return_to: 15 })
  })

  test('one lead held at one after memory trouble gets out: the slot aim climbs for it with no step in line', async () => {
    await world.db.sql`
      INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at, lead_target, lead_since, depressed_from, lead_return_to)
      VALUES (1, 1, ${at(-5)}, ${AT}, 1, ${at(-5)}, 2, 1)`
    for (let m = -4; m <= 0; m++) await sample(m)
    value(await slotAimPass({ ...aimDeps(), leadWaiters: async () => 3 }))
    const [row] = await world.db.sql`SELECT target, depressed_from FROM factory.slot_aim WHERE id = 1`
    expect(row).toMatchObject({ target: 2, depressed_from: null })
  })

  test('level 2 takes a slot off the aim, and a stale host sample holds it', async () => {
    await sample(0, { level: 2 })
    value(await slotAimPass(aimDeps()))
    expect((await shadow()).map((r) => r.aim_slots)).toEqual([1])
    world.clock.set(at(30))
    value(await slotAimPass(aimDeps()))
    expect((await shadow()).map((r) => r.reason)).toEqual([
      'pressure level 2 with swap steady: one slot fewer',
      'pressure not read: held',
    ])
  })

  test('minutes at level 2 step the aim down once; a level 2 after five calm minutes steps it down again', async () => {
    await world.db.sql`INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at) VALUES (1, 6, NULL, ${AT})`
    // three minutes at level 2, a calm one, one more at level 2, six calm ones, then level 2 again
    const levels = [2, 2, 2, 1, 2, 1, 1, 1, 1, 1, 1, 2]
    for (const [m, level] of levels.entries()) {
      await sample(m, { level })
      value(await slotAimPass({ ...aimDeps(), slots: 6 }))
    }
    expect((await shadow()).map((r) => r.aim_slots)).toEqual([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 4])
  })

  test('a level 2 sample the aim never judged does not stand for a step down', async () => {
    await world.db.sql`INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at) VALUES (1, 6, NULL, ${AT})`
    await sample(0, { level: 2 })
    // the pass of that minute never ran
    await sample(1, { level: 2 })
    value(await slotAimPass({ ...aimDeps(), slots: 6 }))
    expect((await shadow()).map((r) => r.aim_slots)).toEqual([5])
  })

  test('the lead aim is seeded and stored beside the slot aim, with the leads that waited for it', async () => {
    await sample(0)
    value(await slotAimPass({ ...aimDeps(), leadWaiters: async () => 3 }))
    const [aim] = await world.db.sql`SELECT lead_target, lead_since FROM factory.slot_aim WHERE id = 1`
    expect(aim?.lead_target).toBe(1)
    const [row] = await world.db.sql`SELECT lead_aim, leads_running FROM factory.slot_shadow`
    expect(row).toMatchObject({ lead_aim: 1, leads_running: 0 })
  })

  test('swapouts over the ceiling for five minutes halve the slot aim', async () => {
    for (let m = 0; m <= 2; m++) {
      await world.db.sql`
        INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
        VALUES (${at(m)}, 5, 1000, 400, 300, 5000, 1)`
      world.clock.set(at(m))
      value(await slotAimPass({ ...aimDeps(), swapoutCeilingMb: 2048 }))
    }
    expect((await shadow()).map((r) => r.reason)).toContain('swapouts over the ceiling: halved')
  })

  test('rows older than 14 days are pruned', async () => {
    await world.db.sql`
      INSERT INTO factory.slot_shadow (at, live_slots, live_max, aim_slots, holders, waiters, swap_growing, reason)
      VALUES (${new Date(AT.getTime() - 15 * 86_400_000)}, 2, 6, 2, 0, 0, false, 'old')`
    await sample(0)
    value(await slotAimPass(aimDeps()))
    expect((await shadow()).map((r) => r.reason)).not.toContain('old')
  })

  test('an aim past 8 grants that many steps: nothing above it clamps the grant', async () => {
    await world.db.sql`
      INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at) VALUES (1, 10, NULL, ${AT})`
    await world.db.sql`
      INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
      VALUES (${AT}, 5, ${64 * 1024 ** 3}, ${1024 ** 3}, 0, 0, 1)`
    for (let n = 0; n < 12; n++)
      await world.db.sql`
        INSERT INTO factory.step_costs (at, name, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code)
        VALUES (${AT}, ${`s${n}`}, 100, 1, 1000, 0, 0)`
    // a ceiling the fresh grants of one instant do not reach: this is about the count
    const deps = { ...world.deps, slots: 2, slotExtraLoad: 12, cores: 12, loadCeiling: 360 }
    const grants: boolean[] = []
    for (let n = 0; n < 11; n++) grants.push(value(await touchSlot(deps, { id: `s${n}`, name: `s${n}` })).granted)
    expect(grants).toEqual([...Array<boolean>(10).fill(true), false])
  })

  test('the aimed count governs the grant', async () => {
    await sample(0, { level: 2 })
    value(await slotAimPass(aimDeps())) // the aim is now 1
    const slotDeps = {
      ...world.deps,
      slots: 2,
      slotExtraLoad: 12,
      cores: 12,
      loadCeiling: 36,
    }
    const first = value(await touchSlot(slotDeps, { id: 'a', name: 'a' }))
    expect(first.granted).toBe(true)
    const second = value(await touchSlot(slotDeps, { id: 'b', name: 'b' }))
    expect(second.granted).toBe(false)
    expect(second.why).toContain('all 1 slots are busy')
  })

  test('while the newest host samples show swap rising, a second step waits; a stale reading is ignored', async () => {
    const deps = {
      ...world.deps,
      slots: 2,
      slotExtraLoad: 12,
      cores: 12,
      loadCeiling: 36,
    }
    for (const [min, swap] of [
      [0, 10],
      [1, 10.1],
      [2, 10.2],
      [3, 10.3],
      [4, 11],
    ] as const)
      await sample(min, { swap })
    expect(value(await touchSlot(deps, { id: 'a', name: 'a' })).granted).toBe(true)
    const second = value(await touchSlot(deps, { id: 'b', name: 'b' }))
    expect(second.granted).toBe(false)
    expect(second.why).toContain('swap in use is growing')
    world.clock.set(at(20))
    expect(value(await touchSlot(deps, { id: 'a', name: 'a' })).granted).toBe(true)
    expect(value(await touchSlot(deps, { id: 'b', name: 'b' })).granted).toBe(true)
  })

  test('a slot beyond the base still needs a free-memory reading (a step with no peak is sized by a prior)', async () => {
    await world.db.sql`
      INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at) VALUES (1, 4, NULL, ${AT})`
    const deps = {
      ...world.deps,
      slots: 2,
      slotExtraLoad: 12,
      cores: 12,
      loadCeiling: 36,
    }
    expect(value(await touchSlot(deps, { id: 'a', name: 'a' })).granted).toBe(true)
    expect(value(await touchSlot(deps, { id: 'b', name: 'b' })).granted).toBe(true)
    const third = value(await touchSlot(deps, { id: 'c', name: 'c' }))
    expect(third.granted).toBe(false)
    expect(third.why).toContain('no recent free-memory reading')
  })

  test('while the tripwire holds, a long step does not keep the line: one more starts every 5 minutes, up to the base', async () => {
    const slotDeps = { ...world.deps, slots: 2, slotExtraLoad: 12, cores: 12, loadCeiling: 36 }
    const minute = async (at: number) => {
      for (let i = at - 4; i <= at; i++) await sample(i, { load: 60 })
      world.clock.set(new Date(AT.getTime() + at * 60_000))
      await world.db.sql`DELETE FROM factory.host_samples WHERE at < ${new Date(AT.getTime() + (at - 4) * 60_000)}`
    }
    world.host.loadValue = ok(60)
    const ask = async (id: string, holding = false) =>
      value(await touchSlot(slotDeps, { id, name: id, ...(holding ? { holding } : {}) })).granted
    await minute(0)
    expect(await ask('long')).toBe(true)
    expect(await ask('b')).toBe(false)
    // the lease lapses in the test's jump of the clock, so the running step says it still holds its slot
    await world.db
      .sql`UPDATE factory.capacity_slots SET leased_until = ${new Date(AT.getTime() + 3_600_000)} WHERE id = 'long'`
    await minute(6)
    expect(await ask('b')).toBe(true)
    expect(await ask('c')).toBe(false)
  })

  test('a refusal on load names where its number comes from: the tripwire, or the load ceiling with too few samples', async () => {
    const slotDeps = {
      ...world.deps,
      slots: 2,
      slotExtraLoad: 12,
      cores: 12,
      loadCeiling: 36,
    }
    const wait = async (load: number, minutes: readonly number[] = []) => {
      await world.reset()
      await world.db.sql`DELETE FROM factory.slot_aim`
      await world.db.sql`DELETE FROM factory.host_samples`
      for (const [i, sampled] of minutes.entries()) await sample(i - minutes.length + 1, { load: sampled })
      world.clock.set(AT)
      await world.db.sql`
        INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at) VALUES (1, 4, NULL, ${AT})`
      world.host.loadValue = ok(load)
      for (const id of ['a', 'b']) value(await touchSlot(slotDeps, { id, name: id }))
      return value(await touchSlot(slotDeps, { id: 'c', name: 'c' }))
    }
    // too few minute samples for the tripwire: the instant against the load ceiling
    expect((await wait(40)).why).toContain('the load now is over 36 (the load ceiling, too few minute samples')
    // five minutes on end over the ceiling: the tripwire
    // (it holds a base slot too while the first step is new, so the second waits as the third does)
    expect((await wait(40, [41, 40, 39, 38, 37])).why).toContain(
      'load over 36 in each of the last 5 minutes (37, 38, 39, 40, 41): one new step every 5 minutes until it settles',
    )
    // one peak among quiet minutes trips nothing, so the base is granted; a slot beyond it reads the load now
    const peak = await wait(60, [10, 10, 10, 10, 60])
    expect(peak.why).toContain('the load now plus 8 for each of the 2 steps started in the last minute')
  })
})
