import { describe, expect, test } from 'bun:test'
import {
  type AdmissionInputs,
  checkAdmission,
  lineRefusal,
  type TestLine,
} from '../../src/domains/capacity/admission.ts'
import { learnedCores, learnedRunMs } from '../../src/domains/capacity/costs.ts'
import { type LoadTrip, loadTrip, tripEases } from '../../src/domains/capacity/host.ts'
import { type LeadAim, leadAimStep } from '../../src/domains/capacity/slot-aim.ts'
import {
  loadGateOver,
  lineOrder,
  releaseSlot,
  type SlotFit,
  type SlotRow,
  exclusiveStepOf,
  slotCounts,
  testLineOf,
  touchSlots,
  windowStepOf,
} from '../../src/domains/capacity/slots.ts'
import type { IssueId } from '../../src/kernel/ids.ts'

const T = new Date('2026-11-16T21:34:00Z')
const ago = (minutes: number) => new Date(T.getTime() - minutes * 60_000)
const id = (n: number) => `issue_${n}` as IssueId

const reading = (account: string) => ({
  account,
  readAt: T,
  sampledAt: ago(2),
  enabled: true,
  authOk: true,
  fiveHourUsed: 20,
  weeklyUsed: 40,
  fiveHourResetsAt: new Date(T.getTime() + 3_600_000),
  weeklyResetsAt: new Date(T.getTime() + 2 * 86_400_000),
  exhaustedUntil: null,
  open: true,
  position: 1,
  reason: 'home',
  closedWhy: null,
  opensAt: null,
  wallResetAt: null,
})

const ACCOUNTS = ['iu', 'me', 'me2'].map(reading)

/** Spreads `n` running leads over the accounts the way the picker filled them: iu first, then the others. */
const leadsByAccount = (n: number) => {
  const iu = Math.min(n, 20)
  const me = Math.min(n - iu, 10)
  return new Map([
    ['iu', iu],
    ['me', me],
    ['me2', n - iu - me],
  ])
}

/**
 * The host at 2026-11-16 21:34 UTC as the owner measured it: 24 leads hold claims, 2 steps run in the test slots and 14
 * wait (8 of basalt-ui, 3 software-factory check-fast, iris, dotfiles), the 1-minute load 30.7 under the ceiling of 36,
 * memory pressure normal, swap 2.4 %. The waits are spread up to the 13.4 minutes the oldest had waited (`slot_waits`),
 * and a step took 24.6 s, the median of the day's runs (`step_costs`).
 */
const WAITED_MIN = [13.4, 13.0, 11.6, 10.2, 9.0, 8.1, 7.0, 6.2, 5.0, 4.1, 3.0, 2.2, 1.0, 0.1]
const replayed = (running: number, line: TestLine | null, load = 30.7): AdmissionInputs => ({
  now: T,
  state: 'run',
  leads: 40,
  holders: Array.from({ length: Math.min(running, 39) }, (_, i) => ({ issue: id(i + 100), urgent: false })),
  owed: [],
  candidate: { issue: id(1), urgent: false, since: null },
  lane: null,
  load,
  loadCeiling: 36,
  loadTrip: { tripped: false },
  memory: { swapoutMbPer300s: 0, swapUsedPct: 2.4 },
  memoryCeilings: { swapoutMbPer300s: 2048, swapUsedPct: 75 },
  tests: line,
  accounts: ACCOUNTS,
  loaded: new Set(),
  leadsByAccount: leadsByAccount(running),
})

const slotRow = (name: string, over: Partial<SlotRow> = {}): SlotRow => ({
  id: name,
  name,
  requestedAt: T,
  seenAt: T,
  slot: null,
  leasedUntil: null,
  grantedAt: null,
  runMs: null,
  rssMib: null,
  peakRssMib: null,
  why: null,
  cwd: null,
  passedAt: null,
  passedBy: null,
  whyKind: null,
  waitSplit: {},
  ...over,
})
const holder = (name: string, slot: number) =>
  slotRow(name, { slot, leasedUntil: new Date(T.getTime() + 30_000), grantedAt: ago(2) })
const waiter = (name: string, minutes: number) => slotRow(name, { requestedAt: ago(minutes) })

describe('the lead admission follows the test line', () => {
  const rows = [
    holder('agent-workflows make check', 1),
    holder('iris make check-fast', 2),
    ...WAITED_MIN.map((m, i) => waiter(`step-${i}`, m)),
  ]
  const line = { ...testLineOf(rows, T), stepMs: 24_610 }

  test('the state of 2026-11-16 21:34 UTC replayed: 24 leads, 14 steps waiting, 2 running: no further lead', () => {
    expect(line).toMatchObject({ waiters: 14, holders: 2 })
    const verdict = checkAdmission(replayed(24, line))
    expect(verdict).toMatchObject({ admit: false, refusal: { kind: 'tests' } })
    if (!verdict.admit)
      expect(verdict.refusal.message).toBe(
        'the test line is long: 14 steps wait for a slot beside 2 running, half of them for over 6.2 min, longer than the 0.4 min a step takes (median of the last day)',
      )
  })

  test('it stays shut while the line drains and opens once fewer wait than run', () => {
    // the oldest waiters are served first, two at a time: the line shortens, its median wait falls
    let waiting = [...WAITED_MIN]
    const verdicts: boolean[] = []
    while (waiting.length > 0) {
      const drained = { waiters: waiting.length, holders: 2, medianWaitMs: median(waiting) * 60_000, stepMs: 24_610 }
      verdicts.push(checkAdmission(replayed(24, drained)).admit)
      waiting = waiting.slice(2)
    }
    verdicts.push(checkAdmission(replayed(24, { waiters: 0, holders: 2, medianWaitMs: 0, stepMs: 24_610 })).admit)
    // 14, 12, 10, 8, 6, 4 waiting: shut; 2 waiting beside 2 running: open; empty: open
    expect(verdicts).toEqual([false, false, false, false, false, false, true, true])
  })

  test('steps held back by their exclusive group are not the test line', () => {
    const apple = [
      holder('iris-apple', 1),
      ...['shutterflow-apple', 'ntfy-mac-apple', 'weatherorb apple'].map((name) => ({
        ...waiter(name, 5),
        whyKind: 'class' as const,
      })),
    ]
    expect(testLineOf(apple, T)).toEqual({ waiters: 0, holders: 1, medianWaitMs: 0 })
  })

  test('steps a step host could run are not the test line: with the load clear the lead aim still climbs', () => {
    const rows = [
      holder('p unit', 1),
      ...Array.from({ length: 12 }, (_, i) => slotRow(`p check ${i}`, { requestedAt: ago(30), mayLeave: true })),
    ]
    const tests = { ...testLineOf(rows, T), stepMs: 24_610 }
    expect(tests.waiters).toBe(0)
    const loadTrip = { tripped: false } satisfies LoadTrip
    let state = null as LeadAim | null
    for (let minute = 0; minute < 4; minute++) {
      const at = new Date(T.getTime() + minute * 60_000)
      state = leadAimStep(state, {
        at,
        tests,
        loadTrip,
        loadCeiling: 36,
        running: state?.target ?? 19,
        waiting: 5,
      }).state
    }
    expect(state?.target).toBeGreaterThan(19)
  })

  test('the slot aim counts a step that waited out its host wait, not one held for a host or by the limit', () => {
    const rows = [
      slotRow('p unit', { mayLeave: true, whyKind: 'slots' }),
      slotRow('p check', { mayLeave: true, whyKind: 'host' }),
      slotRow('p e2e', { mayLeave: true, whyKind: 'limit' }),
      slotRow('p sim', { whyKind: 'slots' }),
    ]
    expect(slotCounts(rows, T)).toEqual({ holders: 0, waiters: 2, leaving: 1 })
  })

  test('a fix is never kept out by the line', () => {
    const urgent = { ...replayed(24, line), candidate: { issue: id(1), urgent: true, since: null } }
    expect(checkAdmission(urgent).admit).toBe(true)
  })

  test('with an empty line and an idle host it admits beyond the 24 of that evening: no account closes by a count', () => {
    const empty = { waiters: 0, holders: 0, medianWaitMs: 0, stepMs: 24_610 }
    let running = 24
    while (checkAdmission(replayed(running, empty, 2)).admit && running < 60) running += 1
    expect(running).toBe(60)
  })

  test('a short line, or waits shorter than a step, keep nobody out', () => {
    expect(lineRefusal({ waiters: 3, holders: 3, medianWaitMs: 600_000, stepMs: 30_000 })).toBeNull()
    expect(lineRefusal({ waiters: 9, holders: 2, medianWaitMs: 20_000, stepMs: 30_000 })).toBeNull()
    expect(lineRefusal({ waiters: 9, holders: 2, medianWaitMs: 600_000, stepMs: null })).toBeNull()
    expect(lineRefusal({ waiters: 3, holders: 2, medianWaitMs: 31_000, stepMs: 30_000 })).not.toBeNull()
  })
})

describe('the load tripwire', () => {
  const samples = (loads: (number | null)[], gapMin = 1) =>
    loads.map((load, i) => ({ at: new Date(T.getTime() - i * gapMin * 60_000), load }))

  test('trips after five minute samples on end over the ceiling, and the reading now still over it', () => {
    expect(loadTrip(samples([41, 40, 39, 38, 37]), 36, T, 42)).toEqual({ tripped: true, loads: [41, 40, 39, 38, 37] })
  })

  test('a reading back under the ceiling does not clear it: it is held until three samples are at 3/4 of the ceiling or under', () => {
    expect(loadTrip(samples([41, 40, 39, 38, 37]), 36, T, 20)).toEqual({
      tripped: true,
      loads: [41, 40, 39, 38, 37],
      held: true,
    })
    // the dip of 2026-11-22 01:04: one sample at 35 after a run over the ceiling
    expect(loadTrip(samples([35, 44, 43, 41, 40, 39, 38]), 36, T, 35)).toMatchObject({ tripped: true, held: true })
    expect(loadTrip(samples([30, 31, 44, 43, 41, 40, 39, 38]), 36, T, 30)).toMatchObject({ tripped: true, held: true })
    expect(loadTrip(samples([26, 27, 22, 44, 43, 41, 40, 39, 38]), 36, T, 26)).toEqual({ tripped: false })
    // two calm minutes, then the load climbs again: still the same trip
    expect(loadTrip(samples([40, 20, 25, 44, 43, 41, 40, 39, 38]), 36, T, 40)).toMatchObject({ tripped: true })
  })

  test('a trip is replayed over the unbroken run of samples only', () => {
    const gap = [
      ...samples([30, 31, 32, 33, 34]),
      { at: new Date(T.getTime() - 20 * 60_000), load: 50 },
      ...[1, 2, 3, 4, 5, 6].map((i) => ({ at: new Date(T.getTime() - (20 + i) * 60_000), load: 50 })),
    ]
    expect(loadTrip(gap, 36, T, 30)).toEqual({ tripped: false })
  })

  test('a peak, or four minutes over it, trips nothing: the longest run over the ceiling in three days was four', () => {
    expect(loadTrip(samples([68, 20, 18, 15, 12]), 36, T, 68)).toEqual({ tripped: false })
    expect(loadTrip(samples([48, 45, 40, 39, 30]), 36, T, 48)).toEqual({ tripped: false })
  })

  test('the reading now is the fifth sample when the newest recorded one is 30 seconds old or more (issue 8013)', () => {
    const lagging = samples([62, 113, 150, 122]).map((s) => ({ ...s, at: new Date(s.at.getTime() - 60_000) }))
    expect(loadTrip(lagging, 36, T, 36.3)).toEqual({ tripped: true, loads: [36.3, 62, 113, 150, 122] })
    // a recent sample stands in for the reading now: four samples stay too few
    expect(loadTrip(samples([62, 113, 150, 122]), 36, T, 36.3)).toBeNull()
    // the live reading under the ceiling trips nothing
    expect(loadTrip(lagging, 36, T, 35)).toEqual({ tripped: false })
  })

  test('too few or stale samples are no reading: the caller falls back to the instant', () => {
    expect(loadTrip(samples([41, 40, 39, 38]), 36, T, 42)).toBeNull()
    expect(loadTrip(samples([41, 40, 39, 38, 37], 3), 36, T, 42)).toBeNull()
    expect(loadTrip(samples([41, 40, null, 38, 37]), 36, T, 42)).toBeNull()
  })

  test('the lead admission waits on a trip, not on one peak', () => {
    const idle = { waiters: 0, holders: 0, medianWaitMs: 0, stepMs: 24_610 }
    expect(checkAdmission({ ...replayed(10, idle, 66), loadTrip: { tripped: false } }).admit).toBe(true)
    const tripped = checkAdmission({
      ...replayed(10, idle, 66),
      loadTrip: { tripped: true, loads: [66, 50, 48, 40, 37] },
    })
    expect(tripped).toMatchObject({ admit: false, refusal: { kind: 'load' } })
    // no samples: the instant against the ceiling, as before
    expect(checkAdmission({ ...replayed(10, idle, 66), loadTrip: null }).admit).toBe(false)
  })
})

describe('the slot grant packs by measured cores and memory', () => {
  /** 12 cores, base 2 and up to 8 slots under the aim, 20 GiB free */
  const fit = (over: Partial<SlotFit> = {}): SlotFit => ({
    peakMib: 512,
    freeMib: 20_480,
    growthMib: 0,
    max: 8,
    loadOk: true,
    headroomMib: 2_621,
    cores: 12,
    ...over,
  })
  const size = {
    heavy: { mib: 7_546, cores: 9 },
    light: { mib: 512, cores: 0.5 },
  }
  const sized = (names: Record<string, keyof typeof size>) => ({
    peakById: new Map(Object.entries(names).map(([name, kind]) => [name, size[kind].mib])),
    coresById: new Map(Object.entries(names).map(([name, kind]) => [name, size[kind].cores])),
  })
  const names = { heavy2: 'heavy', l1: 'light', l2: 'light', l3: 'light' } as const

  test('several light steps run beside one heavy one; a second heavy one waits for cores and is passed', () => {
    // running: one heavy step (9 cores) and one light (0.5)
    const rows = [
      holder('heavy1', 1),
      holder('light0', 2),
      waiter('heavy2', 3),
      waiter('l1', 2),
      waiter('l2', 1),
      waiter('l3', 0.5),
    ]
    const call = (name: keyof typeof names, held: number, list: SlotRow[]) =>
      touchSlots(
        list,
        {
          id: name,
          name,
          slots: 2,
          runMs: 1_800_000,
          fit: fit({
            ...sized(names),
            peakMib: size[names[name]].mib,
            stepCores: size[names[name]].cores,
            heldCores: held,
          }),
        },
        T,
      )
    const heavy = call('heavy2', 9.5, rows)
    expect(heavy.view).toMatchObject({ granted: false })
    expect(heavy.view.why).toBe(
      'waiting for cores: needs 9, the 2 running steps are learned to take 9.5 of the 12 cores',
    )
    let list = heavy.rows
    let held = 9.5
    for (const name of ['l1', 'l2', 'l3'] as const) {
      const light = call(name, held, list)
      expect(light.view).toMatchObject({ granted: true })
      list = light.rows
      held += 0.5
    }
    expect(list.filter((r) => r.slot !== null).map((r) => r.name)).toEqual(['heavy1', 'light0', 'l1', 'l2', 'l3'])
    // the heavy step that was passed is marked so: it holds the line once the window is over
    expect(list.find((r) => r.name === 'heavy2')?.passedBy).toBe('l1')
  })

  test('memory is packed too: a light step that does not fit the free memory waits for it', () => {
    const rows = [holder('heavy1', 1), holder('light0', 2), waiter('big', 1)]
    const big = touchSlots(
      rows,
      {
        id: 'big',
        name: 'big',
        slots: 2,
        runMs: 1_800_000,
        fit: fit({ peakMib: 19_000, stepCores: 0.5, heldCores: 1 }),
      },
      T,
    )
    expect(big.view).toMatchObject({ granted: false })
    expect(big.view.why).toContain('waiting for memory')
  })

  test('the base slots are kept whatever the cores: the first two steps always run', () => {
    const one = touchSlots(
      [holder('heavy1', 1)],
      {
        id: 'heavy2',
        name: 'heavy2',
        slots: 2,
        runMs: 1_800_000,
        fit: fit({ peakMib: 7_546, stepCores: 9, heldCores: 9 }),
      },
      T,
    )
    expect(one.view.granted).toBe(true)
  })

  test('learned cores are the p80 of the runs, the learned run their median', () => {
    const runs = [1, 2, 3, 4, 10].map((cores, i) => ({ cores, durationMs: (i + 1) * 60_000 }))
    expect(learnedCores(runs)).toBe(4)
    expect(learnedRunMs(runs)).toBe(180_000)
    expect(learnedCores([{ cores: null }])).toBeNull()
  })
})

describe('the Apple build is one exclusive group', () => {
  const call = (list: SlotRow[], name: string, cwd: string, at = T) =>
    touchSlots(
      list,
      {
        id: name,
        name,
        cwd,
        slots: 4,
        runMs: 1_800_000,
        fit: { peakMib: 2_048, freeMib: 20_480, growthMib: 0, max: 8, loadOk: true, headroomMib: 2_621 },
      },
      at,
    )

  test('the names the Apple slot gives every xcodebuild are the class; nothing else is', () => {
    expect(['iris-apple', 'shutterflow-apple', 'ntfy-mac-apple', 'weatherorb apple'].map(exclusiveStepOf)).toEqual([
      'apple',
      'apple',
      'apple',
      'apple',
    ])
    expect(['shutterflow cargo test', 'pineapple', 'basalt-ui unit'].map(exclusiveStepOf)).toEqual([null, null, null])
  })

  test("iris's and shutterflow's Apple builds draw from one class: the second waits while others pass it, and runs once the first ends", () => {
    const iris = call([], 'iris-apple', '/src/iris')
    expect(iris.view.granted).toBe(true)
    const shutterflow = call(iris.rows, 'shutterflow-apple', '/src/shutterflow')
    expect(shutterflow.view).toMatchObject({ granted: false })
    expect(shutterflow.view.why).toBe('an exclusive apple step holds a slot: one at a time, whichever repo runs it')
    // a slot is free: a step that asked after it passes it
    const unit = call(shutterflow.rows, 'basalt-ui unit', '/src/basalt-ui', new Date(T.getTime() + 1000))
    expect(unit.view.granted).toBe(true)
    // and goes on passing it past the pass window: the line standing still frees the class no sooner
    const longPassed = [
      holder('iris-apple', 1),
      slotRow('shutterflow-apple', { requestedAt: ago(12), passedAt: ago(11), passedBy: 'basalt-ui unit' }),
    ]
    expect(call(longPassed, 'dotfiles make check', '/src/dotfiles').view.granted).toBe(true)
    const after = call(
      releaseSlot(unit.rows, 'iris-apple').rows,
      'shutterflow-apple',
      '/src/shutterflow',
      new Date(T.getTime() + 2000),
    )
    expect(after.view.granted).toBe(true)
  })

  test('an Apple step holds the host lock while it asks, so the load holds it nowhere; memory, swap and a second one still do', () => {
    const busy: SlotFit = {
      peakMib: 2_048,
      freeMib: 20_480,
      growthMib: 0,
      max: 8,
      loadOk: false,
      loadTripped: true,
      load: 80,
      extraLoad: 36,
      headroomMib: 2_621,
    }
    const ask = (name: string, rows: SlotRow[], over: Partial<SlotFit> = {}) =>
      touchSlots(rows, { id: name, name, slots: 2, runMs: 1_800_000, fit: { ...busy, ...over } }, T).view
    const full = [holder('unit1', 1), holder('unit2', 2)]
    expect(ask('basalt-ui unit', full)).toMatchObject({ granted: false })
    expect(ask('iris-apple', full).granted).toBe(true)
    const justOne = [{ ...holder('unit1', 1), grantedAt: T }]
    // below the base while the tripwire holds, and on a load just under it with fresh steps not read yet
    expect(ask('basalt-ui unit', justOne).granted).toBe(false)
    expect(ask('iris-apple', justOne).granted).toBe(true)
    expect(ask('iris-apple', full, { loadOk: true, loadTripped: false, load: 36.1 }).granted).toBe(true)
    // a waiter the load has held past the pass window reserves nothing against it, and its grant paces no other step
    const passed = waiter('unsized', 12)
    expect(ask('iris-apple', [...full, { ...passed, passedAt: ago(11), passedBy: 'iris-apple' }]).granted).toBe(true)
    const appleFresh = [{ ...holder('shutterflow-apple', 1), grantedAt: T }]
    expect(ask('basalt-ui unit', appleFresh).granted).toBe(true)
    expect(ask('iris-apple', full, { freeMib: 3_000 }).why).toContain('waiting for memory')
    expect(ask('iris-apple', full, { swapGrowing: true }).why).toContain('swap in use is growing')
    expect(ask('iris-apple', [...full, holder('shutterflow-apple', 3)]).why).toContain('an exclusive apple step')
  })
})

describe('a held trip with the load back at its release line (NL91)', () => {
  const held: SlotFit = {
    peakMib: 512,
    freeMib: 20_480,
    growthMib: 0,
    max: 8,
    loadOk: false,
    loadTripped: true,
    loadEasing: true,
    load: 20,
    extraLoad: 36,
    headroomMib: 0,
  }
  const full = [holder('unit1', 1), holder('unit2', 2)]
  const ask = (rows: SlotRow[], over: Partial<SlotFit> = {}) =>
    touchSlots(rows, { id: 'mine', name: 'p check', slots: 2, runMs: 1_800_000, fit: { ...held, ...over } }, T).view

  test('one step a minute starts beyond the base; a second one waits', () => {
    expect(ask(full).granted).toBe(true)
    expect(ask([...full, { ...holder('unit3', 3), grantedAt: T }])).toMatchObject({ granted: false })
    expect(ask([...full, { ...holder('unit3', 3), grantedAt: ago(2) }]).granted).toBe(true)
  })

  test('a base slot too, though another step started in the last five minutes', () => {
    const one = [{ ...holder('unit1', 1), grantedAt: ago(2) }]
    expect(ask(one).granted).toBe(true)
    expect(ask(one, { loadEasing: false }).granted).toBe(false)
  })

  test('the memory still holds it', () => {
    expect(ask(full, { freeMib: 256 }).why).toContain('waiting for memory')
  })

  test('it eases only a held trip at the release line', () => {
    const trip: LoadTrip = { tripped: true, loads: [20], held: true }
    expect(tripEases(trip, 27, 36)).toBe(true)
    expect(tripEases(trip, 28, 36)).toBe(false)
    expect(tripEases(trip, null, 36)).toBe(false)
    expect(tripEases({ tripped: true, loads: [40] }, 20, 36)).toBe(false)
    expect(tripEases({ tripped: false }, 20, 36)).toBe(false)
  })

  test('the placement reads the same gate', () => {
    const gate = { holders: 3, base: 2, tripped: true, loadOk: false, load: 20, ceiling: 36, recent: 1 }
    expect(loadGateOver({ ...gate, easing: true, fresh: 0 })).toBe(false)
    expect(loadGateOver({ ...gate, easing: true, fresh: 1 })).toBe(true)
    expect(loadGateOver({ ...gate, fresh: 0 })).toBe(true)
  })
})

describe("the merge window's step", () => {
  const busy: SlotFit = {
    peakMib: 2_048,
    freeMib: 20_480,
    growthMib: 0,
    max: 8,
    loadOk: false,
    loadTripped: true,
    load: 80,
    extraLoad: 36,
    headroomMib: 2_621,
  }
  const full = [holder('unit1', 1), holder('unit2', 2)]
  const ask = (rows: SlotRow[], window: boolean, over: Partial<SlotFit> = {}) =>
    touchSlots(rows, { id: 'mine', name: 'p check', slots: 2, runMs: 1_800_000, window, fit: { ...busy, ...over } }, T)

  test('with the tripwire on and a load of 80 it is granted and an ordinary step is not', () => {
    expect(ask(full, false).view.granted).toBe(false)
    expect(ask(full, true).view.granted).toBe(true)
  })

  test('it goes to the front of the line, past two earlier waiters', () => {
    const rows = [...full, waiter('q unit', 12), waiter('r unit', 5)]
    const sized = {
      peakById: new Map([
        ['q unit', 512],
        ['r unit', 512],
      ]),
    }
    const ordinary = ask(rows, false, { loadOk: true, loadTripped: false, load: 1, ...sized })
    expect(ordinary.view.why).toContain('2 ahead in line')
    const mine = ask(rows, true)
    expect(mine.view).toMatchObject({ granted: true, ahead: 0 })
    expect(mine.rows.filter((row) => row.passedAt !== null)).toEqual([])
  })

  test('memory, swap, the cores and the slot count still hold it', () => {
    expect(ask(full, true, { freeMib: 3_000, growthMib: 2_000 }).view.why).toContain('waiting for memory')
    expect(ask(full, true, { swapGrowing: true }).view.why).toContain('swap in use is growing')
    expect(ask(full, true, { cores: 12, heldCores: 12 }).view.why).toContain('waiting for cores')
    expect(ask(full, true, { max: 2 }).view.why).toBe('all 2 slots are busy')
  })

  test('a waiter the load holds reserves nothing against it, and its grant paces no other step', () => {
    const passed = { ...waiter('q unit', 12), passedAt: ago(11), passedBy: 'p check' }
    expect(ask([...full, passed], true).view.granted).toBe(true)
    const fresh = [{ ...holder('p check', 1), grantedAt: T, window: true }]
    const other = touchSlots(fresh, { id: 'o', name: 'q unit', slots: 2, runMs: 1_800_000, fit: busy }, T)
    expect(other.view.granted).toBe(true)
  })

  test('it is believed for one step of a project whose window is held, or of any when nobody can tell', () => {
    const projectOf = (row: SlotRow) => row.name.split(' ')[0]
    const believed = (held: ReadonlySet<string> | null, rows: SlotRow[] = []) =>
      windowStepOf({ id: 'mine', project: 'p', held, rows, projectOf })
    expect(believed(new Set(['p']))).toBe(true)
    expect(believed(new Set(['q']))).toBe(false)
    expect(believed(null)).toBe(true)
    const first = { ...holder('p check', 1), window: true }
    expect(believed(new Set(['p']), [first])).toBe(false)
    expect(believed(null, [first])).toBe(false)
    expect(believed(new Set(['p']), [{ ...first, name: 'q check' }])).toBe(true)
    expect(windowStepOf({ id: 'mine', project: undefined, held: null, rows: [], projectOf })).toBe(false)
  })
})

describe('the line is ordered for throughput', () => {
  test('a short step passes a long one that asked a little earlier; one that asked long before is not passed', () => {
    const runs = new Map<string, number | null>([
      ['long', 10 * 60_000],
      ['short', 30_000],
      ['early-long', 10 * 60_000],
    ])
    const order = lineOrder([waiter('long', 2), waiter('short', 1)], runs).map((r) => r.name)
    expect(order).toEqual(['short', 'long'])
    // asked 12 minutes ago for a 10-minute step: its place (2 min ago) is before anything that asks now
    const aged = lineOrder([waiter('early-long', 12), waiter('short', 0)], runs).map((r) => r.name)
    expect(aged).toEqual(['early-long', 'short'])
  })

  test('a step with no learned run takes the median of the line; with none learned the order is the order of asking', () => {
    const runs = new Map<string, number | null>([
      ['a', 60_000],
      ['b', 120_000],
      ['c', 600_000],
    ])
    const order = lineOrder([waiter('new', 3), waiter('a', 1), waiter('b', 2.5), waiter('c', 4)], runs).map(
      (r) => r.name,
    )
    // places: new -3+2 = -1, a -1+1 = 0, b -2.5+2 = -0.5, c -4+10 = 6
    expect(order).toEqual(['new', 'b', 'a', 'c'])
    expect(lineOrder([waiter('y', 1), waiter('x', 2)]).map((r) => r.name)).toEqual(['x', 'y'])
  })
})

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0
}
