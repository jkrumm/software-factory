import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresTeamStore } from '../../src/adapters/postgres/team-store.ts'
import type { TeamStore } from '../../src/domains/team/ports.ts'
import {
  ALL,
  END_STATES,
  foldTeam,
  lastLines,
  openReferrals,
  pausedBy,
  pauseState,
  shiftsByDay,
  TeamEventSchema,
  wakesToday,
  type TeamEvent,
} from '../../src/domains/team/record.ts'
import { key } from '../../src/kernel/keys.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const MEMBERS = ['queue-manager', 'basalt-maintainer', 'throughput-engineer']
const WEEK_START = new Date('2026-11-30T06:00:00Z')
const NOW = new Date('2026-12-06T20:00:00Z')
/** The item at an index; a test that reads past a list fails here, not later. */
function pick<T>(list: readonly T[], index: number): T {
  const item = list[index]
  if (item === undefined) throw new Error(`no item at ${index}`)
  return item
}
const hours = (from: Date, n: number) => new Date(from.getTime() + n * 3_600_000)

/** A week of the record: 40 shifts (a start and a closing line each), 6 referrals, 2 pauses, and wakes on its last day. */
function seededWeek(): TeamEvent[] {
  const events: TeamEvent[] = []
  for (let n = 0; n < 40; n++) {
    const member = pick(MEMBERS, n % MEMBERS.length)
    const at = hours(WEEK_START, n * 4)
    events.push({ key: key('shift', n, 'started'), member, at, kind: 'shift_started', payload: { shift: `s${n}` } })
    events.push({
      key: key('shift', n, 'logged'),
      member,
      at: hours(at, 1),
      kind: 'shift_logged',
      payload: {
        shift: `s${n}`,
        endState: pick(END_STATES, n % END_STATES.length),
        line: `line ${n}`,
        issues: n % 2 ? [`issue_${n}`] : [],
      },
    })
  }
  for (let n = 0; n < 6; n++) {
    events.push({
      key: key('referral', n),
      member: pick(MEMBERS, n % 3),
      at: hours(WEEK_START, n * 10 + 1),
      kind: 'referred',
      payload: {
        to: pick(MEMBERS, (n + 1) % 3),
        about: `issue_${n}`,
        ask: 'amend',
        by: hours(WEEK_START, n * 10 + 60).toISOString(),
      },
    })
  }
  events.push(
    {
      key: key('pause', 1),
      member: 'planner',
      at: hours(WEEK_START, 20),
      kind: 'paused',
      payload: { target: 'queue-manager', reason: 'noisy', by: 'owner' },
    },
    {
      key: key('pause', 2),
      member: 'planner',
      at: hours(WEEK_START, 70),
      kind: 'paused',
      payload: { target: ALL, reason: 'stop', by: 'owner' },
    },
  )
  const today = new Date('2026-12-06T08:00:00Z')
  for (let n = 0; n < 3; n++) {
    events.push({
      key: key('wake', n),
      member: 'queue-manager',
      at: hours(today, n),
      kind: 'wake_queued',
      payload: { wake: `referral:${n}`, reason: 'referral' },
    })
  }
  events.push({
    key: key('wake', 'folded'),
    member: 'queue-manager',
    at: hours(today, 4),
    kind: 'wake_folded',
    payload: { wake: 'folded', reason: 'shift running' },
  })
  events.push({
    key: key('wake', 'capped'),
    member: 'basalt-maintainer',
    at: hours(today, 5),
    kind: 'wake_capped',
    payload: { wake: 'capped', reason: 'cap' },
  })
  return events
}

/** The two adapters of the port answer alike; each suite runs the same behaviour on one. */
function storeContract(name: string, store: () => Promise<TeamStore>) {
  describe(name, () => {
    test('an event sent twice is one row, and the first one stays', async () => {
      const s = await store()
      const first = pick(seededWeek(), 0)
      const second: TeamEvent = { ...first, kind: 'noted', payload: { text: 'other' } }
      expect(await s.append(first)).toBe(true)
      expect(await s.append(second)).toBe(false)
      expect(await s.events()).toEqual([first])
    })

    test('a replay of the seeded week rebuilds the same fold twice', async () => {
      const s = await store()
      for (const event of seededWeek()) await s.append(event)
      const first = foldTeam(await s.events(), NOW)
      const second = foldTeam(await s.events(), NOW)
      expect(second).toEqual(first)
      expect(first).toEqual(foldTeam(seededWeek(), NOW))
      expect(await s.events()).toHaveLength(seededWeek().length)
    })

    test('an event the schema would refuse is never stored', async () => {
      const s = await store()
      const long: TeamEvent = {
        key: key('long'),
        member: 'queue-manager',
        at: NOW,
        kind: 'shift_logged',
        payload: { shift: 's', endState: 'acted', line: 'x'.repeat(300), issues: [] },
      }
      await expect(s.append(long)).rejects.toThrow()
      expect(await s.events()).toEqual([])
    })

    test('events come oldest first and `since` cuts the window', async () => {
      const s = await store()
      for (const event of [...seededWeek()].reverse()) await s.append(event)
      const all = await s.events()
      expect(all.map((e) => e.at.getTime())).toEqual(all.map((e) => e.at.getTime()).sort((a, b) => a - b))
      const since = new Date('2026-12-06T00:00:00Z')
      expect((await s.events({ since })).every((e) => e.at >= since)).toBe(true)
    })
  })
}

storeContract('memory store', async () => memoryTeamStore())

describe('postgres store', () => {
  let db: TestCluster
  beforeAll(async () => {
    db = await startMigratedCluster()
  })
  afterAll(async () => {
    await db.stop()
  })
  beforeEach(async () => {
    await resetMigrated(db.sql)
  })

  test('the migration made the table with its unique key', async () => {
    const columns: { column_name: string }[] =
      await db.sql`SELECT column_name FROM information_schema.columns WHERE table_schema = 'factory' AND table_name = 'team_events'`
    expect(columns.map((c) => c.column_name).sort()).toEqual(['at', 'id', 'key', 'kind', 'member', 'payload'])
  })

  storeContract('same contract', async () => postgresTeamStore(db.sql))
})

describe('folds of the seeded week', () => {
  const events = seededWeek()

  test('the order events arrive in does not change a fold', () => {
    expect(foldTeam([...events].reverse(), NOW)).toEqual(foldTeam(events, NOW))
    expect(foldTeam([...events, ...events], NOW)).toEqual(foldTeam(events, NOW))
  })

  test('the last line of a member is its latest closing line', () => {
    const lines = lastLines(events)
    expect(Object.keys(lines).sort()).toEqual([...MEMBERS].sort())
    expect(lines['queue-manager']?.line).toBe('line 39')
    expect(lines['queue-manager']?.endState).toBe(pick(END_STATES, 39 % 5))
  })

  test('shifts and end states per day add up to the week', () => {
    const days = Object.values(shiftsByDay(events)).flatMap((d) => Object.values(d))
    expect(days.reduce((n, d) => n + d.started, 0)).toBe(40)
    expect(days.reduce((n, d) => n + d.logged, 0)).toBe(40)
    for (const state of END_STATES) expect(days.reduce((n, d) => n + d.endStates[state], 0)).toBe(8)
    expect(Object.keys(shiftsByDay(events))).toHaveLength(7)
  })

  test('the six referrals are open, and the overdue ones are those past their by-date', () => {
    expect(openReferrals(events, NOW)).toHaveLength(6)
    const early = new Date('2026-12-01T00:00:00Z')
    expect(openReferrals(events, early).filter((r) => r.overdue)).toHaveLength(0)
    // by-dates are 60 + 10 n hours after the week's start: at 85 hours n = 0..2 are behind
    expect(openReferrals(events, hours(WEEK_START, 85)).filter((r) => r.overdue)).toHaveLength(3)
    expect(openReferrals(events, NOW, pick(MEMBERS, 1)).map((r) => r.key)).toEqual([
      key('referral', 0),
      key('referral', 3),
    ])
  })

  test('only the receiver closes a referral', () => {
    const referral = events.find((e) => e.kind === 'referred')
    if (referral?.kind !== 'referred') throw new Error('no referral in the seeded week')
    const close = (member: string, kind: 'taken' | 'declined'): TeamEvent =>
      kind === 'taken'
        ? { key: key('close', member, kind), member, at: NOW, kind, payload: { referral: referral.key } }
        : { key: key('close', member, kind), member, at: NOW, kind, payload: { referral: referral.key, reason: 'no' } }
    const to = referral.payload.to
    for (const other of MEMBERS.filter((m) => m !== to))
      expect(openReferrals([...events, close(other, 'taken')], NOW)).toHaveLength(6)
    expect(openReferrals([...events, close(to, 'taken')], NOW)).toHaveLength(5)
    expect(openReferrals([...events, close(to, 'declined')], NOW)).toHaveLength(5)
  })

  test('pause --all then resume leaves every member resumed', () => {
    const paused = pauseState(events)
    expect(paused.all?.reason).toBe('stop')
    expect(Object.keys(paused.members)).toEqual(['queue-manager'])
    for (const member of MEMBERS) expect(pausedBy(paused, member)).not.toBeNull()

    const resume: TeamEvent = {
      key: key('resume', ALL),
      member: 'planner',
      at: NOW,
      kind: 'resumed',
      payload: { target: ALL, by: 'owner' },
    }
    const resumed = pauseState([...events, resume])
    expect(resumed).toEqual({ all: null, members: {} })
    for (const member of MEMBERS) expect(pausedBy(resumed, member)).toBeNull()
  })

  test('resuming one member leaves the stop of the whole team and lifts only its own', () => {
    const resume: TeamEvent = {
      key: key('resume', 'qm'),
      member: 'planner',
      at: NOW,
      kind: 'resumed',
      payload: { target: 'queue-manager', by: 'owner' },
    }
    const state = pauseState([...events, resume])
    expect(state.members).toEqual({})
    expect(pausedBy(state, 'queue-manager')?.reason).toBe('stop')
    const only = pauseState(events.filter((e) => e.key !== key('pause', 2)).concat(resume))
    expect(pausedBy(only, 'queue-manager')).toBeNull()
  })

  test("today's wakes are counted per member, by kind", () => {
    expect(wakesToday(events, NOW)).toEqual({
      'queue-manager': { queued: 3, folded: 1, capped: 0 },
      'basalt-maintainer': { queued: 0, folded: 0, capped: 1 },
    })
    expect(wakesToday(events, new Date('2026-12-05T12:00:00Z'))).toEqual({})
  })
})

describe('the event schema', () => {
  const base = { key: 'k1', member: 'queue-manager', at: NOW }

  test('an end state outside the five and a line over 280 characters are refused', () => {
    const logged = (endState: string, line: string) =>
      TeamEventSchema.safeParse({ ...base, kind: 'shift_logged', payload: { shift: 's', endState, line } })
    expect(logged('acted', 'ok').success).toBe(true)
    expect(logged('done', 'ok').success).toBe(false)
    expect(logged('acted', 'x'.repeat(281)).success).toBe(false)
  })

  test('an unknown kind, a member named all or not in kebab case, and a pause with no reason are refused', () => {
    expect(TeamEventSchema.safeParse({ ...base, member: ALL, kind: 'noted', payload: { text: 'x' } }).success).toBe(
      false,
    )
    expect(TeamEventSchema.safeParse({ ...base, kind: 'dance', payload: {} }).success).toBe(false)
    expect(
      TeamEventSchema.safeParse({ ...base, member: 'Not Kebab', kind: 'noted', payload: { text: 'x' } }).success,
    ).toBe(false)
    expect(TeamEventSchema.safeParse({ ...base, kind: 'paused', payload: { target: ALL, by: 'owner' } }).success).toBe(
      false,
    )
  })
})
