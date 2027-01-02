import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { TeamModel, type TeamMemberView } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresDriftStore } from '../../src/adapters/postgres/basalt-store.ts'
import { postgresTeamStore } from '../../src/adapters/postgres/team-store.ts'
import { hashOf, type DriftParts } from '../../src/domains/basalt/drift.ts'
import type { TeamEvent } from '../../src/domains/team/record.ts'
import { localDay } from '../../src/kernel/clock.ts'
import { key } from '../../src/kernel/keys.ts'
import { teamOf, type TeamFacts } from '../../src/app/team-read.ts'
import { readThroughputManagerPacket } from '../../src/read/packet-throughput-manager.ts'
import { readTeamFacts } from '../../src/read/team.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { hours, NOW, seededWeek, WEEK_START } from '../support/team-week.ts'

const HOUR = 3_600_000
const ago = (h: number): Date => new Date(NOW.getTime() - h * HOUR)

const facts = (over: Partial<TeamFacts> = {}): TeamFacts => ({
  now: NOW,
  events: seededWeek(),
  writes: [],
  staleWaits: null,
  stepWaits: null,
  drift: null,
  cap: 12,
  spend: null,
  redact: false,
  ...over,
})

function member(model: TeamModel, name: string): TeamMemberView {
  const found = model.members.find((m) => m.member === name)
  if (!found) throw new Error(`no member ${name}`)
  return found
}

/** `n` more shifts of the Basalt Maintainer that ended nothing, inside the 7 days. */
const idle = (n: number): TeamEvent[] =>
  Array.from({ length: n }, (_, i) => ({
    key: key('idle', i),
    member: 'basalt-maintainer',
    at: ago(30 + i),
    kind: 'shift_logged',
    payload: { shift: `idle${i}`, endState: 'nothing', line: 'nothing moved', issues: [] },
  }))

describe('teamOf on the seeded week', () => {
  test('the nothing share of 7 days and its flag', () => {
    const model = TeamModel.parse(teamOf(facts()))
    expect(model.members.map((m) => m.member)).toEqual(['queue-manager', 'basalt-maintainer'])
    expect(member(model, 'queue-manager').idle).toEqual({ shifts: 14, nothing: 3, share: 3 / 14, tooLoose: false })
    expect(member(model, 'basalt-maintainer').idle).toEqual({ shifts: 13, nothing: 3, share: 3 / 13, tooLoose: false })
  })

  test('the Throughput Manager is listed only once FACTORY_TEAM names it', () => {
    const names = (model: TeamModel) => model.members.map((m) => m.member)
    expect(names(teamOf(facts({ running: ['queue-manager'] })))).not.toContain('throughput-manager')
    expect(names(teamOf(facts({ running: ['throughput-manager'] })))).toContain('throughput-manager')
  })

  test('half is not too loose, over half is', () => {
    const of = (n: number) => member(teamOf(facts({ events: [...seededWeek(), ...idle(n)] })), 'basalt-maintainer').idle
    expect(of(7)).toEqual({ shifts: 20, nothing: 10, share: 0.5, tooLoose: false })
    expect(of(8)).toEqual({ shifts: 21, nothing: 11, share: 11 / 21, tooLoose: true })
  })

  test('open referrals, those past their by-date, last line, pause and wakes', () => {
    const queue = member(teamOf(facts()), 'queue-manager')
    expect(queue.referrals.map((r) => [r.referral, r.overdue])).toEqual([
      [key('referral', 2), true],
      [key('referral', 5), true],
    ])
    const earlier = member(teamOf(facts({ now: hours(WEEK_START, 85) })), 'queue-manager')
    expect(earlier.referrals.map((r) => r.overdue)).toEqual([true, false])
    expect(queue.lastLine).toMatchObject({ line: 'line 39', endState: 'failed' })
    expect(queue.state).toBe('paused')
    expect(queue.pause).toMatchObject({ by: 'owner', reason: 'noisy' })
    expect(queue.wakesToday).toEqual({ queued: 3, folded: 1, capped: 0 })
    expect(queue.shiftsToday).toBe(2)
    expect(queue.listDollars).toEqual({ today: null, week: null })
  })

  test("when the day's cap was hit: the start of the shift that spent it, else none", () => {
    expect(member(teamOf(facts({ cap: 3 })), 'queue-manager').capHitAt).toBeNull()
    const starts = seededWeek()
      .filter((e) => e.member === 'queue-manager' && e.kind === 'shift_started')
      .map((e) => e.at)
      .filter((at) => localDay(at) === localDay(NOW))
      .sort((a, b) => a.getTime() - b.getTime())
    expect(member(teamOf(facts({ cap: 2 })), 'queue-manager').capHitAt).toBe(starts[1]?.toISOString() ?? 'no start')
  })

  test('the state without a stop: warm, in a shift, parked by budget, none before a shift', () => {
    const running = seededWeek().filter((e) => e.kind !== 'paused')
    const stateOf = (events: TeamEvent[]) => member(teamOf(facts({ events })), 'queue-manager').state
    expect(stateOf(running)).toBe('warm')
    expect(
      stateOf([
        ...running,
        { key: key('open'), member: 'queue-manager', at: NOW, kind: 'shift_started', payload: { shift: 'open' } },
      ]),
    ).toBe('in_shift')
    expect(
      stateOf([
        ...running,
        {
          key: key('budget'),
          member: 'planner',
          at: NOW,
          kind: 'paused',
          payload: { target: 'queue-manager', reason: 'week spent', by: 'budget' },
        },
      ]),
    ).toBe('parked')
    expect(stateOf([])).toBeNull()
  })

  test('the read token gets no caller-chosen shift name and only Issue ids of the line', () => {
    const logged: TeamEvent = {
      key: key('free'),
      member: 'queue-manager',
      at: NOW,
      kind: 'shift_logged',
      payload: {
        shift: 'payroll run',
        endState: 'acted',
        line: 'x',
        issues: ['issue_7', 'payroll export', 'issue_acme-payroll'],
      },
    }
    const of = (redact: boolean) =>
      member(TeamModel.parse(teamOf(facts({ events: [logged], redact }))), 'queue-manager').lastLine
    expect(of(true)).toMatchObject({ shift: null, line: null, issues: ['issue_7'] })
    expect(of(false)).toMatchObject({
      shift: 'payroll run',
      issues: ['issue_7', 'payroll export', 'issue_acme-payroll'],
    })
  })

  test("the read token gets the figures and none of the members' words", () => {
    const model = TeamModel.parse(teamOf(facts({ redact: true })))
    expect(JSON.stringify(model)).not.toMatch(/line 39|noisy|amend"|issue_2"/)
    expect(member(model, 'queue-manager').lastLine?.line).toBeNull()
  })
})

describe('the team over the database', () => {
  let db: TestCluster
  const readTeam = async (cap: number | null) =>
    TeamModel.parse(teamOf({ ...(await readTeamFacts(db.sql, { now: NOW })), cap, redact: false }))
  beforeAll(async () => {
    db = await startMigratedCluster()
  })
  afterAll(() => db.stop())
  beforeEach(async () => {
    await resetMigrated(db.sql)
  })

  const versions = new Map<string, number>()
  let keys = 0

  async function issue(id: string) {
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, 'alpha', 'queued', 1)`
    versions.set(id, 0)
    await event(id, 'filed', 'orchestrator', 100, { repo: 'alpha', title: id, kind: 'feature', origin: 'you' })
  }
  async function event(id: string, kind: string, actor: string, h: number, payload: object, call?: string) {
    const version = (versions.get(id) ?? 0) + 1
    versions.set(id, version)
    const eventKey = call ?? (kind === 'noted' ? key('noted', id, actor, ++keys) : `key_${++keys}`)
    await db.sql`INSERT INTO factory.issue_events
      (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`event_${++keys}`}, ${id}, ${eventKey}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, ${actor},
        ${ago(h)}, 'applied', ${version}, ${version === 1 ? null : 'queued'}, 'queued')`
  }
  const prio = (id: string, actor: string, h: number, value: number) =>
    db.sql`INSERT INTO factory.planning_prios (key, issue_id, value, actor, at)
      VALUES (${`prio_${++keys}`}, ${id}, ${value}, ${actor}, ${ago(h)})`

  const note = { text: 'x' }
  const amend = (name: string) => ({ changed: [{ name, value: 'new' }] })
  const seat = (tier: string) => ({ tier, effort: 'high' })

  test('reversed acts of 24 hours match the hand count', async () => {
    const qm = 'team:queue-manager'
    const bm = 'team:basalt-maintainer'
    for (let n = 1; n <= 9; n++) await issue(`issue_${n}`)
    // reversed: another's note, the same fact amended, another seat, another priority
    await event('issue_1', 'noted', qm, 10, note)
    await event('issue_1', 'noted', 'owner', 9, note)
    await event('issue_2', 'amended', qm, 10, amend('acceptance'))
    await event('issue_2', 'amended', 'orchestrator', 8, amend('acceptance'))
    await event('issue_4', 'seated', qm, 10, seat('haiku'))
    await event('issue_4', 'seated', 'owner', 7, seat('sonnet'))
    await prio('issue_6', qm, 10, 10)
    await prio('issue_6', bm, 6, 0)
    // not reversed: another fact, a loop of the factory, the same value, its own later note
    await event('issue_3', 'amended', qm, 10, amend('what'))
    await event('issue_3', 'amended', 'orchestrator', 9, amend('why'))
    await event('issue_5', 'seated', qm, 10, seat('haiku'))
    await event('issue_5', 'seated', 'plan-steward', 9, seat('sonnet'))
    await prio('issue_7', qm, 10, 10)
    await prio('issue_7', 'owner', 9, 10)
    await event('issue_8', 'noted', qm, 10, note)
    await event('issue_8', 'noted', qm, 9, note)
    // no act: older than 24 hours, and a filing's first note
    await event('issue_9', 'noted', qm, 30, note)
    await event('issue_9', 'noted', 'owner', 29, note)
    await event('issue_9', 'noted', qm, 5, note, 'noted:issue_9:filed')
    // a lead's note is stored as the factory's under the note key; a loop's note has its own key
    await issue('issue_10')
    await event('issue_10', 'noted', qm, 10, note)
    await event('issue_10', 'noted', 'factory', 9, note, key('noted', 'issue_10', 'factory', 'call'))
    await issue('issue_11')
    await event('issue_11', 'noted', qm, 10, note)
    await event('issue_11', 'noted', 'factory', 9, note, key('noted', 'seat', 'issue_11', 1))

    const model = await readTeam(12)
    const queue = member(model, 'queue-manager').acts
    expect(queue.total).toBe(11)
    expect(queue.reversed.map((r) => [r.issue, r.act, r.by]).sort()).toEqual([
      ['issue_1', 'note', 'owner'],
      ['issue_10', 'note', 'lead'],
      ['issue_2', 'amend', 'orchestrator'],
      ['issue_4', 'seat', 'owner'],
      ['issue_6', 'prio', bm],
    ])
    expect(member(model, 'basalt-maintainer').acts).toEqual({ total: 1, reversed: [] })
  })

  test('the seeded week with each member its figure', async () => {
    for (const row of seededWeek()) await postgresTeamStore(db.sql).append(row)
    const parts = (fragments: number, counted = true): DriftParts => ({
      npm: { 'basalt-ui': '3.15.0' },
      pins: {},
      basaltHead: {},
      waivers: { alpha: { total: 5, withUpstream: 1, noGap: 1 }, beta: { total: 2, withUpstream: 2 } },
      libraries: {
        'basalt-ui': {
          tag: 'v3.15.0',
          commitsPast: fragments,
          fragments,
          ...(counted ? { countsSinceTag: true } : {}),
        },
      },
      issues: [],
      handoffs: [],
    })
    // the 5-day run predates the count since the tag: its 2 are the whole tree's, and the lag walk stops there
    for (const [daysAgo, fragments, counted] of [
      [5, 2, false],
      [3, 2, true],
      [1, 3, true],
    ] as const) {
      await postgresDriftStore(db.sql).record({
        at: ago(24 * daysAgo),
        hash: hashOf(parts(fragments, counted)),
        parts: parts(fragments, counted),
        diff: { first: false, changes: [], reasons: [] },
      })
    }

    const model = await readTeam(12)
    expect(model.members).toEqual(
      teamOf(facts()).members.map((m) => expect.objectContaining({ ...m, figure: expect.anything() })),
    )
    expect(member(model, 'queue-manager').figure).toEqual({ kind: 'stale_waits', count: 0, queueRead: false })
    expect(member(model, 'basalt-maintainer').figure).toMatchObject({
      kind: 'basalt_drift',
      libraries: [{ library: 'basalt-ui', npm: '3.15.0', fragments: 3, lagDays: 3 }],
      waiversWithoutUpstream: 3,
    })

    // a release since the runs before, with a new change already waiting: the wait starts at the released run
    const released = parts(1)
    released.libraries['basalt-ui'] = { tag: 'v3.16.0', commitsPast: 1, fragments: 1, countsSinceTag: true }
    await postgresDriftStore(db.sql).record({
      at: ago(2),
      hash: hashOf(released),
      parts: released,
      diff: { first: false, changes: [], reasons: [] },
    })
    expect(member(await readTeam(12), 'basalt-maintainer').figure).toMatchObject({ libraries: [{ lagDays: 0 }] })
  })

  test("the Throughput Manager's figure is the packet's for the same instant, the day before beside it", async () => {
    const wait = (name: string, h: number, minutes: number, host: string | null = null) =>
      db.sql`INSERT INTO factory.slot_waits (at, name, outcome, wait_ms, split, host)
        VALUES (${ago(h)}, ${name}, 'granted', ${minutes * 60_000},
          ${JSON.stringify({ slots: minutes * 60_000 })}::text::jsonb, ${host})`
    await wait('check', 1, 30.4)
    await wait('e2e', 23, 15, 'mini')
    await wait('check', 30, 7)
    await wait('build apple', 1, 500)
    await wait('check', 1, 500, 'other')
    await wait('check', 49, 500)
    const figure = (await readTeamFacts(db.sql, { now: NOW })).stepWaits
    const none = { ciMinutesPerChange: null, redMinutes: 0 }
    expect(figure).toEqual({ minutes: 45, before: 7, landing: { ...none, before: none } })
    const packet = await readThroughputManagerPacket(db.sql, {
      now: NOW,
      team: {
        shift: '1',
        since: ago(24),
        wakes: [],
        shiftsToday: 0,
        cap: 12,
        wakesToday: { queued: 0, folded: 0, capped: 0 },
        budget: null,
        day: null,
        park: null,
        own: [],
        referrals: [],
        others: [],
        acts: [],
        notes: [],
      },
      cures: async () => () => '',
      ciCures: async () => [],
      muted: async () => [],
    })
    expect(packet.flatMap((section) => section.entries)).toContain(
      '- wait on the mini 24 h: 45 min (slots 45); before: 7 min (slots 7)',
    )
  })

  test('step waits that cannot be read are unread, and the other members still read', async () => {
    await db.sql`INSERT INTO factory.slot_waits (at, name, outcome, wait_ms, split)
      VALUES (${ago(1)}, 'check', 'granted', 1, '{"slots":"x"}')`
    expect((await readTeamFacts(db.sql, { now: NOW })).stepWaits).toMatchObject({ minutes: null, before: null })
  })

  test('before any drift run the Basalt Maintainer has no figure', async () => {
    const model = await readTeam(null)
    expect(member(model, 'basalt-maintainer').figure).toBeNull()
    expect(model.cap).toBeNull()
  })
})
