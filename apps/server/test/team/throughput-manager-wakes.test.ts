import { describe, expect, test } from 'bun:test'
import { type TeamLoopDeps, teamWakePass } from '../../src/app/loops/team.ts'
import { lookWakes, type ThroughputFacts } from '../../src/domains/team/throughput-manager-wakes.ts'
import { beginShift } from '../../src/domains/team/wakes.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { key } from '../../src/kernel/keys.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute)
const MEMBER = 'throughput-manager'

/** Three judged hours of one limit, newest first. */
const judged = (now: Date, kind = 'memory', project: string | null = null) =>
  [2, 3, 4].map((ago) => ({ hour: new Date(now.getTime() - ago * HOUR), kind, project }))

function world() {
  const store = memoryTeamStore()
  const clock = fixedClock(local(7, 12))
  const facts: ThroughputFacts = {
    waitMinutes: 0,
    lowAimMinutes: 0,
    hours: [],
    cures: [],
    waiting: [],
    redTests: [],
    movableHours: 0,
    hosts: [],
    ciCost: [],
  }
  const look = { changeDue: false, limitNamed: false }
  const unread = async (): Promise<never> => {
    throw new Error('a Queue Manager read for the Throughput Manager alone')
  }
  const deps: TeamLoopDeps = {
    members: [MEMBER],
    uow: {
      run: async (work) =>
        work({
          team: store,
          capacity: {
            latestReadings: unread,
            leadAim: unread,
            claims: unread,
            restingLeads: unread,
            claimedWorktrees: unread,
          },
        }),
      inTransaction: () => false,
    },
    clock,
    wakesPerDay: 12,
    checkBudget: async () => {},
    errands: unread,
    handedBack: unread,
    lastReadyAt: unread,
    staleWaits: unread,
    openMatters: unread,
    throughputFacts: async () => facts,
    lookFacts: async () => look,
  }
  const pass = async (sweep = true) => {
    const out = await teamWakePass(deps, sweep)
    if (!out.ok) throw new Error(out.error.detail)
    return out.value.woke
  }
  const later = (ms: number) => clock.set(new Date(clock.now().getTime() + ms))
  const reasons = () =>
    store.rows.flatMap((event) =>
      event.kind.startsWith('wake_') ? [(event.payload as { reason: string }).reason] : [],
    )
  return { store, clock, deps, facts, look, pass, later, reasons }
}

describe('steps wait', () => {
  test('just under 240 minutes wakes nothing, at 240 once, then once in six hours', async () => {
    const w = world()
    w.facts.waitMinutes = 239.9
    expect(await w.pass()).toBe(0)
    w.facts.waitMinutes = 240
    expect(await w.pass()).toBe(1)
    w.later(MINUTE)
    expect(await w.pass()).toBe(0)
    w.later(6 * HOUR - 2 * MINUTE)
    expect(await w.pass()).toBe(0)
    w.later(MINUTE)
    expect(await w.pass()).toBe(1)
  })

  test('a low slot aim with a step waiting wakes at ten minutes of the hour', async () => {
    const w = world()
    w.facts.lowAimMinutes = 9
    expect(await w.pass()).toBe(0)
    w.facts.lowAimMinutes = 10
    expect(await w.pass()).toBe(1)
    expect(await w.pass()).toBe(0)
  })

  test('the sweep alone checks', async () => {
    const w = world()
    w.facts.waitMinutes = 400
    expect(await w.pass(false)).toBe(0)
  })

  test('26 December, ten hours over the line, is at most six wakes', async () => {
    // step wait on the mini per hour of that day, and the hours whose slot aim alone was over the line
    const minutes = [15, 60, 39, 60, 38, 59, 41, 0, 53, 72, 168, 129, 32, 125, 268, 323, 166, 284, 282, 407, 276, 291]
    const aimed = new Set([10, 11, 22])
    const w = world()
    let woke = 0
    for (const [hour, waited] of [...minutes, 201, 127].entries()) {
      w.clock.set(local(26, hour))
      w.facts.waitMinutes = waited
      w.facts.lowAimMinutes = aimed.has(hour) ? 10 : 0
      woke += await w.pass()
    }
    expect(woke).toBeGreaterThan(0)
    expect(woke).toBeLessThanOrEqual(6)
  })
})

describe('a limit without a repair', () => {
  test('two hours running wake nothing, three wake once a day', async () => {
    const w = world()
    w.facts.hours = judged(w.clock.now()).slice(0, 2)
    expect(await w.pass()).toBe(0)
    w.facts.hours = judged(w.clock.now())
    expect(await w.pass()).toBe(1)
    expect(await w.pass()).toBe(0)
    w.clock.set(local(8, 12))
    w.facts.hours = judged(w.clock.now())
    expect(await w.pass()).toBe(1)
  })

  test('each limit and project has its own wake', async () => {
    const w = world()
    for (const project of ['one', 'two']) {
      w.facts.hours = judged(w.clock.now(), 'merge', project)
      expect(await w.pass()).toBe(1)
    }
  })

  test('a gap, a mixed hour, a stale verdict, no curable kind or an open cure wake nothing', async () => {
    const w = world()
    const hours = judged(w.clock.now())
    const [first, second, third] = hours as [(typeof hours)[0], (typeof hours)[0], (typeof hours)[0]]
    for (const none of [
      [first, second, { ...third, hour: new Date(third.hour.getTime() - HOUR) }],
      [first, second, { ...third, kind: 'ci' }],
      judged(new Date(w.clock.now().getTime() - 4 * HOUR)),
      judged(w.clock.now(), 'idle'),
    ]) {
      w.facts.hours = none
      expect(await w.pass()).toBe(0)
    }
    w.facts.hours = judged(w.clock.now(), 'merge', 'one')
    w.facts.cures = [{ kind: 'merge', project: null }]
    expect(await w.pass()).toBe(0)
    w.facts.cures = [{ kind: 'merge', project: 'two' }]
    expect(await w.pass()).toBe(1)
  })
})

describe('a young repair without a verdict', () => {
  const repair = { repair: 'issue_1', from: local(8, 9) }

  test('it holds its own limit and project, no other', async () => {
    const w = world()
    w.facts.waiting = [{ ...repair, kind: 'merge', project: 'one' }]
    w.facts.hours = judged(w.clock.now(), 'merge', 'one')
    expect(await w.pass()).toBe(0)
    w.facts.hours = judged(w.clock.now(), 'merge', 'two')
    expect(await w.pass()).toBe(1)
    w.facts.hours = judged(w.clock.now())
    expect(await w.pass()).toBe(1)
  })
})

describe('one test red on many branches', () => {
  const red = (branches: number) => [{ repo: 'app', suite: 'unit', name: 'adds', branches }]

  test('four branches wake nothing, five once in three days', async () => {
    const w = world()
    w.facts.redTests = red(4)
    expect(await w.pass()).toBe(0)
    w.facts.redTests = red(5)
    expect(await w.pass()).toBe(1)
    w.later(72 * HOUR - MINUTE)
    expect(await w.pass()).toBe(0)
    w.later(MINUTE)
    expect(await w.pass()).toBe(1)
    expect(w.reasons()[0]).toBe('one test was red on 5 branches within 24 hours')
  })
})

describe('what a key and a failure hold', () => {
  test('a wake key names no repo, test or project', async () => {
    const w = world()
    w.facts.redTests = [{ repo: 'secret-repo', suite: 'secret-suite', name: 'secret test', branches: 5 }]
    w.facts.hours = judged(w.clock.now(), 'merge', 'secret-project')
    expect(await w.pass()).toBe(2)
    expect(JSON.stringify(w.store.rows)).not.toContain('secret')
  })

  test("the Queue Manager's failed read costs the Throughput Manager no wake", async () => {
    const w = world()
    w.facts.waitMinutes = 300
    const both: TeamLoopDeps = { ...w.deps, members: ['queue-manager', MEMBER] }
    await expect(teamWakePass(both, true)).rejects.toThrow('a Queue Manager read')
    expect(w.reasons()).toEqual(['steps waited 300 minutes on the mini in the last hour'])
  })
})

describe('the daily look', () => {
  test('taken from 08:00 until 10:00, only with something to look at, once a day', async () => {
    const w = world()
    w.clock.set(local(8, 8))
    expect(await w.pass()).toBe(0)
    w.look.changeDue = true
    w.clock.set(local(8, 7, 59))
    expect(await w.pass()).toBe(0)
    w.clock.set(local(8, 10))
    expect(await w.pass()).toBe(0)
    w.clock.set(local(8, 9, 59))
    expect(await w.pass()).toBe(1)
    expect(await w.pass()).toBe(0)
  })

  test('a limit named in the last day is enough', () => {
    expect(lookWakes({ now: local(8, 8), changeDue: false, limitNamed: true })).toHaveLength(1)
  })
})

describe('at once', () => {
  test('a failed shift wakes it on any pass, once, and the retry failing wakes nothing', async () => {
    const w = world()
    const fail = (shift: string) =>
      w.store.append({
        key: key('shift', MEMBER, shift, 'logged'),
        member: MEMBER,
        at: w.clock.now(),
        kind: 'shift_logged',
        payload: { shift, endState: 'failed', line: 'hung', issues: [] },
      })
    await fail('1')
    expect(await w.pass(false)).toBe(1)
    expect(await w.pass(false)).toBe(0)
    const begun = beginShift(w.store.rows, { member: MEMBER, shift: '2', now: w.clock.now(), cap: 12 })
    if (!begun) throw new Error('no shift due')
    await w.store.append(begun.event)
    await fail('2')
    expect(await w.pass()).toBe(0)
  })

  test('a sweep read that fails holds back no failed-shift wake', async () => {
    const w = world()
    await w.store.append({
      key: key('shift', MEMBER, '1', 'logged'),
      member: MEMBER,
      at: w.clock.now(),
      kind: 'shift_logged',
      payload: { shift: '1', endState: 'failed', line: 'hung', issues: [] },
    })
    const broken: TeamLoopDeps = {
      ...w.deps,
      throughputFacts: async () => {
        throw new Error('the read timed out')
      },
    }
    await expect(teamWakePass(broken, true)).rejects.toThrow('timed out')
    expect(w.reasons()).toEqual(['its shift 1 failed'])
  })

  test("an owner note and the Queue Manager's failed shift wake it not", async () => {
    const w = world()
    await w.store.append({
      key: key('note', 'n1'),
      member: 'owner',
      at: w.clock.now(),
      kind: 'noted',
      payload: { text: 'look' },
    })
    await w.store.append({
      key: key('shift', 'queue-manager', '1', 'logged'),
      member: 'queue-manager',
      at: w.clock.now(),
      kind: 'shift_logged',
      payload: { shift: '1', endState: 'failed', line: 'hung', issues: [] },
    })
    expect(await w.pass()).toBe(0)
  })
})

describe('work another machine could take', () => {
  /** the night of 30 December: the mini full of movable work, the VPS and the MacBook under 20% busy */
  const night = (w: ReturnType<typeof world>) => {
    w.facts.movableHours = 12
    w.facts.hosts = [
      { busyPct: 15, servingMinutes: 600 },
      { busyPct: 18, servingMinutes: 500 },
    ]
  }

  test('the night of 30 December wakes once, and not twice in 24 hours', async () => {
    const w = world()
    night(w)
    expect(await w.pass()).toBe(1)
    w.later(24 * HOUR - MINUTE)
    expect(await w.pass()).toBe(0)
    w.later(MINUTE)
    expect(await w.pass()).toBe(1)
  })

  test('under 6 hours, busy hosts and a host that did not serve wake nothing', async () => {
    const w = world()
    night(w)
    w.facts.movableHours = 5.9
    expect(await w.pass()).toBe(0)
    w.facts.movableHours = 12
    // a MacBook that is away serves no minute
    w.facts.hosts = [
      { busyPct: 70, servingMinutes: 600 },
      { busyPct: null, servingMinutes: 0 },
      { busyPct: 2, servingMinutes: 30 },
    ]
    expect(await w.pass()).toBe(0)
  })
})

describe('CI minutes per shipped change', () => {
  const cost = { repo: 'a', ships: 5, perShip: 180, median: 99 }

  test('grown over 1.3 times wakes once in three days for each repo', async () => {
    const w = world()
    w.facts.ciCost = [cost]
    expect(await w.pass()).toBe(1)
    w.later(72 * HOUR - MINUTE)
    expect(await w.pass()).toBe(0)
    w.facts.ciCost = [cost, { ...cost, repo: 'b' }]
    expect(await w.pass()).toBe(1)
    w.later(MINUTE)
    expect(await w.pass()).toBe(1)
  })

  test('a small repo, a day without ships, no baseline and a small growth wake nothing', async () => {
    const w = world()
    w.facts.ciCost = [
      { ...cost, ships: 4 },
      { ...cost, repo: 'b', ships: 0, perShip: null },
      { ...cost, repo: 'c', median: null },
      { ...cost, repo: 'd', perShip: 128 },
    ]
    expect(await w.pass()).toBe(0)
  })

  test('grown by under 30 runner minutes in the day wakes nothing', async () => {
    const w = world()
    w.facts.ciCost = [
      { repo: 'a', ships: 6, perShip: 1.5, median: 1 },
      { repo: 'b', ships: 6, perShip: 11.9, median: 7 },
    ]
    expect(await w.pass()).toBe(0)
    w.facts.ciCost = [{ repo: 'c', ships: 6, perShip: 13, median: 7 }]
    expect(await w.pass()).toBe(1)
  })
})
