import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { PulseModel, type OpenIssueState } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { pulsePlain } from '../../../cli/src/plain-forms.ts'
import { createApp } from '../../src/api/app.ts'
import { aimRefusal } from '../../src/domains/capacity/admission.ts'
import { type HeadlineFacts, headlineOf } from '../../src/read/headline.ts'
import { type PulseFacts, type PulseIssue, pulseOf, readPulse } from '../../src/read/pulse.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-03T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)

let count = 0
const issue = (state: OpenIssueState, extra: Partial<PulseIssue> = {}): PulseIssue => ({
  id: `issue_${++count}`,
  repo: 'alpha',
  state,
  waitReason: null,
  since: ago(1),
  queue: null,
  ...extra,
})
const queued = (kind: string, extra: Partial<PulseIssue> = {}): PulseIssue =>
  issue('queued', { queue: { kind, message: `stays queued: ${kind}`, opensAt: null }, ...extra })
const waiting = (waitReason: string, extra: Partial<PulseIssue> = {}): PulseIssue =>
  issue('waiting', { waitReason, ...extra })

const quiet = Array<number>(168).fill(0)
const facts = (over: Partial<PulseFacts> = {}): PulseFacts => ({
  now: NOW,
  issues: [],
  queueRead: true,
  switches: { queue: null, projects: {} },
  blockers: new Map(),
  shippedHourly: quiet,
  filedPerDay: Array<number>(7).fill(0),
  readingAt: ago(0.01),
  production: [],
  tests: null,
  host: null,
  projectOf: (repo) => repo,
  hidden: () => false,
  nameOf: (project) => project,
  ...over,
})
const PulseReading = PulseModel.omit({ headline: true, horizon: true })
const parse = (model: ReturnType<typeof pulseOf>) => PulseReading.parse(model)

describe('the four states', () => {
  test('sum to the open Issues and no Issue is in two', () => {
    const issues = [
      issue('working'),
      issue('watching'),
      waiting('timer'),
      waiting('lead_gone'),
      waiting('decision'),
      issue('settling'),
      queued('tests'),
      queued('aim'),
      issue('queued'),
      queued('drain'),
      queued('date'),
      queued('chain'),
      queued('spec'),
    ]
    const model = parse(pulseOf(facts({ issues })))
    const { running, waiting: waits, ready, held } = model.states
    expect(running.count + waits.count + ready.count + held.count).toBe(issues.length)
    const all = [...running.issues, ...waits.issues, ...ready.issues, ...held.issues]
    expect(new Set(all).size).toBe(issues.length)
    expect([running.count, waits.count, ready.count, held.count]).toEqual([2, 3, 4, 4])
    expect(ready.reasons).toEqual({ settling: 1, tests: 1, aim: 1, none: 1 })
    expect(held.reasons).toEqual({ drain: 1, date: 1, chain: 1, spec: 1 })
  })

  test('an empty factory answers zeros and no limit', () => {
    const model = parse(pulseOf(facts()))
    expect(model.states.ready.count).toBe(0)
    expect(model.limit).toBeNull()
    expect(model.runway.hours).toBeNull()
  })
})

describe('holds', () => {
  test("a drain is found by the project of a repo text, and a hidden project's command and reason go", () => {
    const issues = [queued('drain', { repo: '/src/alpha~2f3a' })]
    const switches = {
      queue: null,
      projects: {
        alpha: {
          state: 'drain' as const,
          setAt: ago(2).toISOString(),
          setBy: 'owner' as const,
          reason: 'private words',
          until: null,
          lapsed: false,
        },
      },
    }
    const open = parse(pulseOf(facts({ issues, switches, projectOf: () => 'alpha' })))
    expect(open.holds[0]).toMatchObject({
      setBy: 'owner',
      project: 'alpha',
      release: 'factory queue set run --project alpha',
    })
    expect(open.exceptions).toEqual([])
    const hidden = parse(
      pulseOf(facts({ issues, switches, projectOf: () => 'alpha', hidden: () => true, nameOf: () => 'private' })),
    )
    expect(hidden.holds[0]).toMatchObject({ setBy: 'owner', project: 'private', release: null, reason: null })
  })

  test("a drained project's Issues are held and never the limit", () => {
    const issues = [...Array.from({ length: 5 }, () => queued('drain', { repo: 'beta' })), queued('tests')]
    const model = parse(
      pulseOf(
        facts({
          issues,
          switches: {
            queue: null,
            projects: {
              beta: {
                state: 'drain',
                setAt: ago(2).toISOString(),
                setBy: 'owner',
                reason: 'migration',
                until: null,
                lapsed: false,
              },
            },
          },
        }),
      ),
    )
    expect(model.states.held.count).toBe(5)
    expect(model.states.ready.count).toBe(1)
    expect(model.limit?.reasons).toEqual(['tests'])
    expect(
      model.holds.every((hold) => hold.kind === 'drain' && hold.setBy === 'owner' && hold.project === 'beta'),
    ).toBe(true)
    expect(model.holds[0]?.release).toBe('factory queue set run --project beta')
    expect(model.exceptions).toEqual([])
  })

  test("two hidden drains stay two switches under the read token's one name", () => {
    const issues = [queued('drain', { repo: 'a' }), queued('drain', { repo: 'b' })]
    const switches = {
      queue: null,
      projects: {
        a: {
          state: 'drain' as const,
          setAt: ago(2).toISOString(),
          setBy: 'owner' as const,
          reason: null,
          until: null,
          lapsed: false,
        },
        b: {
          state: 'drain' as const,
          setAt: ago(24 * 9).toISOString(),
          setBy: 'orchestrator' as const,
          reason: null,
          until: null,
          lapsed: false,
        },
      },
    }
    const model = parse(pulseOf(facts({ issues, switches, hidden: () => true, nameOf: () => 'private' })))
    expect(model.exceptions).toHaveLength(1)
    expect(model.exceptions[0]?.words).toContain('set by the orchestrator')
    expect(model.exceptions[0]?.words).not.toContain('a drains')
  })

  test('a drain with no setter older than 7 days is an exception', () => {
    const model = parse(
      pulseOf(
        facts({
          issues: [queued('drain'), queued('drain')],
          switches: {
            queue: {
              state: 'drain',
              setAt: ago(24 * 9).toISOString(),
              setBy: null,
              reason: null,
              until: null,
              lapsed: false,
            },
            projects: {},
          },
        }),
      ),
    )
    expect(model.exceptions).toHaveLength(1)
    expect(model.exceptions[0]).toMatchObject({ kind: 'hold', project: null })
    expect(model.exceptions[0]?.words).toContain('no setter recorded')
    expect(model.holds[0]).toMatchObject({ setBy: null, project: null, release: 'factory queue set run' })
    expect(model.limit).toBeNull()
  })

  test('an old drain with a setter is an exception, a young one with a setter is not', () => {
    const drain = (days: number) =>
      parse(
        pulseOf(
          facts({
            issues: [queued('drain')],
            switches: {
              queue: null,
              projects: {
                alpha: {
                  state: 'drain',
                  setAt: ago(24 * days).toISOString(),
                  setBy: 'orchestrator',
                  reason: 'x',
                  until: null,
                  lapsed: false,
                },
              },
            },
          }),
        ),
      ).exceptions
    expect(drain(8)).toHaveLength(1)
    expect(drain(6)).toHaveLength(0)
  })

  test('a date, a chain and a Spec hold say what ends them', () => {
    const date = queued('date')
    date.queue = { kind: 'date', message: 'm', opensAt: ago(-5).toISOString() }
    const chain = queued('chain', { since: ago(24 * 10) })
    const model = parse(pulseOf(facts({ issues: [date, chain], blockers: new Map([[chain.id, 'issue_900']]) })))
    expect(model.holds.find((hold) => hold.kind === 'date')?.until).toBe(ago(-5).toISOString())
    expect(model.holds.find((hold) => hold.kind === 'chain')?.after).toBe('issue_900')
    // a chain older than 7 days is an exception, a date hold ends by the clock
    expect(model.exceptions.map((e) => e.issue)).toEqual([chain.id])
  })

  test('the three oldest waits or holds, oldest first', () => {
    const issues = [
      waiting('timer', { since: ago(5) }),
      waiting('external', { since: ago(50) }),
      queued('chain', { since: ago(30) }),
      queued('spec', { since: ago(1) }),
      issue('working', { since: ago(900) }),
    ]
    const model = parse(pulseOf(facts({ issues })))
    expect(model.oldest.map((row) => row.reason)).toEqual(['external', 'chain', 'timer'])
    expect(model.oldest[0]).toMatchObject({ state: 'waiting', word: 'on a reviewer' })
  })

  test('a stalled lead and a project with an open incident are exceptions', () => {
    const stalled = waiting('wall', { since: ago(3) })
    const model = parse(
      pulseOf(
        facts({
          issues: [stalled, waiting('timer')],
          production: [{ project: 'alpha', incidents: 2, incidentAt: ago(4) }],
        }),
      ),
    )
    expect(model.exceptions.map((e) => [e.kind, e.issue ?? e.project])).toEqual([
      ['stalled', stalled.id],
      ['red', 'alpha'],
    ])
    expect(model.exceptions[0]?.words).toBe('the lead has stalled for 3 h')
  })
})

describe('the likely limit', () => {
  const tests = {
    slots: { total: 4, busy: 4, waiting: 9, medianWaitMs: 600_000 },
    medianStepMs: 240_000,
    waitRecentMs: null,
    waitBeforeMs: null,
  }
  const host = {
    load: 6,
    loadCeiling: 12,
    loadRecent: null,
    loadBefore: null,
    memory: { swapoutMbPer300s: 100, swapUsedPct: 10 },
    memoryCeilings: { swapoutMbPer300s: 2048, swapUsedPct: 50 },
  }

  test('the reason that holds the most ready Issues, with its own figures and the resources that are not the limit', () => {
    const issues = [queued('tests'), queued('tests'), queued('tests'), queued('claim')]
    const model = parse(pulseOf(facts({ issues, tests, host })))
    expect(model.limit).toMatchObject({ reasons: ['tests'], issues: 3, ready: 4 })
    expect(model.limit?.evidence[0]?.figures).toEqual({
      slotsBusy: 4,
      slotsTotal: 4,
      stepsWaiting: 9,
      medianWaitMs: 600_000,
      medianStepMs: 240_000,
    })
    expect(model.limit?.evidence[0]?.words).toBe(
      '4 of 4 test slots busy, 9 steps waiting, median wait 10 min against a 4 min step',
    )
    expect(model.notLimits.map((e) => e.reason)).toEqual(['load', 'memory'])
  })

  test('two reasons that hold the same count are both named; aim names the long test line and the load with it', () => {
    const tie = parse(pulseOf(facts({ issues: [queued('tests'), queued('claim')], tests, host })))
    expect(tie.limit?.reasons).toEqual(['tests', 'claim'])
    const aim = parse(pulseOf(facts({ issues: [queued('aim'), queued('aim')], tests, host: { ...host, load: 13 } })))
    expect(aim.limit?.reasons).toEqual(['aim', 'tests', 'load'])
    expect(aim.notLimits.map((e) => e.reason)).toEqual(['memory'])
  })

  test("the lead aim's evidence carries the two figures of the admission's own message", () => {
    const message = aimRefusal({ target: 13, running: 14 }, true) ?? ''
    const held = issue('queued', { queue: { kind: 'aim', message, opensAt: null } })
    const model = parse(pulseOf(facts({ issues: [held] })))
    expect(model.limit?.evidence[0]?.figures).toEqual({ issues: 1, leadsAim: 13, leadsRunning: 14 })
  })

  test('steps over the aimed total are said so, not shown as "2 of 1"', () => {
    const over = { ...tests, slots: { total: 1, busy: 2, waiting: 7, medianWaitMs: 600_000 } }
    const model = parse(pulseOf(facts({ issues: [queued('tests')], tests: over, host })))
    expect(model.limit?.evidence[0]?.words).toContain('2 test slots busy, over the aim of 1, 7 steps waiting')
  })

  test('an Issue nothing keeps out is no limit', () => {
    const model = parse(pulseOf(facts({ issues: [issue('queued'), issue('settling')] })))
    expect(model.limit).toBeNull()
    expect(model.states.ready.count).toBe(2)
  })
})

describe('the runway', () => {
  test('59 ready Issues at 172 shipped in 24 h is about 8 h, before new arrivals', () => {
    const shipped = [...Array<number>(144).fill(0), ...Array<number>(24).fill(0)]
    for (let i = 0; i < 24; i++) shipped[144 + i] = i < 4 ? 8 : 7 // 4 x 8 + 20 x 7 = 172
    const model = parse(
      pulseOf(facts({ issues: Array.from({ length: 59 }, () => queued('claim')), shippedHourly: shipped })),
    )
    expect(model.runway).toMatchObject({ ready: 59, shippedLast24h: 172, basis: 'before new arrivals' })
    expect(model.runway.hours).toBeCloseTo(8.2, 1)
    expect(model.runway.shippedPerDay).toHaveLength(7)
    expect(model.runway.shippedPerDay[6]).toBe(172)
  })

  test('filed and shipped per day come through', () => {
    const model = parse(pulseOf(facts({ filedPerDay: [1, 2, 3, 4, 5, 6, 7] })))
    expect(model.runway.filedPerDay).toEqual([1, 2, 3, 4, 5, 6, 7])
  })
})

describe('the flow line', () => {
  const hourly = (last: number, rest: number) => [...Array<number>(167).fill(rest), last]
  test('above, at and under the median hour', () => {
    expect(pulseOf(facts({ shippedHourly: hourly(9, 3) })).flow).toMatchObject({
      pace: 'above',
      shippedLastHour: 9,
      medianHour: 3,
    })
    expect(pulseOf(facts({ shippedHourly: hourly(9, 3) })).flow.line).toContain('above recent pace')
    expect(pulseOf(facts({ shippedHourly: hourly(1, 3) })).flow.line).toContain('under recent pace')
    expect(pulseOf(facts({ shippedHourly: hourly(3, 3) })).flow.pace).toBe('level')
  })

  test('nothing shipped for N h while ready work waits', () => {
    const shipped = [...Array<number>(163).fill(2), 0, 0, 0, 0, 0].slice(0, 168)
    const ready = pulseOf(facts({ shippedHourly: shipped, issues: [queued('claim')] })).flow
    expect(ready).toMatchObject({
      pace: 'idle',
      hoursSinceShip: 5,
      line: 'nothing shipped for 5 h while ready work waits',
    })
    // with no ready work it is not a stall
    expect(pulseOf(facts({ shippedHourly: shipped })).flow.pace).toBe('under')
    expect(pulseOf(facts({ issues: [queued('claim')] })).flow.line).toBe(
      'nothing shipped in 7 days while ready work waits',
    )
  })

  test('the strongest rising queue reason', () => {
    const base = {
      slots: null,
      medianStepMs: 60_000,
      waitRecentMs: 240_000,
      waitBeforeMs: 60_000,
    }
    const host = {
      load: 14,
      loadCeiling: 12,
      loadRecent: 30,
      loadBefore: 4,
      memory: null,
      memoryCeilings: { swapoutMbPer300s: 1, swapUsedPct: 1 },
    }
    expect(pulseOf(facts({ tests: base })).flow.trend).toMatchObject({ reason: 'tests', ratio: 4 })
    expect(pulseOf(facts({ tests: base, host })).flow.trend).toMatchObject({ reason: 'load', ratio: 7.5 })
    expect(pulseOf(facts({ tests: { ...base, waitRecentMs: 70_000 } })).flow.trend).toBeNull()
  })
})

describe('stale', () => {
  test('is true for a reading older than 5 minutes, false for a newer one', () => {
    const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
    expect(pulseOf(facts({ readingAt: at(6) })).stale).toBe(true)
    expect(pulseOf(facts({ readingAt: at(4) })).stale).toBe(false)
    expect(pulseOf(facts({ readingAt: null })).stale).toBe(true)
  })

  test('is true when the queue reasons were not read', () => {
    expect(pulseOf(facts({ queueRead: false })).stale).toBe(true)
  })
})

describe('the headline', () => {
  const december: HeadlineFacts = { shipped24: 133, planned24: 11, yours: 3, supplyDays: 0.9, limit: null }
  const limit = (reason: string) => ({ reasons: [reason], issues: 2, ready: 3, evidence: [] })

  test('the figures of 6 December make exactly its sentence, each segment with its link', () => {
    const headline = headlineOf(december)
    expect(headline.line).toBe(
      '133 shipped in 24 h, 11 of them planned · 3 things wait on you · planned supply lasts 0.9 days · nothing limits the engine',
    )
    expect(headline.parts.map((part) => part.target)).toEqual(['board', 'needs', 'board', 'capacity'])
  })

  test('a limit is named as the Engine card names it, and no supply says no plan is open', () => {
    const last = (facts: Partial<HeadlineFacts>) => headlineOf({ ...december, ...facts }).parts.at(-1)?.text
    expect(last({ limit: limit('tests') })).toBe('the engine is limited by the test line')
    expect(last({ limit: limit('window') })).toBe('the engine is limited by an account whose window is closed')
    expect(headlineOf({ ...december, supplyDays: null }).parts[2]?.text).toBe('no plan is open')
  })

  test('a figure that was not read says so, never that there is none', () => {
    expect(headlineOf({ ...december, supplyDays: 'unread', limit: 'unread' }).line).toBe(
      '133 shipped in 24 h, 11 of them planned · 3 things wait on you · planned supply is unread · what limits the engine is unread',
    )
  })

  test('none and one read as words', () => {
    expect(headlineOf({ shipped24: 0, planned24: 0, yours: 0, supplyDays: 1, limit: null }).line).toBe(
      'nothing shipped in 24 h · nothing waits on you · planned supply lasts 1 day · nothing limits the engine',
    )
    expect(headlineOf({ ...december, yours: 1 }).parts[1]?.text).toBe('1 thing waits on you')
  })
})

describe('over the database', () => {
  let db: TestCluster
  beforeAll(async () => {
    db = await startMigratedCluster()
  })
  beforeEach(() => resetMigrated(db.sql))
  afterAll(() => db.stop())

  test('the empty database answers a model the contract parses', async () => {
    const model = PulseReading.parse(await readPulse(db.sql, { now: NOW, queue: new Map() }))
    expect(model.stale).toBe(true)
    expect(
      model.states.running.count + model.states.waiting.count + model.states.ready.count + model.states.held.count,
    ).toBe(0)
  })

  test('the aimed slot count is the total, and a work project is redacted for the read token', async () => {
    const { sql } = db
    await sql`INSERT INTO factory.slot_aim (id, target, changed_at) VALUES (1, 2, ${ago(1)})`
    await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_9', 'secretwork', 'queued', 1)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES ('ev_9', 'issue_9', 'k9', 'filed', '{"repo":"secretwork","title":"t","kind":"feature","origin":"you"}'::jsonb, 'factory', ${ago(2)}, 'applied', 1, NULL, 'queued')`
    await sql`INSERT INTO factory.capacity_queue_states (project, state, prio, set_at, set_by, reason)
      VALUES ('secretwork', 'drain', 0, ${ago(1)}, 'owner', 'private words')`
    const slots = { total: 4, busy: 2, waiting: 3, medianWaitMs: 60_000 }
    const queue = new Map([['issue_9', { kind: 'drain' as const, message: 'draining', opensAt: null }]])
    const open = PulseReading.parse(await readPulse(sql, { now: NOW, queue, slots }))
    expect(open.notLimits.find((e) => e.reason === 'tests')?.figures.slotsTotal).toBe(2)
    expect(open.holds[0]).toMatchObject({ project: 'secretwork', reason: 'private words' })
    const redacted = PulseReading.parse(await readPulse(sql, { now: NOW, queue, slots, redact: true }))
    expect(redacted.holds[0]).toMatchObject({ project: 'private', release: null, reason: null })
    expect(JSON.stringify(redacted)).not.toContain('secretwork')
  })

  test('an edge broken by a dropped blocker still names the blocker on the dependent', async () => {
    const { sql } = db
    for (const [id, state, outcome] of [
      ['issue_1', 'queued', null],
      ['issue_2', 'closed', 'dropped'],
      ['issue_3', 'queued', null],
    ] as const) {
      await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'alpha', ${state}, ${outcome}, 1)`
      await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
        VALUES (${`ev_${id}`}, ${id}, ${`k_${id}`}, 'filed', ${JSON.stringify({ repo: 'alpha', title: id, kind: 'feature', origin: 'you' })}::text::jsonb, 'factory', ${ago(2)}, 'applied', 1, NULL, ${state}, NULL)`
    }
    // issue_1 is broken by the dropped issue_2; issue_3 waits on the open issue_1 and ended with no hold
    await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, created_at, held_at) VALUES ('issue_1', 'issue_2', ${ago(1)}, ${ago(1)})`
    await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, created_at) VALUES ('issue_3', 'issue_1', ${ago(1)})`
    const reason = { kind: 'chain' as const, message: 'waits on a blocker', opensAt: null }
    const queue = new Map([
      ['issue_1', reason],
      ['issue_3', reason],
    ])
    const model = PulseReading.parse(await readPulse(sql, { now: NOW, queue }))
    expect(model.holds.filter((hold) => hold.kind === 'chain').map((hold) => hold.after)).toEqual([
      'issue_2',
      'issue_1',
    ])
  })

  test('the route carries the headline, and the plain form prints it first', async () => {
    const { sql } = db
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project, synced_at) VALUES ('alpha', 'alpha', 'file', '{}'::jsonb, ${NOW})`
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_5', 'alpha', 'closed', 'done', 2)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
      VALUES ('ev_5a', 'issue_5', 'k5a', 'filed', '{"repo":"alpha","title":"t","kind":"feature","origin":"factory"}'::jsonb, 'factory', ${ago(3)}, 'applied', 1, NULL, 'queued', NULL),
        ('ev_5', 'issue_5', 'k5', 'closed', '{}'::jsonb, 'factory', ${ago(2)}, 'applied', 2, 'queued', 'closed', 'done')`
    await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('alpha', 'row', 'issue_5', ${ago(3)})`
    const app = createApp({
      tokens: { owner: 'owner-token-0123456789', agent: 'agent-token-0123456789' },
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: { sql, now: () => NOW, queueReasons: async () => new Map() },
    })
    const response = await app.handle(
      new Request('http://factory/v1/pulse', { headers: { authorization: 'Bearer owner-token-0123456789' } }),
    )
    const model = PulseModel.parse(await response.json())
    expect(model.headline.line).toBe(
      '1 shipped in 24 h, 1 of them planned · nothing waits on you · no plan is open · nothing limits the engine',
    )
    expect(pulsePlain(model).split('\n')[0]).toBe(model.headline.line)

    const unread = createApp({
      tokens: { owner: 'owner-token-0123456789', agent: 'agent-token-0123456789' },
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: {
        sql,
        now: () => NOW,
        queueReasons: async () => new Map(),
        roadmapPlans: () => Promise.reject(new Error('down')),
      },
    })
    const without = PulseModel.parse(
      await (
        await unread.handle(
          new Request('http://factory/v1/pulse', { headers: { authorization: 'Bearer owner-token-0123456789' } }),
        )
      ).json(),
    )
    expect(without.headline.line).toContain('planned supply is unread · nothing limits the engine')
  })

  test('open Issues, a drain, a chain edge, a filed day and a ship are read', async () => {
    const { sql } = db
    const event = (id: string, version: number, kind: string, at: Date, to: string, payload: object = {}) =>
      sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
        VALUES (${`ev_${id}_${version}`}, ${id}, ${`k_${id}_${version}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, 'factory', ${at}, 'applied', ${version}, NULL, ${to}, NULL)`
    for (const [id, state] of [
      ['issue_1', 'queued'],
      ['issue_2', 'queued'],
      ['issue_3', 'working'],
    ] as const) {
      await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, 'alpha', ${state}, 1)`
      await event(id, 1, 'filed', ago(2), state, { repo: 'alpha', title: id, kind: 'feature', origin: 'you' })
    }
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_4', 'alpha', 'closed', 'done', 2)`
    await event('issue_4', 1, 'filed', ago(30), 'queued', {
      repo: 'alpha',
      title: 'old',
      kind: 'feature',
      origin: 'you',
    })
    await event('issue_4', 2, 'closed', ago(0.5), 'closed')
    await sql`INSERT INTO factory.capacity_queue_states (project, state, prio, set_at, set_by, reason)
      VALUES ('alpha', 'drain', 0, ${ago(24 * 9)}, 'owner', 'migration')`
    await sql`INSERT INTO factory.host_samples (at, load) VALUES (${ago(0.02)}, 3)`
    const queue = new Map([
      ['issue_1', { kind: 'drain' as const, message: 'draining', opensAt: null }],
      ['issue_2', { kind: 'tests' as const, message: 'the test line is long', opensAt: null }],
    ])
    const model = PulseReading.parse(await readPulse(sql, { now: NOW, queue }))
    expect(model.stale).toBe(false)
    expect(model.states.running.issues).toEqual(['issue_3'])
    expect(model.states.held.issues).toEqual(['issue_1'])
    expect(model.states.ready.issues).toEqual(['issue_2'])
    expect(model.holds[0]).toMatchObject({ setBy: 'owner', project: 'alpha' })
    expect(model.exceptions.map((e) => e.kind)).toEqual(['hold'])
    expect(model.limit?.reasons).toEqual(['tests'])
    expect(model.flow.shippedLastHour).toBe(1)
    expect(model.runway.shippedPerDay[6]).toBe(1)
    expect(model.runway.filedPerDay[6]).toBe(3)
    expect(model.runway.filedPerDay[5]).toBe(1)
  })
})
