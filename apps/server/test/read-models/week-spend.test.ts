import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SubscriptionWeek, WeekShare, WeekSpendModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import { type LedgerReset, readWeekSpend } from '../../src/read/week-spend.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/**
 * The subscription week over a real Postgres, worked out by hand. One Max account whose window resets Friday 12:00 UTC;
 * the full week used 80 % of it. The `usage` relations are another component's, created here as tables.
 */
let db: TestCluster
let sql: SQL

const NOW = new Date('2026-11-18T12:00:00Z')
const RESET = new Date('2026-11-13T12:00:00Z')
const NEXT = new Date('2026-11-20T12:00:00Z')
let events = 0

const at = (iso: string) => new Date(iso)

/** A ledger line: the reset at `when` ended a window that was to end at `schedule`, with `weekly` percent used. */
const reset = (id: string, when: string, weekly: number, schedule = when): LedgerReset => ({
  id,
  at: at(when).getTime(),
  reset_at: at(schedule).getTime() / 1000,
  weekly,
  manual: when !== schedule,
})
const LEDGER = [reset('me', RESET.toISOString(), 80)]

const reading = (account: string, readAt: Date, used: number, resetsAt: Date) =>
  sql`INSERT INTO factory.capacity_readings (account, read_at, enabled, auth_ok, weekly_used, weekly_resets_at)
    VALUES (${account}, ${readAt}, true, true, ${used}, ${resetsAt})`

async function issue(id: string, repo: string, kind: string, tier: string) {
  await sql`INSERT INTO factory.issues (id, repo, state, version, kind, outcome, closed_at)
    VALUES (${id}, ${repo}, 'closed', 2, ${kind}, 'done', ${new Date('2026-11-11T00:00:00Z')})`
  events += 1
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`week_${events}`}, ${id}, ${`week_key_${events}`}, 'lead_started', ${{ attempt: 1, seat: { tier, effort: 'high' } }},
      'factory', ${new Date('2026-11-09T00:00:00Z')}, 'applied', 2, 'working', 'working')`
}

/** A usage session with its share of 2026-11-09 (inside the full week); `claude` is reported by the lead hooks of `of`. */
async function session(
  id: number,
  spec: {
    repo: string | null
    pct: number | null
    lane: string
    of?: string
    role?: string
    agent?: string
    family?: string
  },
) {
  const claude = `claude-${id}`
  await sql`INSERT INTO usage.sessions VALUES (${id}, ${claude}, NULL, ${spec.repo}, ${spec.lane},
    ${{ ...(spec.role ? { role: spec.role } : {}), ...(spec.agent ? { subagent_type: spec.agent } : {}) }})`
  await sql`INSERT INTO usage.session_week_share VALUES ('me', 'max', ${id}, '2026-11-09', ${spec.family ?? 'opus'}, ${spec.pct})`
  if (spec.of) {
    await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES (${`hook_${id}`}, ${`lead-${id}`}, ${spec.of}, 1, 'session_started', ${NOW}, ${NOW}, ${{ claudeSessionId: claude }})`
  }
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await sql`CREATE SCHEMA usage`
  await sql`CREATE TABLE usage.sessions (id bigint PRIMARY KEY, source_session_id text, issue_id text, repo text, lane text, lane_detail jsonb)`
  await sql`CREATE TABLE usage.session_week_share
    (account text, account_kind text, session_id bigint, day date, family text, week_pct float8)`
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', 'app', 'file', ${{}})`

  await issue('issue_1', 'app', 'feature', 'sonnet')
  await issue('issue_2', 'app', 'chore', 'opus')
  await session(1, { repo: 'app', pct: 20, lane: 'lead', role: 'lead', of: 'issue_1' })
  await session(2, { repo: 'app', pct: 5, lane: 'subagent', role: 'lead', agent: 'reviewer', of: 'issue_1' })
  await session(3, { repo: 'app', pct: 4, lane: 'subagent', agent: 'Explore', of: 'issue_1' })
  await session(4, { repo: 'app', pct: 10, lane: 'lead', role: 'lead', of: 'issue_2' })
  await session(5, { repo: 'app', pct: 8, lane: 'interactive', family: 'fable' })
  await session(6, { repo: 'acme/work', pct: 6, lane: 'interactive' })
  // a session without an Issue and without a repo, and one whose model has no weight
  await session(7, { repo: null, pct: 3, lane: 'lead', role: 'lead' })
  await session(8, { repo: 'app', pct: null, lane: 'interactive', family: 'haiku' })

  await reading('me', NOW, 30, NEXT)
})

afterAll(async () => {
  await db.stop()
})

const percents = (shares: readonly WeekShare[]) =>
  Object.fromEntries(shares.map((s) => [s.key, Math.round(s.percent * 100) / 100]))
const sum = (week: SubscriptionWeek, shares: readonly WeekShare[]) =>
  shares.reduce((total, s) => total + s.percent, (week.unusedPercent ?? 0) + week.leftPercent)
const read = (redact = false, resets: readonly LedgerReset[] = LEDGER, weeks = 1): Promise<WeekSpendModel> =>
  readWeekSpend(sql, { now: NOW, weeks, redact, resets })

describe('where the subscription week went', () => {
  test('the full week adds up to 100, with what cannot be joined as not known and the rest as unused', async () => {
    const week = (await read()).weeks[1] as SubscriptionWeek
    expect(week.accounts).toEqual([
      {
        account: 'me',
        from: '2026-11-06T12:00:00.000Z',
        to: '2026-11-13T12:00:00.000Z',
        units: 1,
        usedPercent: 80,
        unusedPercent: 20,
        scaled: null,
      },
    ])
    expect(week.unusedPercent).toBe(20)
    expect(percents(week.byKind)).toEqual({
      built: 20,
      upkeep: 10,
      reviews: 5,
      'his own sittings': 14,
      helpers: 4,
      // the session without an Issue (3) and the null weight (what the account used beyond the sum: 24)
      'not known': 27,
    })
    expect(percents(week.byProduct)).toEqual({ app: 47, work: 6, 'not known': 27 })
    expect(percents(week.byModel)).toEqual({ opus: 48, fable: 8, haiku: 0, 'not known': 24 })
    for (const shares of [week.byKind, week.byProduct, week.byModel]) expect(sum(week, shares)).toBeCloseTo(100)
    expect(week.seats.map((s) => [s.seat, s.changes, Math.round(s.medianPercent * 100) / 100])).toEqual([
      ['opus high', 1, 10],
      ['sonnet high', 1, 29],
    ])
  })

  test('a seat carries its first checks, a product its changes finished done', async () => {
    await sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at)
      VALUES ('watch_1', 'issue_1', 1, 1, ${NOW}, 0, 'passed', ${NOW}), ('watch_2', 'issue_2', 1, 1, ${NOW}, 0, 'regressed', ${NOW})`
    const week = (await read()).weeks[1] as SubscriptionWeek
    await sql`DELETE FROM factory.quality_watches`
    expect(week.byProduct.find((p) => p.key === 'app')?.ships).toBe(2)
    expect(week.seats.map((s) => [s.seat, s.firstPassed, s.firstWatched])).toEqual([
      ['opus high', 0, 1],
      ['sonnet high', 1, 1],
    ])
  })

  test('a week a price offer ran in says its words, one outside says none', async () => {
    const offer = {
      kind: 'price',
      from: at('2026-11-07T00:00:00Z').getTime(),
      to: at('2026-11-08T00:00:00Z').getTime(),
      words: 'Half',
    }
    const model = await readWeekSpend(sql, { now: NOW, weeks: 1, redact: false, resets: LEDGER, offers: [offer] })
    expect(model.weeks.map((w) => w.offers)).toEqual([[], ['Half']])
  })

  test('the running week has what is left and nothing expired', async () => {
    const week = (await read()).weeks[0] as SubscriptionWeek
    expect(week.running).toBe(true)
    expect(week.unusedPercent).toBeNull()
    expect(week.leftPercent).toBe(70)
    expect(percents(week.byKind)['not known']).toBe(30)
  })

  test('a window no reading says anything about counts whole, all of it not known', async () => {
    const week = (await read(false, LEDGER, 2)).weeks[2] as SubscriptionWeek
    expect(week.accounts[0]).toMatchObject({ usedPercent: null, unusedPercent: null })
    expect(week.unusedPercent).toBeNull()
    expect(percents(week.byKind)['not known']).toBe(100)
  })

  test('a reset that moved the schedule ends a window there, and an account no longer read has none', async () => {
    // an account that reset on Fridays 12:00; on Tuesday a manual reset moved it to Tuesdays 10:00
    const moved = [
      ...LEDGER,
      reset('two', '2026-11-13T12:00:00Z', 60),
      reset('two', '2026-11-17T10:00:00Z', 40, '2026-11-20T12:00:00Z'),
    ]
    await reading('two', NOW, 0, at('2026-11-24T10:00:00Z'))
    await reading('gone', at('2026-10-01T00:00:00Z'), 10, at('2026-10-02T00:00:00Z'))
    const model = await read(false, moved, 2)
    await sql`DELETE FROM factory.capacity_readings WHERE account IN ('two', 'gone')`
    const of = (back: number) =>
      model.weeks[back]?.accounts.map(
        (a) => `${a.account} ${a.from.slice(5, 16)} ${a.to.slice(5, 16)} ${a.usedPercent}/${a.unusedPercent}`,
      )
    expect(of(1)).toEqual(['me 11-06T12:00 11-13T12:00 80/20', 'two 11-13T12:00 11-17T10:00 40/0'])
    expect(of(2)).toEqual(['me 10-30T12:00 11-06T12:00 null/null', 'two 11-06T12:00 11-13T12:00 60/40'])
  })

  test('an early reset that keeps the schedule adds what was used and expires nothing', async () => {
    const early = [...LEDGER, reset('me', '2026-11-10T08:00:00Z', 50, RESET.toISOString())]
    const week = (await read(false, early)).weeks[1] as SubscriptionWeek
    expect(week.accounts[0]).toMatchObject({ usedPercent: 130, unusedPercent: 20 })
  })

  test('a change counts only what the weeks count: an account without a reading is in neither', async () => {
    await sql`INSERT INTO usage.session_week_share VALUES ('other', 'max', 1, '2026-11-09', 'opus', 40)`
    const week = (await read()).weeks[1] as SubscriptionWeek
    await sql`DELETE FROM usage.session_week_share WHERE account = 'other'`
    expect(week.seats.find((s) => s.seat === 'sonnet high')?.medianPercent).toBeCloseTo(29)
  })

  test('a product is the repos the products file names, and a path counts as its repo', async () => {
    const productsFile = { products: [{ name: 'Suite', repos: ['app'] }] }
    const model = await readWeekSpend(sql, { now: NOW, weeks: 1, redact: false, resets: LEDGER, productsFile })
    expect(percents((model.weeks[1] as SubscriptionWeek).byProduct)).toEqual({
      Suite: 47,
      work: 6,
      'not known': 27,
    })
  })

  test('a work repo is work-repo for a caller that may not hear its name', async () => {
    const week = (await read(true)).weeks[1] as SubscriptionWeek
    expect(percents(week.byProduct)).toEqual({ app: 47, 'work-repo': 6, 'not known': 27 })
    expect(JSON.stringify(week)).not.toContain('"work"')
  })

  test('an open repo named with its owner stays one product, for the read token too', async () => {
    await sql`UPDATE usage.sessions SET repo = 'acme/app' WHERE id = 5`
    const week = (await read(true)).weeks[1] as SubscriptionWeek
    await sql`UPDATE usage.sessions SET repo = 'app' WHERE id = 5`
    expect(percents(week.byProduct)).toEqual({ app: 47, 'work-repo': 6, 'not known': 27 })
  })

  test('weights that say more than the account used are scaled to it', async () => {
    const week = (await read(false, [reset('me', RESET.toISOString(), 28)])).weeks[1] as SubscriptionWeek
    expect(week.accounts[0]?.scaled).toBeCloseTo(0.5)
    expect(percents(week.byKind).built).toBe(10)
    // a change's figure is at the same scale as the parts
    expect(week.seats.find((s) => s.seat === 'sonnet high')?.medianPercent).toBeCloseTo(14.5)
    expect(sum(week, week.byKind)).toBeCloseTo(100)
  })

  test('the usage database away: said, with no figures', async () => {
    await sql`ALTER SCHEMA usage RENAME TO usage_away`
    const model = await read()
    await sql`ALTER SCHEMA usage_away RENAME TO usage`
    expect(model).toMatchObject({ unavailable: 'the usage database cannot be read', weeks: [] })
    expect(model.unavailableSince).toBe(NOW.toISOString())
  })
})
