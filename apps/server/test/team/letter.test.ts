import { dayWords } from '@software-factory/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { composeUow } from '../../src/compose-store.ts'
import { postgresLetterStore } from '../../src/adapters/postgres/letter-store.ts'
import { postgresTeamStore } from '../../src/adapters/postgres/team-store.ts'
import { letterLoop, letterPass, letterPlansOf, type LetterDeps } from '../../src/app/loops/letter.ts'
import type { Message } from '../../src/domains/checkpoints/page.ts'
import {
  LETTER_LINE_MAX,
  LETTER_MAX_LINES,
  type LetterFacts,
  type LetterNight,
  letterOf,
  type LetterPlan,
} from '../../src/domains/team/letter.ts'
import { ALL, type TeamEvent } from '../../src/domains/team/record.ts'
import type { Problem } from '../../src/app/loops/runner.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { readCommentAsks } from '../../src/read/comment-asks.ts'
import { readLetter, readNight, readQueuePauses } from '../../src/read/letter.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const HOUR = 3_600_000
/** a Monday, 07:30 host time */
const MORNING = new Date(2026, 11, 7, 7, 30)
const ago = (hours: number): Date => new Date(MORNING.getTime() - hours * HOUR)
const WEEK = '2026-12-07'
const HEADLINE = '4 shipped in 24 h, 3 of them planned · nothing waits on you'

const shift = (n: number, member: string, hours: number, endState: 'acted' | 'nothing', line: string): TeamEvent => ({
  key: key('shift', n),
  member,
  at: ago(hours),
  kind: 'shift_logged',
  payload: { shift: `s${n}`, endState, line, issues: [] },
})

function seededDay(): TeamEvent[] {
  return [
    shift(1, 'queue-manager', 9, 'acted', 'Queue Manager - stale waits 28 to 3 - oldest: issue_12, review'),
    shift(2, 'basalt-maintainer', 40, 'nothing', 'old news'),
    shift(3, 'basalt-maintainer', 30, 'nothing', `release lag 0 - ${'x '.repeat(120)}`),
    {
      key: key('parked'),
      member: 'basalt-maintainer',
      at: ago(2),
      kind: 'budget_parked',
      payload: { week: WEEK, spent: 6.2, budget: 6, until: new Date(2026, 11, 14).toISOString() },
    },
    {
      key: key('pause'),
      member: 'planner',
      at: ago(3),
      kind: 'paused',
      payload: { target: ALL, reason: 'core update', by: 'owner' },
    },
    {
      key: key('referral'),
      member: 'planner',
      at: ago(48),
      kind: 'referred',
      payload: { to: 'queue-manager', about: 'issue_5', ask: 'amend', by: ago(1).toISOString() },
    },
  ]
}

const plan = (name: string, counts: { built?: number; buildTotal?: number } = {}): LetterPlan => ({
  name,
  state: 'building',
  built: 31,
  buildTotal: 39,
  ...counts,
})
const proving = (name: string, until: Date | null = null): LetterPlan => ({ name, state: 'proving', until })

const PLANS: LetterPlan[] = [
  plan('Agents'),
  proving('Lean server', new Date(2026, 11, 28, 12)),
  plan('Walk', { built: 1, buildTotal: 2 }),
  proving('Cut over'),
  { name: 'Asks', state: 'waiting_on_you' },
  { name: 'Ended', state: 'over', verdict: 'not_measured' },
]

const facts = (over: Partial<LetterFacts> = {}): LetterFacts => ({
  plans: [],
  now: MORNING,
  headline: HEADLINE,
  events: seededDay(),
  queuePauses: [{ project: 'weatherorb', by: 'owner', reason: 'frozen' }],
  commentAsks: [],
  ...over,
})

describe('letterOf', () => {
  test('a seeded day yields the same text twice', () => {
    const text = letterOf(facts({ plans: PLANS }))
    expect(letterOf(facts({ plans: PLANS }))).toBe(text)
    expect(text.split('\n')).toEqual([
      HEADLINE,
      'Waiting for you: Asks',
      'Building: Agents 31/39, Walk 1/2',
      'Proving: Lean server until 2026-12-28, Cut over',
      'Over since yesterday: Ended (not measured)',
      'Needs you: 1 referral past due: issue_5 (Queue Manager)',
      'Paused: the team by owner: core update',
      'Drain: weatherorb by owner: frozen',
    ])
  })

  test('a paused product is said in words, not as a drain', () => {
    const paused = { since: '2026-11-20T08:00:00.000Z', waiting: 1 }
    const text = letterOf(facts({ queuePauses: [{ project: 'weatherorb', by: 'owner', reason: 'ended', paused }] }))
    expect(text).toContain(
      `weatherorb is paused since ${dayWords('2026-11-20')}, by the owner. Nothing starts there but security fixes. 1 Issue waits.`,
    )
  })

  test('a plan line lists what fits and counts the rest', () => {
    const plans = Array.from({ length: 30 }, (_, i) => plan(`Plan number ${i}`))
    const line = letterOf(facts({ plans })).split('\n')[1] ?? ''
    expect(line.length).toBeLessThanOrEqual(LETTER_LINE_MAX)
    const listed = line.match(/Plan number/g)?.length ?? 0
    expect(line).toEndWith(`31/39, +${30 - listed} more`)
  })

  test('a line is cut to 160 characters, and ten lines at most', () => {
    const [long] = letterOf(facts({ plans: [plan('x '.repeat(120))] }))
      .split('\n')
      .slice(1)
    expect(long).toHaveLength(LETTER_LINE_MAX)
    const many = Array.from({ length: 12 }, (_, i) => ({ project: `p${i}`, by: null, reason: null }))
    const cut = letterOf(facts({ queuePauses: many })).split('\n')
    expect(cut).toHaveLength(LETTER_MAX_LINES)
    expect(cut.at(-1)).toContain('more lines')
    expect(cut.some((line) => line.startsWith('Needs you: '))).toBe(true)
  })

  test('a line is cleaned whole, before it is cut', () => {
    const word = 'x'.repeat(40)
    const long = plan(`${'a '.repeat(66)}${word}`)
    const text = letterOf(facts({ plans: [long] }), (line) => line.replace(word, '[secret]'))
    expect(text).toContain('[secret]')
    expect(text).not.toContain('xxx')
  })

  test('the Reports that ask for his comments are one line, with the first time defaults may be taken', () => {
    const commentAsks = [
      { title: 'Look review', by: new Date(2026, 11, 8, 7, 35) },
      { title: 'Names', by: new Date(2026, 11, 9, 9, 0) },
    ]
    expect(letterOf(facts({ commentAsks })).split('\n')).toContain(
      'Your comments: 2 Reports ask, defaults from 2026-12-08 07:35: Look review; Names',
    )
  })

  test('a quiet day is still a letter', () => {
    expect(letterOf(facts({ events: [], queuePauses: [], headline: null }))).toBe('The headline could not be read')
  })

  test('the roadmap gives the plans built, proved or waiting on him, and those over since the letter before', () => {
    const entry = { name: 'Agents', built: 31, buildTotal: 39 }
    const now = (state: string, holder: string | null = null, until: string | null = null) => ({
      state,
      holder,
      until,
    })
    const entries = [
      { ...entry, now: now('building') },
      { ...entry, name: 'Shelved', now: now('later', 'you') },
      { ...entry, name: 'Lean', now: now('proving', null, '2026-12-28T12:00:00.000Z') },
      { ...entry, name: 'Asks', now: now('waiting', 'you') },
      { ...entry, name: 'Held', now: now('waiting', 'stopped') },
      { ...entry, name: 'Drained', now: now('building'), phase: 'paused' },
    ] as Model['entries']
    const recent = [
      { name: 'Ended', now: now('over'), at: ago(20).toISOString(), card: { verdict: 'missed' } },
      { name: 'Old', now: now('over'), at: ago(30).toISOString(), card: { verdict: 'met' } },
    ] as Model['recent']
    expect(letterPlansOf({ at: ago(0).toISOString(), initiatives: [], entries, recent }, ago(24))).toEqual([
      plan('Agents'),
      proving('Lean', new Date('2026-12-28T12:00:00.000Z')),
      { name: 'Asks', state: 'waiting_on_you' },
      { name: 'Ended', state: 'over', verdict: 'missed' },
    ])
  })
})

/** the day before at `hour`:`minute`, or the morning's own for an hour before 12 */
const atNight = (hour: number, minute = 0): Date => new Date(2026, 11, hour < 12 ? 7 : 6, hour, minute)
const night = (over: Partial<LetterNight> = {}): LetterNight => ({
  since: atNight(23),
  shipped: 111,
  idle: { from: atNight(3, 30), to: atNight(7) },
  idleNow: false,
  ...over,
})

const emptyReferral = (n: number, about: string, to: 'planning' | 'queue-manager' = 'planning'): TeamEvent => ({
  key: key('night-referral', n),
  member: 'queue-manager',
  at: ago(30),
  kind: 'referred',
  payload: { to, about, ask: 'plan', by: ago(2).toISOString() },
})

describe('letterOf: the night', () => {
  const second = (over: Partial<LetterNight>): string =>
    letterOf(facts({ night: night(over) })).split('\n')[1] as string

  test('the night is the second line, with what shipped and when nothing was ready', () => {
    expect(second({})).toBe('Night: 111 shipped since 23:00; nothing was ready from 03:30 to 07:00')
    expect(second({ idle: { from: atNight(3, 30), to: null }, idleNow: true })).toBe(
      'Night: 111 shipped since 23:00; nothing was ready from 03:30 until now',
    )
  })

  test('a night with work ready all along has only its ships', () => {
    expect(second({ idle: null, shipped: 0 })).toBe('Night: 0 shipped since 23:00')
  })

  test("planning's referral about the empty queue at night goes once something is ready, no other does", () => {
    const events = [
      emptyReferral(1, 'the whole queue: ready 0 since 14:22'),
      emptyReferral(2, 'weatherorb: no next step'),
      emptyReferral(3, 'the whole queue: ready 0 too', 'queue-manager'),
    ]
    const line = (over: Partial<LetterFacts>): string =>
      letterOf(facts({ events, ...over }))
        .split('\n')
        .find((text) => text.startsWith('Needs you: ')) as string
    expect(line({ night: night() })).toContain('2 referrals past due: weatherorb')
    expect(line({ night: night({ idleNow: true }) })).toContain('3 referrals past due')
    expect(line({})).toContain('3 referrals past due')
  })
})

describe('readNight: the night', () => {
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

  const stretch = (kind: string, since: Date, endedAt: Date | null) => db.sql`
    INSERT INTO factory.limit_now (kind, since, ended_at, figures, seen_at)
    VALUES (${kind}, ${since}, ${endedAt}, '{}', ${since})`

  test('the longest idle stretch of the night, cut to it', async () => {
    await stretch('idle', atNight(20), atNight(23, 30))
    await stretch('idle', atNight(3, 30), atNight(7))
    await stretch('host', atNight(0), atNight(3, 30))
    expect(await readNight(db.sql, MORNING)).toEqual({
      since: atNight(23),
      shipped: 0,
      idle: { from: atNight(3, 30), to: atNight(7) },
      idleNow: false,
    })
  })

  test('an open stretch counts to now; under an hour it is not named', async () => {
    await stretch('idle', atNight(7), null)
    expect(await readNight(db.sql, MORNING)).toMatchObject({ idle: null, idleNow: true })
    expect((await readNight(db.sql, atNight(9))).idle).toEqual({ from: atNight(7), to: null })
  })

  const letterOfPass = async (night: LetterDeps['night']): Promise<string> => {
    await letterPass({
      uow: composeUow(db.sql),
      clock: fixedClock(MORNING),
      notifier: { send: async () => ok(undefined) },
      link: 'http://127.0.0.1:1',
      headline: async () => HEADLINE,
      plans: async () => [],
      queuePauses: async () => [],
      commentAsks: async () => [],
      night,
    })
    return (await readLetter(db.sql, WEEK)).letter?.text as string
  }

  test('a night that cannot be read leaves its line out, not the letter', async () => {
    expect(await letterOfPass(async () => Promise.reject(new Error('down')))).toBe(HEADLINE)
  })

  test('the pass writes the night it read', async () => {
    expect(await letterOfPass((now) => readNight(db.sql, now))).toBe(`${HEADLINE}\nNight: 0 shipped since 23:00`)
  })
})

describe('letterPlansOf: groups', () => {
  const now = (state: string, holder: string | null = null) => ({ state, holder, until: null })
  const group = (over: Record<string, unknown>) => ({
    name: 'The cleanup',
    built: 287,
    total: 718,
    overAt: null,
    card: null,
    plans: [{ plan: 'app/a' }, { plan: 'app/b' }],
    ...over,
  })
  const model = (initiatives: unknown[]): Model =>
    ({
      at: ago(0).toISOString(),
      initiatives,
      entries: [
        { plan: 'app/a', name: 'A', built: 1, buildTotal: 2, now: now('building') },
        { plan: 'app/alone', name: 'Alone', built: 1, buildTotal: 2, now: now('building') },
      ],
      recent: [{ plan: 'app/b', name: 'B', now: now('over'), at: ago(12).toISOString(), card: { verdict: 'met' } }],
    }) as unknown as Model

  test('a group gives its line and none of its plans', () => {
    expect(letterPlansOf(model([group({ now: now('building') })]), ago(24))).toEqual([
      plan('Alone', { built: 1, buildTotal: 2 }),
      plan('The cleanup', { built: 287, buildTotal: 718 }),
    ])
  })

  test('a group over since the letter before is named once, with the verdict of its card', () => {
    const over = group({ now: now('over'), overAt: ago(12).toISOString(), card: { verdict: 'missed' } })
    expect(letterPlansOf(model([over]), ago(24)).slice(1)).toEqual([
      { name: 'The cleanup', state: 'over', verdict: 'missed' },
    ])
    expect(letterPlansOf(model([over]), ago(6))).toHaveLength(1)
  })
})

type Model = Parameters<typeof letterPlansOf>[0]

describe('letterPass', () => {
  let db: TestCluster
  beforeAll(async () => {
    db = await startMigratedCluster()
  })
  afterAll(async () => {
    await db.stop()
  })
  beforeEach(async () => {
    await resetMigrated(db.sql)
    for (const event of seededDay()) await postgresTeamStore(db.sql).append(event)
  })

  const deps = (at: Date, sent: Message[]): LetterDeps => ({
    uow: composeUow(db.sql),
    clock: fixedClock(at),
    notifier: {
      send: async (message) => {
        sent.push(message)
        return ok(undefined)
      },
    },
    link: 'http://127.0.0.1:1',
    headline: async () => HEADLINE,
    plans: async () => PLANS,
    queuePauses: (now) => readQueuePauses(db.sql, now),
    commentAsks: () => readCommentAsks(db.sql),
  })

  test('a day sent twice is one push and one row; nothing goes before 07:00', async () => {
    const sent: Message[] = []
    await letterPass(deps(new Date(2026, 11, 7, 6, 59), sent))
    expect(sent).toHaveLength(0)
    await letterPass(deps(MORNING, sent))
    await letterPass(deps(new Date(2026, 11, 7, 12), sent))
    expect(sent).toHaveLength(1)
    const rows: unknown[] = await db.sql`SELECT day FROM factory.letters`
    expect(rows).toHaveLength(1)
    const { letter } = await readLetter(db.sql, undefined)
    expect(letter?.text).toBe(sent[0]?.body as string)
    expect(letter?.text).toContain('Building: Agents 31/39')
    expect(letter?.text).toContain('Paused: the team by owner: core update')
    expect(letter?.sentAt).not.toBeNull()
    expect(letter?.openedAt).toBeNull()
    // a tap goes to Needs-you with the day, so the first visit by it is the letter's open
    expect(sent[0]?.link).toBe(`http://127.0.0.1:1/yours?letter=${WEEK}`)
  })

  test('a plan that ended yesterday is in the letter once and not the day after', async () => {
    const sent: Message[] = []
    const recent = [
      { name: 'Ended', now: { state: 'over' }, at: ago(12).toISOString(), card: { verdict: 'not_measured' } },
    ] as Model['recent']
    const at = (day: number): LetterDeps => ({
      ...deps(new Date(2026, 11, day, 7, 30), sent),
      plans: async (_, since) =>
        letterPlansOf({ at: ago(0).toISOString(), initiatives: [], entries: [], recent }, since),
    })
    await letterPass(at(7))
    await letterPass(at(8))
    expect(sent[0]?.body).toContain('Over since yesterday: Ended (not measured)')
    expect(sent[1]?.body).not.toContain('Over since')
  })

  test('a roadmap that cannot be read costs its lines, not the letter', async () => {
    const sent: Message[] = []
    await letterPass({ ...deps(MORNING, sent), plans: async () => Promise.reject(new Error('down')) })
    expect(sent[0]?.body).toStartWith(HEADLINE)
    expect(sent[0]?.body).not.toContain('Building: ')
  })

  test('the loop logs a roadmap read that fails, and clears it when one succeeds', async () => {
    const said: string[] = []
    const wiring = {
      intervalMs: 1,
      said: (name: string, problems: readonly Problem[]) => {
        if (name === 'letter plans') said.push(problems.join())
      },
    }
    await letterLoop(wiring, { ...deps(MORNING, []), plans: async () => Promise.reject(new Error('down')) }).run()
    await resetMigrated(db.sql)
    await letterLoop(wiring, deps(MORNING, [])).run()
    expect(said).toEqual(['the letter has no plan lines, the roadmap could not be read: Error: down', ''])
  })

  test('the store logs the first open of a day and no other', async () => {
    await letterPass(deps(MORNING, []))
    const store = postgresLetterStore(db.sql)
    await store.opened('2026-01-01', MORNING)
    expect((await store.of(WEEK))?.openedAt).toBeNull()
    await store.opened(WEEK, MORNING)
    await store.opened(WEEK, new Date(MORNING.getTime() + HOUR))
    expect((await store.of(WEEK))?.openedAt).toEqual(MORNING)
    expect((await readLetter(db.sql, WEEK)).letter?.openedAt).toBe(MORNING.toISOString())
  })

  test('a line that refuses keeps the letter and sends it on a later pass', async () => {
    const sent: Message[] = []
    const down: LetterDeps = {
      ...deps(MORNING, sent),
      notifier: { send: async () => ({ ok: false, error: { kind: 'gone', detail: 'down' } }) },
    }
    const first = await letterPass(down)
    expect(first).toEqual(ok({ outcome: 'unsent', day: WEEK, problem: 'gone: down' }))
    expect((await readLetter(db.sql, WEEK)).letter?.sentAt).toBeNull()
    await letterPass(deps(new Date(2026, 11, 7, 8), sent))
    expect(sent).toHaveLength(1)
  })
})
