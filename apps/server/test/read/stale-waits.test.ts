import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { StaleWaitsModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { type OpenWaits, readStaleWaits, staleWaitsOf, type StaleWaitFacts } from '../../src/read/stale-waits.ts'
import type { PulseIssue } from '../../src/read/pulse.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:00:00Z')
const HOUR = 3_600_000
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * HOUR)

describe('staleWaitsOf', () => {
  let count = 0
  const facts = (issues: PulseIssue[], over: Partial<StaleWaitFacts> = {}): StaleWaitFacts => ({
    now: NOW,
    queueRead: true,
    issues,
    waits: new Map(),
    lastActs: new Map(),
    leadless: new Map(),
    openWaits: new Map(),
    switches: { queue: null, projects: {} },
    blockers: new Map(),
    projectOf: (repo) => repo,
    hidden: () => false,
    nameOf: (project) => project,
    ...over,
  })
  const waiting = (waitReason: string, hours: number, repo = 'alpha'): PulseIssue => ({
    id: `issue_${++count}`,
    repo,
    state: 'waiting',
    waitReason,
    since: ago(hours),
    queue: null,
  })
  const held = (kind: string, hours: number, repo = 'alpha'): PulseIssue => ({
    id: `issue_${++count}`,
    repo,
    state: 'queued',
    waitReason: null,
    since: ago(hours),
    queue: { kind, message: kind, opensAt: null },
  })

  test('a wait counts at 72 hours and not before', () => {
    const exact = waiting('timer', 72)
    const short = waiting('timer', 71)
    expect(staleWaitsOf(facts([exact, short])).entries.map((e) => e.issue)).toEqual([exact.id])
  })

  test('a working Issue with no live lead for 72 hours is a stale wait; one with a lead is not', () => {
    const working = (hours: number): PulseIssue => ({ ...waiting('', hours), state: 'working', waitReason: null })
    const [dead, fresh, led] = [working(100), working(100), working(100)]
    const after = waiting('dependency', 80)
    const model = staleWaitsOf(
      facts([dead, fresh, led, after], {
        leadless: new Map([
          [dead.id, ago(90)],
          [fresh.id, ago(10)],
        ]),
        waits: new Map([[after.id, { began: ago(80), by: 'lead', after: [dead.id], until: null, holds: null }]]),
      }),
    )
    expect(model.entries.map((e) => [e.issue, e.kind, e.root])).toEqual([
      [dead.id, 'stalled', 'no live lead'],
      [after.id, 'dependency', dead.id],
    ])
  })

  test('an act inside 72 hours keeps the Issue out; a loop of the factory does not', () => {
    const touched = waiting('external', 100)
    const looped = waiting('external', 100)
    const old = waiting('external', 100)
    const model = staleWaitsOf(
      facts([touched, looped, old], {
        lastActs: new Map([
          [touched.id, { at: ago(10), actor: 'owner', kind: 'noted' }],
          [old.id, { at: ago(90), actor: 'lead', kind: 'deferred' }],
        ]),
      }),
    )
    expect(model.entries.map((e) => e.issue).sort()).toEqual([looped.id, old.id].sort())
    expect(model.entries.find((e) => e.issue === old.id)?.lastAct).toMatchObject({ actor: 'lead', kind: 'deferred' })
  })

  test('each wait reason has a kind and a root', () => {
    const blocked = waiting('dependency', 80)
    const gate = waiting('decision', 80)
    const stall = waiting('lead_gone', 80)
    const model = staleWaitsOf(
      facts([blocked, gate, stall, waiting('timer', 80), waiting('external', 80)], {
        waits: new Map([
          [blocked.id, { began: ago(80), by: 'lead', after: ['issue_1', 'issue_2'], until: null, holds: null }],
          [gate.id, { began: ago(80), by: 'factory', after: [], until: null, holds: 'decision_4' }],
        ]),
      }),
    )
    expect(Object.fromEntries(model.entries.map((e) => [e.issue, [e.kind, e.root, e.setter]]))).toMatchObject({
      [blocked.id]: ['dependency', 'issue_1, issue_2', 'lead'],
      [gate.id]: ['gate', 'decision_4', 'none'],
      [stall.id]: ['stalled', 'lead_gone', 'none'],
    })
    expect(new Set(model.entries.map((e) => e.kind))).toEqual(
      new Set(['dependency', 'gate', 'review', 'stalled', 'timer']),
    )
  })

  test('a hold by a gate is a review wait whose root names the gate, never a Spec', () => {
    const gated = {
      ...held('gate', 80),
      queue: { kind: 'gate', message: 'waits for its pr gate #91 (next check 2026-12-06 12:15 UTC)', opensAt: null },
    }
    expect(staleWaitsOf(facts([gated])).entries).toMatchObject([
      { issue: gated.id, kind: 'review', root: 'waits for its pr gate #91 (next check 2026-12-06 12:15 UTC)' },
    ])
  })

  const drained = (project: string): StaleWaitFacts['switches'] => ({
    queue: null,
    projects: {
      [project]: {
        state: 'drain',
        setAt: ago(150).toISOString(),
        setBy: null,
        reason: null,
        until: null,
        lapsed: false,
        paused: false,
      },
    },
  })
  const open = (over: Partial<OpenWaits>): OpenWaits => ({ edges: [], gates: [], pending: false, ...over })
  const after = (...ids: string[]): OpenWaits =>
    open({ edges: ids.map((id) => ({ after: id, until: null, broken: false })) })
  const dependsOn = (id: string) => ({ began: ago(80), by: 'lead', after: [id], until: null, holds: null })

  test('waits are grouped by project, kind and setter', () => {
    const issues = Array.from({ length: 25 }, () => waiting('external', 150, 'weatherorb'))
    const model = staleWaitsOf(facts(issues))
    expect(model.groups).toEqual([
      expect.objectContaining({
        kind: 'review',
        count: 25,
        words: 'weatherorb review x25 since 30 Nov, setter none',
      }),
    ])
  })

  test('a drain parks its Issues and counts them apart, only past 72 hours', () => {
    const issues = [held('drain', 150, 'weatherorb'), held('drain', 100, 'weatherorb'), held('drain', 10, 'weatherorb')]
    const model = staleWaitsOf(facts(issues, { switches: drained('weatherorb') }))
    expect(model).toMatchObject({ count: 0, entries: [], groups: [] })
    expect(model.parked).toEqual({ count: 2, byKind: [{ kind: 'drain', count: 2 }] })
  })

  test('a drain does not park what an owner gate or an undated review holds', () => {
    const review = waiting('external', 100, 'weatherorb')
    const gated = held('gate', 100, 'weatherorb')
    const behind = held('chain', 100, 'weatherorb')
    const model = staleWaitsOf(
      facts([review, gated, behind], {
        switches: drained('weatherorb'),
        openWaits: new Map([
          [gated.id, open({ gates: [{ kind: 'owner', ref: 'ship it?' }] })],
          [behind.id, after(review.id)],
        ]),
      }),
    )
    expect(model.count).toBe(3)
    expect(model.parked.count).toBe(0)
  })

  test('a timer still ahead is parked and a passed one counts', () => {
    const ahead = waiting('timer', 100)
    const passed = waiting('timer', 100)
    const timer = (hours: number) => ({
      began: ago(100),
      by: 'lead',
      after: [],
      until: ago(hours).toISOString(),
      holds: null,
    })
    const model = staleWaitsOf(
      facts([ahead, passed], {
        waits: new Map([
          [ahead.id, timer(-24)],
          [passed.id, timer(1)],
        ]),
      }),
    )
    expect(model.entries.map((e) => e.issue)).toEqual([passed.id])
    expect(model.parked.byKind).toEqual([{ kind: 'timer', count: 1 }])
  })

  test('a paused Issue and a paused plan are parked', () => {
    const model = staleWaitsOf(facts([waiting('paused', 100), held('plan_paused', 100)]))
    expect(model.count).toBe(0)
    expect(model.parked.byKind).toEqual([{ kind: 'paused', count: 2 }])
  })

  test('a chain ending in a date gate ahead is parked whole, and counts once the date has passed', () => {
    const chainOf = (date: string) => {
      const root = held('gate', 100)
      const middle = held('chain', 100)
      const last = waiting('dependency', 100)
      return facts([root, middle, last], {
        openWaits: new Map([
          [root.id, open({ gates: [{ kind: 'date', ref: date }] })],
          [middle.id, after(root.id)],
        ]),
        waits: new Map([[last.id, dependsOn(middle.id)]]),
      })
    }
    const model = staleWaitsOf(chainOf('2027-01-04'))
    expect(model.count).toBe(0)
    expect(model.parked.byKind).toEqual([
      { kind: 'dependency', count: 2 },
      { kind: 'timer', count: 1 },
    ])
    expect(staleWaitsOf(chainOf('2026-12-05')).count).toBe(3)
  })

  test('a chain member is parked while what it waits on is open and not stale', () => {
    const ready = held('aim', 100)
    const fresh = waiting('external', 10)
    const head = held('chain', 330)
    const next = held('chain', 330)
    const model = staleWaitsOf(
      facts([ready, fresh, head, next], {
        openWaits: new Map([
          [head.id, after(ready.id, fresh.id)],
          [next.id, after(head.id)],
        ]),
        lastActs: new Map([[head.id, { at: ago(10), actor: 'plan:abc', kind: 'amended' }]]),
      }),
    )
    expect(model.count).toBe(0)
    expect(model.parked.byKind).toEqual([{ kind: 'dependency', count: 1 }])
  })

  test('a queued blocker whose hold is unread parks nothing', () => {
    const blocker: PulseIssue = { ...held('chain', 200), queue: null }
    const behind = waiting('dependency', 100)
    const model = staleWaitsOf(
      facts([blocker, behind], {
        queueRead: false,
        waits: new Map([[behind.id, dependsOn(blocker.id)]]),
      }),
    )
    expect(model.entries.map((e) => e.issue)).toContain(behind.id)
  })

  test('a chain ending in an undated review, a broken edge or an unfiled row counts', () => {
    const review = waiting('external', 100)
    const drainedRoot = held('drain', 100, 'weatherorb')
    const behindReview = held('chain', 100)
    const behindBoth = held('chain', 100)
    const broken = held('chain', 100)
    const pending = held('chain', 100)
    const model = staleWaitsOf(
      facts([review, drainedRoot, behindReview, behindBoth, broken, pending], {
        switches: drained('weatherorb'),
        openWaits: new Map([
          [behindReview.id, after(review.id)],
          [behindBoth.id, after(drainedRoot.id, review.id)],
          [broken.id, open({ edges: [{ after: 'issue_0', until: null, broken: true }] })],
          [pending.id, { ...after(drainedRoot.id), pending: true }],
        ]),
      }),
    )
    expect(model.entries.map((e) => e.issue).sort()).toEqual(
      [review.id, behindReview.id, behindBoth.id, broken.id, pending.id].sort(),
    )
    expect(model.parked.count).toBe(1)
  })

  test('a held date and chain each have a kind; a ready reason is no hold', () => {
    const date = held('date', 100)
    const chain = held('chain', 100)
    const model = staleWaitsOf(facts([date, chain, held('aim', 100)], { blockers: new Map([[chain.id, 'issue_9']]) }))
    expect(Object.fromEntries(model.entries.map((e) => [e.issue, [e.kind, e.root]]))).toEqual({
      [date.id]: ['timer', null],
      [chain.id]: ['dependency', 'issue_9'],
    })
  })

  test('a work repo shows counts and no words', () => {
    const secret = waiting('timer', 100, 'secretwork')
    const model = staleWaitsOf(
      facts([secret], {
        hidden: (project) => project === 'secretwork',
        nameOf: (project) => (project === 'secretwork' ? 'private' : project),
        waits: new Map([
          [secret.id, { began: ago(100), by: 'lead', after: [], until: '2026-12-05T00:00:00.000Z', holds: null }],
        ]),
      }),
    )
    expect(model.count).toBe(1)
    expect(model.entries[0]).toMatchObject({ repo: 'private', project: 'private', root: null })
    expect(JSON.stringify(model)).not.toContain('secretwork')
  })
})

describe('readStaleWaits', () => {
  let db: TestCluster
  beforeAll(async () => {
    db = await startMigratedCluster()
  })
  afterAll(() => db.stop())
  beforeEach(async () => {
    await resetMigrated(db.sql)
  })

  let keys = 0
  async function event(
    id: string,
    version: number,
    kind: string,
    at: Date,
    to: string,
    actor: string,
    extra: { repo?: string; wait?: object } = {},
  ) {
    await db.sql`INSERT INTO factory.issue_events
      (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, wait)
      VALUES (${`event_${++keys}`}, ${id}, ${`key_${keys}`}, ${kind},
        ${JSON.stringify(kind === 'filed' ? { repo: extra.repo, title: id, kind: 'feature', origin: 'you' } : {})}::text::jsonb,
        ${actor}, ${at}, 'applied', ${version}, ${version === 1 ? null : 'working'}, ${to},
        ${extra.wait ? JSON.stringify(extra.wait) : null}::text::jsonb)`
  }

  let next = 0
  async function queuedIssue(repo: string, filedHoursAgo: number): Promise<string> {
    const id = `issue_${++next}`
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${repo}, 'queued', 1)`
    await event(id, 1, 'filed', ago(filedHoursAgo), 'queued', 'orchestrator', { repo })
    return id
  }
  async function working(): Promise<string> {
    const id = `issue_${++next}`
    await db.sql`INSERT INTO factory.issues (id, repo, state, attempt, version) VALUES (${id}, 'alpha', 'working', 1, 2)`
    await event(id, 1, 'filed', ago(200), 'queued', 'orchestrator', { repo: 'alpha' })
    await event(id, 2, 'woken', ago(100), 'working', 'factory')
    await db.sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at, started_at)
      VALUES (${id}, 1, ${id}, ${ago(150)}, ${ago(150)})`
    return id
  }
  async function externalWait(repo: string, hoursAgo: number, by = 'lead'): Promise<string> {
    const id = `issue_${++next}`
    await db.sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version) VALUES (${id}, ${repo}, 'waiting', 'external', 2)`
    await event(id, 1, 'filed', ago(hoursAgo + 5), 'queued', 'orchestrator', { repo })
    await event(id, 2, 'deferred', ago(hoursAgo), 'waiting', by, {
      wait: { reason: 'external', holds: { id: '#1241', summary: 'review' }, since: 2, told: 1 },
    })
    return id
  }

  test('a 25-Issue drain is parked; a review wait, a touched Issue and a work repo', async () => {
    const { sql } = db
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('weatherorb', '/src/weatherorb', 'file', '{}'::jsonb), ('chat', '/src/chat', 'file', '{"work": true}'::jsonb)`
    await sql`INSERT INTO factory.capacity_queue_states (project, state, prio, set_at) VALUES ('weatherorb', 'drain', 0, ${ago(24 * 14)})`
    const queue = new Map<string, { kind: 'drain'; message: string; opensAt: null }>()
    for (let i = 0; i < 25; i++)
      queue.set(await queuedIssue('weatherorb', 24 * 14 + 1), { kind: 'drain', message: 'draining', opensAt: null })
    const review = [
      await externalWait('colleague', 100),
      await externalWait('colleague', 120),
      await externalWait('colleague', 140),
    ]
    const touched = await externalWait('colleague', 100)
    await event(touched, 3, 'noted', ago(5), 'waiting', 'owner')
    const fresh = await externalWait('colleague', 10)
    const secret = await externalWait('chat', 100)
    await event(fresh, 3, 'noted', ago(4), 'waiting', 'factory')

    const model = StaleWaitsModel.parse(await readStaleWaits(sql, { now: NOW, queue }))
    expect(model.count).toBe(3 + 1)
    expect(model.parked).toEqual({ count: 25, byKind: [{ kind: 'drain', count: 25 }] })
    expect(model.entries.map((e) => e.issue)).not.toContain(touched)
    expect(model.entries.map((e) => e.issue)).not.toContain(fresh)
    expect(model.groups.map((g) => g.words)).toEqual([
      'colleague review x3 since 30 Nov, setter lead',
      'chat review x1 since 2 Dec, setter lead',
    ])
    expect(model.entries.filter((e) => review.includes(e.issue)).map((e) => [e.root, e.hours])).toEqual([
      ['#1241', 140],
      ['#1241', 120],
      ['#1241', 100],
    ])
    expect(model.entries.find((e) => e.issue === secret)?.lastAct).toMatchObject({ actor: 'lead', kind: 'deferred' })
    expect(model.queueRead).toBe(true)

    const redacted = StaleWaitsModel.parse(await readStaleWaits(sql, { now: NOW, queue, redact: true }))
    expect(redacted.count).toBe(model.count)
    expect(redacted.entries.find((e) => e.issue === secret)).toMatchObject({
      repo: 'private',
      project: 'private',
      root: null,
    })
    expect(JSON.stringify(redacted)).not.toContain('"chat"')
  })

  test('a chain behind a date gate and a days hold still running are parked; a days hold that ran out counts', async () => {
    const { sql } = db
    const gated = await queuedIssue('alpha', 200)
    const behind = await queuedIssue('alpha', 200)
    const holding = await queuedIssue('alpha', 200)
    const run = await queuedIssue('alpha', 200)
    const closed = await queuedIssue('alpha', 200)
    await sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = ${closed}`
    await event(closed, 2, 'closed', ago(100), 'closed', 'lead')
    await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
      VALUES (${gated}, 'date', '2027-01-04', 'file', ${ago(200)})`
    await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, days, created_at)
      VALUES (${behind}, ${gated}, 'after', NULL, ${ago(200)}), (${holding}, ${closed}, 'after', 7, ${ago(200)}),
        (${run}, ${closed}, 'after', 2, ${ago(200)})`
    const reason = (kind: string) => ({ kind, message: kind, opensAt: null })
    const queue = new Map([
      [gated, reason('gate')],
      [behind, reason('chain')],
      [holding, reason('chain')],
      [run, reason('chain')],
    ])

    const model = StaleWaitsModel.parse(await readStaleWaits(sql, { now: NOW, queue: queue as never }))
    expect(model.entries.map((e) => e.issue)).toEqual([run])
    expect(model.parked.byKind).toEqual([
      { kind: 'dependency', count: 2 },
      { kind: 'timer', count: 1 },
    ])
  })

  test("a plan's amendment and a new after edge are acts; a plan's seat and an inferred edge are not", async () => {
    const { sql } = db
    const root = await externalWait('alpha', 100)
    const [amended, edged, seated, inferred] = [
      await externalWait('alpha', 100),
      await externalWait('alpha', 100),
      await externalWait('alpha', 100),
      await externalWait('alpha', 100),
    ]
    const wait = { reason: 'external', holds: { id: '#1241', summary: 'review' }, since: 2, told: 1 }
    await event(amended, 3, 'amended', ago(5), 'waiting', 'plan:abc', { wait })
    await event(seated, 3, 'seated', ago(5), 'waiting', 'plan:abc', { wait })
    await sql`INSERT INTO factory.edge_events (issue_id, target, kind, op, source, actor, at)
      VALUES (${edged}, ${root}, 'after', 'added', 'file:abc', 'factory', ${ago(5)}),
        (${inferred}, ${root}, 'after', 'added', 'triage', 'factory', ${ago(5)})`

    const model = await readStaleWaits(sql, { now: NOW, queue: new Map() })
    expect(model.entries.map((e) => e.issue).sort()).toEqual([root, seated, inferred].sort())
  })

  test('a working Issue whose only lead is dead or dormant is counted', async () => {
    const { sql } = db
    const [dead, dormant, live] = [await working(), await working(), await working()]
    await sql`UPDATE factory.lead_attempts SET gone_at = ${ago(90)} WHERE issue_id = ${dead}`
    await sql`UPDATE factory.lead_attempts SET dormant_at = ${ago(80)} WHERE issue_id = ${dormant}`

    const model = StaleWaitsModel.parse(await readStaleWaits(sql, { now: NOW, queue: new Map() }))
    expect(model.entries.map((e) => e.issue)).toEqual([dead, dormant])
    expect(model.entries.map((e) => e.issue)).not.toContain(live)
  })

  test('without queue reasons the held Issues are unread and the model says so', async () => {
    await queuedIssue('weatherorb', 200)
    const model = StaleWaitsModel.parse(await readStaleWaits(db.sql, { now: NOW, queue: null }))
    expect(model).toMatchObject({ count: 0, queueRead: false })
  })
})
