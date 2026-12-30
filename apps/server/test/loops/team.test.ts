import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import {
  readThroughputFacts,
  returnWakePass,
  teamLoop,
  type TeamLoopDeps,
  teamWakePass,
} from '../../src/app/loops/team.ts'
import { registerVisit, type VisitMarker, type VisitStore } from '../../src/app/visit.ts'
import type { AccountReading } from '../../src/domains/capacity/accounts.ts'
import type { ReachedErrand } from '../../src/domains/improve/errand-repeats.ts'
import type { FiledIssue } from '../../src/domains/team/queue-manager-wakes.ts'
import { wakesToday } from '../../src/domains/team/record.ts'
import { beginShift } from '../../src/domains/team/wakes.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { key } from '../../src/kernel/keys.ts'
import { cureLines, openCures } from '../../src/app/next-cure.ts'
import { throughputSweepWakes } from '../../src/domains/team/throughput-manager-wakes.ts'
import { readFiledSince, readLastReadyAt, readLookFacts, readStepAndTestFacts } from '../../src/read/team-wake-facts.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** A host-local time: the wake keys carry the host's day, so a test never names a zone. */
const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute)
const START = local(7, 0)

const reading = (over: Partial<AccountReading> = {}): AccountReading => ({
  account: 'one',
  readAt: START,
  sampledAt: START,
  enabled: true,
  authOk: true,
  fiveHourUsed: 10,
  weeklyUsed: 10,
  fiveHourResetsAt: null,
  weeklyResetsAt: null,
  exhaustedUntil: null,
  open: true,
  position: 1,
  reason: 'first',
  closedWhy: null,
  opensAt: null,
  wallResetAt: null,
  ...over,
})

const errand = (id: string, raisedAt: Date, over: Partial<ReachedErrand> = {}): ReachedErrand => ({
  id,
  summary: 'sign in to the registry',
  matchKey: 'need:app:registry-login',
  repo: 'app',
  raisedAt,
  open: true,
  reachedAt: raisedAt,
  ...over,
})

const filedAt = (n: number, at: Date, over: Partial<FiledIssue> = {}): FiledIssue => ({
  issue: `issue_${n}`,
  repo: 'app',
  finder: null,
  plan: null,
  at,
  ...over,
})

function world() {
  const store = memoryTeamStore()
  const clock = fixedClock(START)
  const facts = {
    errands: [] as ReachedErrand[],
    filed: [] as FiledIssue[],
    stale: [] as { issue: string; hours: number }[],
    /** null: never; 'now': an Issue is ready */
    lastReady: 'now' as Date | 'now' | null,
    room: true,
    /** leads running against a lead aim of 4 */
    leads: 1,
    /** what is open with the owner */
    matters: 0,
  }
  const deps: TeamLoopDeps = {
    members: ['queue-manager'],
    throughputFacts: async () => {
      throw new Error('the Queue Manager alone reads no throughput facts')
    },
    lookFacts: async () => ({ changeDue: true, limitNamed: true }),
    handedBack: async () => [],
    uow: {
      run: async (work) =>
        work({
          team: store,
          capacity: {
            latestReadings: async () => [reading({ readAt: clock.now(), sampledAt: clock.now(), open: facts.room })],
            leadAim: async () => ({ target: 4, since: null }),
            claims: async () => Array.from({ length: facts.leads }, () => ({}) as never),
            restingLeads: async () => new Set(),
          },
        }),
      inTransaction: () => false,
    },
    clock,
    wakesPerDay: 12,
    checkBudget: async () => {},
    errands: async () => facts.errands,
    filedSince: async (since) => facts.filed.filter((issue) => issue.at > since),
    lastReadyAt: async (now) => (facts.lastReady === 'now' ? now : facts.lastReady),
    staleWaits: async () => facts.stale,
    openMatters: async () => facts.matters,
  }
  const wakes = () =>
    store.rows.flatMap((event) =>
      event.kind === 'wake_queued' || event.kind === 'wake_folded' || event.kind === 'wake_capped'
        ? [{ wake: event.payload.wake, reason: event.payload.reason }]
        : [],
    )
  /** The loop as the server would run it: a pass a minute from now for `ms`. */
  const spec = teamLoop({ intervalMs: MINUTE, said: () => {} }, deps)
  const run = async (ms: number) => {
    for (let done = 0; done < ms; done += MINUTE) {
      const out = await spec.run()
      if (!out.ok) throw new Error(out.error.detail)
      clock.set(new Date(clock.now().getTime() + MINUTE))
    }
  }
  return { store, clock, facts, deps, wakes, run }
}

describe('no condition, no wake', () => {
  test('a quiet day gives zero wakes and no shift is due', async () => {
    const w = world()
    // one Errand, two Issues of a repo, notes of others, a shift that ended well, and a dry queue with every account closed
    w.facts.errands = [errand('errand_1', local(7, 1))]
    w.facts.filed = [filedAt(1, local(7, 2)), filedAt(2, local(7, 2, 5))]
    w.facts.lastReady = local(7, 3)
    w.facts.room = false
    await w.store.append({
      key: key('note', 'n1'),
      member: 'planner',
      at: START,
      kind: 'noted',
      payload: { text: 'fyi' },
    })
    await w.run(24 * HOUR)
    expect(w.wakes()).toEqual([])
    expect(beginShift(w.store.rows, { member: 'queue-manager', shift: '1', now: w.clock.now(), cap: 12 })).toBeNull()
  })
})

describe('events', () => {
  test('a need raised again within 48 hours is one wake, keyed once', async () => {
    const w = world()
    w.facts.errands = [errand('errand_1', local(6, 2)), errand('errand_2', local(6, 20))]
    await w.run(3 * HOUR)
    expect(w.wakes()).toEqual([
      {
        wake: 'errand-again:errand_2',
        reason: 'an Errand was raised again within 48 hours: errand_1, errand_2',
      },
    ])
  })

  test('a replacement raised within the hour adds no second wake', async () => {
    const w = world()
    w.facts.errands = [errand('errand_1', local(6, 2)), errand('errand_2', local(6, 20))]
    await w.run(MINUTE)
    w.facts.errands.push(errand('errand_3', local(6, 20, 20)))
    await w.run(MINUTE)
    expect(w.wakes().map((wake) => wake.wake)).toEqual(['errand-again:errand_2'])
  })

  test('a request revised under its own key is one raise; two raises after a done are two', async () => {
    const revision = (id: string, at: Date, replaced: boolean) => errand(id, at, { requestKey: 'files-run', replaced })
    const w = world()
    w.facts.errands = [revision('errand_1', local(6, 15), true), revision('errand_2', local(6, 17), false)]
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([])
    w.facts.errands = [errand('errand_0', local(6, 2)), ...w.facts.errands]
    await w.run(MINUTE)
    // the revision keeps the raise's key, so the pass that saw the first version and this one are one wake
    expect(w.wakes()).toEqual([
      { wake: 'errand-again:errand_1', reason: 'an Errand was raised again within 48 hours: errand_0, errand_2' },
    ])
    const again = world()
    again.facts.errands = [errand('errand_1', local(6, 2)), errand('errand_2', local(6, 20))]
    await again.run(MINUTE)
    expect(again.wakes().map((wake) => wake.wake)).toEqual(['errand-again:errand_2'])
  })

  test('a need raised again after 48 hours, or twice in one hour, wakes nothing', async () => {
    const late = world()
    late.facts.errands = [errand('errand_1', local(4, 1)), errand('errand_2', local(6, 20))]
    await late.run(MINUTE)
    expect(late.wakes()).toEqual([])
    const twin = world()
    twin.facts.errands = [errand('errand_1', local(6, 20)), errand('errand_2', local(6, 20, 30))]
    await twin.run(MINUTE)
    expect(twin.wakes()).toEqual([])
  })

  test('three Issues of one repo within 30 minutes are one wake; a fourth adds none', async () => {
    const w = world()
    w.facts.filed = [1, 2, 3].map((n) => filedAt(n, local(6, 23, 40 + n)))
    await w.run(5 * MINUTE)
    w.facts.filed.push(filedAt(4, w.clock.now()))
    await w.run(HOUR)
    expect(w.wakes()).toEqual([
      {
        wake: 'burst:issue_1,issue_2,issue_3',
        reason: '3 Issues from one repo within 30 minutes: issue_1, issue_2, issue_3',
      },
    ])
  })

  test("12 night bursts are one shift at 07:00 and leave the owner's day the cap", async () => {
    const w = world()
    const begun: Date[] = []
    /** a pass, and the shift it makes due, closed at once */
    const pass = async () => {
      await w.run(MINUTE)
      const shift = String(begun.length + 1)
      const next = beginShift(w.store.rows, { member: 'queue-manager', shift, now: w.clock.now(), cap: 12 })
      if (!next) return null
      begun.push(next.event.at)
      await w.store.append(next.event)
      await w.store.append({
        key: key('shift', shift, 'logged'),
        member: 'queue-manager',
        at: next.event.at,
        kind: 'shift_logged',
        payload: { shift, endState: 'nothing', line: 'none cancelled', issues: [] },
      })
      return next.wakes
    }
    for (let burst = 0; burst < 12; burst += 1) {
      const at = local(7, 0, 31 * (burst + 1))
      w.clock.set(at)
      w.facts.filed = [1, 2, 3].map((n) => filedAt(burst * 3 + n, at))
      expect(await pass()).toBeNull()
    }
    w.facts.filed = []
    w.clock.set(local(7, 7))
    expect((await pass())?.map((wake) => wake.kind)).toEqual(Array.from({ length: 12 }, () => 'folded'))
    expect(begun).toHaveLength(1)
    expect(wakesToday(w.store.rows, w.clock.now())['queue-manager']).toEqual({ queued: 0, folded: 12, capped: 0 })
  })

  test('a night wake that is no burst starts a shift and takes the held burst along', async () => {
    const w = world()
    w.facts.filed = [1, 2, 3].map((n) => filedAt(n, local(6, 23, 40 + n)))
    await w.run(MINUTE)
    const due = () => beginShift(w.store.rows, { member: 'queue-manager', shift: '1', now: w.clock.now(), cap: 12 })
    expect(due()).toBeNull()
    await w.store.append({
      key: key('note', 'n1'),
      member: 'owner',
      at: START,
      kind: 'noted',
      payload: { text: 'look' },
    })
    await w.run(MINUTE)
    expect(due()?.wakes.map((wake) => wake.key)).toEqual(['burst:issue_1,issue_2,issue_3', key('note', 'n1')])
  })

  test("a finder's burst is one wake, not a second one for the repo", async () => {
    const w = world()
    w.facts.filed = [1, 2, 3].map((n) => filedAt(n, local(6, 23, 40 + n), { finder: 'hygiene:probe' }))
    await w.run(MINUTE)
    expect(w.wakes().map((wake) => wake.reason)).toEqual([
      '3 Issues from the finder hygiene:probe within 30 minutes: issue_1, issue_2, issue_3',
    ])
  })

  test("a finder's fan-out to one Issue per repo is no burst", async () => {
    const w = world()
    w.facts.filed = [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
      filedAt(n, local(6, 23, 40 + n), { finder: 'basalt:basalt-bump', repo: `consumer-${n}` }),
    )
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([])
  })

  test('the Issues a plan row filed are no burst: nine rows of one plan to one repo queue none', async () => {
    const w = world()
    w.facts.filed = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
      filedAt(n, local(6, 23, 40 + n), { plan: 'free-planning-poker/v9' }),
    )
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([])
  })

  test('three Issues without a plan from one finder to one repo still queue one wake', async () => {
    const w = world()
    w.facts.filed = [1, 2, 3].map((n) => filedAt(n, local(6, 23, 40 + n), { finder: 'hygiene:probe' }))
    await w.run(MINUTE)
    expect(w.wakes().map((wake) => wake.wake)).toEqual(['burst:issue_1,issue_2,issue_3'])
  })

  test('nine plan rows and two Issues without a plan queue no burst', async () => {
    const w = world()
    w.facts.filed = [
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => filedAt(n, local(6, 23, 40), { plan: 'free-planning-poker/v9' })),
      ...[10, 11].map((n) => filedAt(n, local(6, 23, 41))),
    ]
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([])
  })

  test('re-finds of one Issue do not make a finder or repo burst', async () => {
    const w = world()
    w.facts.filed = [1, 1, 1].map((n, i) => filedAt(n, local(6, 23, 40 + i), { finder: 'hygiene:probe' }))
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([])
  })

  test('a finder burst counts and names each Issue once', async () => {
    const w = world()
    w.facts.filed = [1, 2, 3, 4, 5, 6, 1, 2, 3].map((n, i) =>
      filedAt(n, local(6, 23, 40 + i), { finder: 'hygiene:probe' }),
    )
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([
      {
        wake: 'burst:issue_1,issue_2,issue_3,issue_4,issue_5,issue_6',
        reason:
          '6 Issues from the finder hygiene:probe within 30 minutes: issue_1, issue_2, issue_3, issue_4, issue_5, issue_6',
      },
    ])
  })

  test('an Issue announced by one finder is not counted again by another', async () => {
    const w = world()
    w.facts.filed = [
      ...[1, 2, 3].map((n) => filedAt(n, local(6, 23, 40), { finder: 'first:probe' })),
      ...[1, 4, 5].map((n) => filedAt(n, local(6, 23, 41), { finder: 'second:probe' })),
    ]
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([
      {
        wake: 'burst:issue_1,issue_2,issue_3',
        reason: '3 Issues from the finder first:probe within 30 minutes: issue_1, issue_2, issue_3',
      },
    ])
  })

  test("the owner's note wakes once; a member's does not", async () => {
    const w = world()
    for (const member of ['owner', 'basalt-maintainer']) {
      await w.store.append({ key: key('note', member), member, at: START, kind: 'noted', payload: { text: 'look' } })
    }
    await w.run(HOUR)
    expect(w.wakes()).toEqual([{ wake: key('note', 'owner'), reason: 'a note from the owner' }])
  })

  test('a failed shift wakes once; the shift it woke fails without waking again', async () => {
    const w = world()
    const fail = (shift: string) =>
      w.store.append({
        key: key('shift', shift, 'logged'),
        member: 'queue-manager',
        at: w.clock.now(),
        kind: 'shift_logged',
        payload: { shift, endState: 'failed', line: 'hung', issues: [] },
      })
    await fail('1')
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([{ wake: 'failed:1', reason: 'its shift 1 failed' }])
    const begun = beginShift(w.store.rows, { member: 'queue-manager', shift: '2', now: w.clock.now(), cap: 12 })
    if (!begun) throw new Error('no shift due')
    await w.store.append(begun.event)
    await fail('2')
    await w.run(HOUR)
    expect(w.wakes()).toHaveLength(1)
  })
})

describe('the sweep', () => {
  test('a stale wait gives one wake a day', async () => {
    const w = world()
    w.facts.stale = [{ issue: 'issue_9', hours: 72 }]
    await w.run(24 * HOUR)
    expect(w.wakes().map((wake) => wake.wake)).toEqual(['stale:issue_9:2026-12-07'])
    await w.run(24 * HOUR)
    expect(w.wakes().map((wake) => wake.wake)).toEqual(['stale:issue_9:2026-12-07', 'stale:issue_9:2026-12-08'])
  })

  test('it runs every 45 minutes, the events every pass', async () => {
    const w = world()
    await w.run(MINUTE)
    w.facts.stale = [{ issue: 'issue_9', hours: 80 }]
    await w.run(44 * MINUTE)
    expect(w.wakes()).toEqual([])
    await w.run(MINUTE)
    expect(w.wakes()).toHaveLength(1)
  })

  test('ready at zero for 60 minutes wakes once while an account and the host have room', async () => {
    const w = world()
    w.facts.lastReady = new Date(START.getTime() - 59 * MINUTE)
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([])
    await w.run(5 * HOUR)
    expect(w.wakes().map((wake) => wake.reason)).toEqual([
      'nothing has been ready for 60 minutes while an account and the host have room: end the shift with a referral to planning',
    ])
  })

  test('ready at zero wakes once a day however often the queue runs dry again, and never on a full host', async () => {
    const w = world()
    w.facts.lastReady = new Date(START.getTime() - 61 * MINUTE)
    await w.run(MINUTE)
    w.facts.lastReady = new Date(START.getTime() - 60 * MINUTE)
    await w.run(3 * HOUR)
    expect(w.wakes()).toHaveLength(1)
    const full = world()
    full.facts.lastReady = null
    full.facts.leads = 4
    await full.run(3 * HOUR)
    expect(full.wakes()).toEqual([])
  })

  test('no room, no wake', async () => {
    const w = world()
    w.facts.lastReady = null
    w.facts.room = false
    await w.run(3 * HOUR)
    expect(w.wakes()).toEqual([])
  })

  test('the budget check runs first: a member it parks gets no wake', async () => {
    const w = world()
    w.facts.stale = [{ issue: 'issue_9', hours: 80 }]
    const parked: TeamLoopDeps = {
      ...w.deps,
      checkBudget: async (member) => {
        await w.store.append({
          key: key('budget', member),
          member,
          at: w.deps.clock.now(),
          kind: 'budget_parked',
          payload: { week: '2026-12-07', spent: 41, budget: 40, until: '2027-01-01T00:00:00.000Z' },
        })
      },
    }
    expect(await teamWakePass(parked, true)).toMatchObject({ ok: true, value: { woke: 0 } })
  })

  test('an events-only pass reads no stale wait', async () => {
    const w = world()
    w.facts.stale = [{ issue: 'issue_9', hours: 80 }]
    const out = await teamWakePass(w.deps, false)
    expect(out).toEqual({ ok: true, value: { swept: false, woke: 0 } })
  })
})

describe('the looks at what is open with him', () => {
  test('one wake a morning from 06:30, and none with nothing open', async () => {
    const w = world()
    await w.run(24 * HOUR)
    expect(w.wakes()).toEqual([])
    w.facts.matters = 8
    w.clock.set(local(8, 6, 29))
    await w.run(MINUTE)
    expect(w.wakes()).toEqual([])
    await w.run(3 * HOUR)
    expect(w.wakes()).toEqual([{ wake: 'matters:2026-12-08', reason: 'the morning look: 8 matters open' }])
    // past the window a late matter waits for the next morning
    w.clock.set(local(9, 14))
    await w.run(HOUR)
    expect(w.wakes()).toHaveLength(1)
  })

  test('his return after five hours wakes once a day, after three not at all', async () => {
    const w = world()
    w.facts.matters = 2
    let marker: VisitMarker | null = null
    const visits: VisitStore = {
      marker: async () => marker,
      save: async (next) => {
        marker = next
      },
    }
    const uow = {
      run: async (work: (stores: { visits: VisitStore }) => unknown) => work({ visits }),
      inTransaction: () => false,
    } as unknown as Parameters<typeof registerVisit>[0]
    const comeBack = async (at: Date) => {
      w.clock.set(at)
      const visit = await registerVisit(uow, at)
      if (visit.ok && visit.value.longAway) await returnWakePass(w.deps)
    }
    await comeBack(local(8, 10))
    await comeBack(local(8, 13))
    expect(w.wakes()).toEqual([])
    await comeBack(local(8, 18))
    await comeBack(local(8, 23))
    expect(w.wakes()).toEqual([
      { wake: 'matters:2026-12-08:back', reason: 'the owner is back after four hours or more; 2 matters open' },
    ])
  })
})

describe('the reads, on the database', () => {
  let cluster: TestCluster
  beforeAll(async () => {
    cluster = await startMigratedCluster()
  })
  afterAll(async () => {
    await cluster.stop()
  })
  beforeEach(async () => {
    await resetMigrated(cluster.sql)
  })

  const issue = async (id: string, filed: Date) => {
    const { sql } = cluster
    await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, 'app', 'queued', 1)`
    await sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_${id}`}, ${id}, ${`filed:${id}`}, 'filed', '{}'::jsonb, 'owner', ${filed}, 'applied', 1, 'queued')`
  }
  const interval = async (id: string, kind: string, from: Date, to: Date | null) => {
    await cluster.sql`
      INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at, to_at)
      VALUES (${id}, 'app', ${kind}, 'why', ${from}, ${to})`
  }

  test('filed Issues since an instant, each with its finder', async () => {
    await issue('issue_1', local(6, 1))
    await issue('issue_2', local(7, 1))
    await cluster.sql`
      INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key)
      VALUES ('issue_2', 'hygiene', 'app', 'probe', 'probe:x')`
    expect(await readFiledSince(cluster.sql, local(7, 0))).toEqual([
      { issue: 'issue_2', repo: 'app', finder: 'hygiene:probe', plan: null, at: local(7, 1) },
    ])
  })

  test('the step waits, low-aim minutes, red tests and what the daily look reads', async () => {
    const { sql } = cluster
    const now = local(7, 12)
    const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE)
    for (const [name, host, at, ms] of [
      ['app test', null, ago(10), 90_000],
      ['app test', 'mini', ago(20), 30_000],
      ['app-apple', null, ago(10), 600_000],
      ['app test', 'vps', ago(10), 600_000],
      ['app test', null, ago(70), 600_000],
    ] as const) {
      await sql`INSERT INTO factory.slot_waits (at, name, outcome, wait_ms, split, host)
        VALUES (${at}, ${name}, 'granted', ${ms}, ${JSON.stringify({ slots: ms })}::text::jsonb, ${host})`
    }
    for (const [at, aim, waiters, classWaiters] of [
      [ago(5), 3, 2, 1],
      [ago(6), 3, 1, 1],
      [ago(7), 4, 2, 0],
      [ago(65), 1, 2, 0],
    ] as const) {
      await sql`INSERT INTO factory.slot_shadow (at, live_slots, live_max, aim_slots, holders, waiters, class_waiters,
          swap_growing, reason) VALUES (${at}, 4, 6, ${aim}, 1, ${waiters}, ${classWaiters}, false, 'x')`
    }
    for (let branch = 1; branch <= 5; branch += 1) {
      const [step] = await sql`INSERT INTO factory.step_costs (at, name, duration_ms, wait_ms, branch)
        VALUES (${ago(60 * branch)}, 'app test', 1, 0, ${`factory/${branch}`}) RETURNING id`
      for (const [test, status] of [
        ['adds', 'fail'],
        ['subtracts', branch === 5 ? 'pass' : 'flaky'],
      ] as const) {
        await sql`INSERT INTO factory.test_results (step_cost_id, at, repo, test_suite_name, test_case_name,
            test_case_result_status, duration_ms) VALUES (${step.id}, ${ago(60 * branch)}, 'app', 'unit', ${test}, ${status}, 1)`
      }
    }
    expect(await readStepAndTestFacts(sql, now, { lowAim: 3, redBranches: 5 })).toEqual({
      waitMinutes: 2,
      lowAimMinutes: 1,
      redTests: [{ repo: 'app', suite: 'unit', name: 'adds', branches: 5 }],
    })

    expect(await readLookFacts(sql, now)).toEqual({ changeDue: false, limitNamed: false })
    await sql`INSERT INTO factory.machine_changes (key, at, what, by, figure)
      VALUES ('c1', ${ago(23 * 60)}, 'w', 'agent', 'f')`
    expect((await readLookFacts(sql, now)).changeDue).toBe(false)
    await sql`UPDATE factory.machine_changes SET at = ${ago(25 * 60)}`
    await sql`INSERT INTO factory.limit_hours (hour, kind, rule_version) VALUES (${ago(120)}, 'memory', 2)`
    expect(await readLookFacts(sql, now)).toEqual({ changeDue: true, limitNamed: true })
  })

  test('only an open Issue counts as a cure', async () => {
    await issue('issue_1', local(6, 1))
    await issue('issue_2', local(6, 1))
    await cluster.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done', closed_at = ${local(6, 2)}
      WHERE id = 'issue_2'`
    await cluster.sql`INSERT INTO factory.limit_cures (issue_id, limit_kind, project, by, at)
      VALUES ('issue_1', 'memory', '', 'owner', ${local(6, 3)}), ('issue_2', 'ci', '', 'owner', ${local(6, 3)})`
    expect(await openCures(cluster.sql, local(7, 12))).toEqual([{ kind: 'memory', project: null }])
  })

  const project = async (name: string, repo: string) => {
    await cluster.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${repo}, 'file', '{}'::jsonb)`
  }

  test('a cure its project drains holds back is no repair: the wake and the packet line say so', async () => {
    const now = local(7, 12)
    await project('app', '/w/app')
    await issue('issue_1', local(6, 1))
    await cluster.sql`INSERT INTO factory.limit_cures (issue_id, limit_kind, project, by, at)
      VALUES ('issue_1', 'processor', '', 'owner', ${local(6, 3)})`
    for (const hour of [9, 10, 11]) {
      await cluster.sql`INSERT INTO factory.limit_hours (hour, kind, rule_version) VALUES (${local(7, hour)}, 'processor', 2)`
    }
    const wakes = async () =>
      throughputSweepWakes({ events: [], facts: await readThroughputFacts(cluster.sql, now), now }).map(
        (wake) => wake.reason,
      )
    const line = async () => (await cureLines(cluster.sql, now))({ kind: 'processor', project: null })

    expect(await openCures(cluster.sql, now)).toEqual([{ kind: 'processor', project: null }])
    expect(await wakes()).toEqual([])
    expect(await line()).toBe(', cured by issue_1 (queued)')

    await cluster.sql`INSERT INTO factory.capacity_queue_states (project, state, set_at)
      VALUES ('app', 'drain', ${local(7, 1)})`
    expect(await openCures(cluster.sql, now)).toEqual([])
    expect(await wakes()).toEqual(['the limit processor was named 3 hours running and no Issue at work cures it'])
    expect(await line()).toBe(', no repair at work; issue_1 waits for a drain')
  })

  test("a second directory's project holds its Issues by its name, not by their repo path", async () => {
    const now = local(7, 12)
    await project('app~2', '/w/app2')
    await cluster.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_1', '/w/app2', 'queued', 1)`
    await cluster.sql`INSERT INTO factory.limit_cures (issue_id, limit_kind, project, by, at)
      VALUES ('issue_1', 'processor', '', 'owner', ${local(6, 3)})`
    await cluster.sql`INSERT INTO factory.capacity_queue_states (project, state, set_at)
      VALUES ('app~2', 'drain', ${local(7, 1)})`
    expect(await openCures(cluster.sql, now)).toEqual([])
    const line = await cureLines(cluster.sql, now)
    expect(line({ kind: 'processor', project: null })).toBe(', no repair at work; issue_1 waits for a drain')
  })

  test('a paused project starts its security fix alone, and that cure still counts', async () => {
    const now = local(7, 12)
    await project('app', '/w/app')
    await issue('issue_1', local(6, 1))
    await issue('issue_2', local(6, 1))
    await cluster.sql`INSERT INTO factory.limit_cures (issue_id, limit_kind, project, by, at)
      VALUES ('issue_1', 'processor', '', 'owner', ${local(6, 3)})`
    await cluster.sql`INSERT INTO factory.capacity_queue_states (project, state, set_at, paused)
      VALUES ('app', 'drain', ${local(7, 1)}, true)`
    const line = async () => (await cureLines(cluster.sql, now))({ kind: 'processor', project: null })
    expect(await line()).toBe(', no repair at work; issue_1 is paused with its project')

    await cluster.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, security)
      VALUES ('issue_2', 'throughput', 'app', 'kept_home_minutes', 'kept_home_minutes:app', true)`
    expect(await line()).toBe(', cured by issue_2 (queued)')
    expect(await openCures(cluster.sql, now)).toEqual([{ kind: 'processor', project: null }])
  })

  test('the last ready instant skips held kinds, and is now while one waits for capacity', async () => {
    const now = local(7, 12)
    expect(await readLastReadyAt(cluster.sql, now)).toBeNull()
    await issue('issue_1', local(6, 1))
    await interval('issue_1', 'aim', local(7, 1), local(7, 2))
    await interval('issue_1', 'drain', local(7, 2), null)
    expect(await readLastReadyAt(cluster.sql, now)).toEqual(local(7, 2))
    await issue('issue_2', local(6, 1))
    await interval('issue_2', 'aim', local(7, 3), null)
    expect(await readLastReadyAt(cluster.sql, now)).toEqual(now)
  })
})
