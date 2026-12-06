import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { StaleWaitsModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { readStaleWaits, staleWaitsOf, type StaleWaitFacts } from '../../src/read/stale-waits.ts'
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
      facts([blocked, gate, stall, waiting('timer', 80), waiting('paused', 80), waiting('external', 80)], {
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
      new Set(['dependency', 'gate', 'paused', 'review', 'stalled', 'timer']),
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

  test('a drain is grouped by project, kind and setter, with the switch as its root', () => {
    const issues = Array.from({ length: 25 }, () => held('drain', 150, 'weatherorb'))
    const model = staleWaitsOf(
      facts([...issues, held('tests', 200), held('drain', 10, 'weatherorb')], {
        switches: {
          queue: null,
          projects: {
            weatherorb: {
              state: 'drain',
              setAt: ago(150).toISOString(),
              setBy: null,
              reason: null,
              until: null,
              lapsed: false,
            },
          },
        },
      }),
    )
    expect(model.count).toBe(25)
    expect(model.groups).toEqual([
      expect.objectContaining({
        project: 'weatherorb',
        kind: 'drain',
        setter: 'none',
        count: 25,
        words: 'weatherorb drain x25 since 30 Nov, setter none',
      }),
    ])
    expect(model.entries[0]).toMatchObject({ kind: 'drain', root: 'switch weatherorb', setter: 'none', hours: 150 })
  })

  test('a held date, chain and Spec each have a kind; a ready reason is no hold', () => {
    const date = held('date', 100)
    const chain = held('chain', 100)
    const spec = held('spec', 100)
    const model = staleWaitsOf(
      facts([date, chain, spec, held('aim', 100)], { blockers: new Map([[chain.id, 'issue_9']]) }),
    )
    expect(Object.fromEntries(model.entries.map((e) => [e.issue, [e.kind, e.root]]))).toEqual({
      [date.id]: ['timer', null],
      [chain.id]: ['dependency', 'issue_9'],
      [spec.id]: ['gate', 'spec'],
    })
  })

  test('a work repo shows counts and no words', () => {
    const secret = waiting('timer', 100, 'secretwork')
    const model = staleWaitsOf(
      facts([secret], {
        hidden: (project) => project === 'secretwork',
        nameOf: (project) => (project === 'secretwork' ? 'private' : project),
        waits: new Map([
          [secret.id, { began: ago(100), by: 'lead', after: [], until: '2026-12-09T00:00:00.000Z', holds: null }],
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
  async function externalWait(repo: string, hoursAgo: number, by = 'lead'): Promise<string> {
    const id = `issue_${++next}`
    await db.sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version) VALUES (${id}, ${repo}, 'waiting', 'external', 2)`
    await event(id, 1, 'filed', ago(hoursAgo + 5), 'queued', 'orchestrator', { repo })
    await event(id, 2, 'deferred', ago(hoursAgo), 'waiting', by, {
      wait: { reason: 'external', holds: { id: '#1241', summary: 'review' }, since: 2, told: 1 },
    })
    return id
  }

  test('a 25-Issue drain, a 3-Issue review wait, a touched Issue and a work repo', async () => {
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
    expect(model.count).toBe(25 + 3 + 1)
    expect(model.entries.map((e) => e.issue)).not.toContain(touched)
    expect(model.entries.map((e) => e.issue)).not.toContain(fresh)
    expect(model.groups.map((g) => g.words)).toEqual([
      'weatherorb drain x25 since 22 Nov, setter none',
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

  test('without queue reasons the held Issues are unread and the model says so', async () => {
    await queuedIssue('weatherorb', 200)
    const model = StaleWaitsModel.parse(await readStaleWaits(db.sql, { now: NOW, queue: null }))
    expect(model).toMatchObject({ count: 0, queueRead: false })
  })
})
