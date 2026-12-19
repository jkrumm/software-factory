import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { composeUow } from '../../src/compose-store.ts'
import { postgresLetterStore } from '../../src/adapters/postgres/letter-store.ts'
import { postgresTeamStore } from '../../src/adapters/postgres/team-store.ts'
import { letterPass, type LetterDeps } from '../../src/app/loops/letter.ts'
import type { Message } from '../../src/domains/checkpoints/page.ts'
import { LETTER_LINE_MAX, LETTER_MAX_LINES, type LetterFacts, letterOf } from '../../src/domains/team/letter.ts'
import { ALL, type TeamEvent } from '../../src/domains/team/record.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { readCommentAsks } from '../../src/read/comment-asks.ts'
import { readLetter, readQueuePauses } from '../../src/read/letter.ts'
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

const facts = (over: Partial<LetterFacts> = {}): LetterFacts => ({
  now: MORNING,
  headline: HEADLINE,
  events: seededDay(),
  queuePauses: [{ project: 'weatherorb', by: 'owner', reason: 'frozen' }],
  commentAsks: [],
  ...over,
})

describe('letterOf', () => {
  test('a seeded day yields the same text twice', () => {
    const text = letterOf(facts())
    expect(letterOf(facts())).toBe(text)
    expect(text.split('\n')).toEqual([
      HEADLINE,
      'Queue Manager - stale waits 28 to 3 - oldest: issue_12, review',
      'Basalt Maintainer - no shift in 24 h',
      'Budget: Basalt Maintainer parked, 6.2 of 6 $ spent',
      'Needs you: 1 referral past due: issue_5 (Queue Manager)',
      'Idle: Basalt Maintainer, 2 of 2 shifts in 7 days ended nothing',
      'Paused: the team by owner: core update',
      'Drain: weatherorb by owner: frozen',
    ])
  })

  test('one line per member, cut to 160 characters, and ten lines at most', () => {
    const long = shift(4, 'basalt-maintainer', 1, 'acted', `release lag 0 - ${'x '.repeat(120)}`)
    const lines = letterOf(facts({ events: [...seededDay(), long] })).split('\n')
    expect(lines.filter((line) => line.startsWith('Basalt Maintainer - '))).toHaveLength(1)
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(LETTER_LINE_MAX)
    const many = Array.from({ length: 12 }, (_, i) => ({ project: `p${i}`, by: null, reason: null }))
    const cut = letterOf(facts({ queuePauses: many })).split('\n')
    expect(cut).toHaveLength(LETTER_MAX_LINES)
    expect(cut.at(-1)).toContain('more lines')
    expect(cut.some((line) => line.startsWith('Needs you: '))).toBe(true)
  })

  test('a line is cleaned whole, before it is cut', () => {
    const word = 'x'.repeat(40)
    const long = shift(5, 'queue-manager', 1, 'acted', `${'a '.repeat(60)}${word}`)
    const text = letterOf(facts({ events: [long] }), (line) => line.replace(word, '[secret]'))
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
    expect(letterOf(facts({ events: [], queuePauses: [], headline: null })).split('\n')).toEqual([
      'The headline could not be read',
      'Queue Manager - no shift in 24 h',
      'Basalt Maintainer - no shift in 24 h',
    ])
  })
})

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
    expect(letter?.text).toContain('Budget: Basalt Maintainer parked')
    expect(letter?.text).toContain('Paused: the team by owner: core update')
    expect(letter?.sentAt).not.toBeNull()
    expect(letter?.openedAt).toBeNull()
    // a tap goes to Needs-you with the day, so the first visit by it is the letter's open
    expect(sent[0]?.link).toBe(`http://127.0.0.1:1/needs-you?letter=${WEEK}`)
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
