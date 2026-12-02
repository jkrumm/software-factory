import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import { passIssueRows } from '../../src/adapters/postgres/issue-rows.ts'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { fileIssue, type IssueWrites, recordIssueEvent } from '../../src/app/issues.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import type { AnyIssueEvent, EventKind, IssueEvent } from '../../src/domains/work/events.ts'
import { candidates } from '../../src/domains/work/explore.ts'
import type { Issue } from '../../src/domains/work/issue.ts'
import { apply } from '../../src/domains/work/machine.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import type { Actor } from '../../src/kernel/events.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import type { Result } from '../../src/kernel/result.ts'
import { issueDetail, listCards } from '../../src/read/issues.ts'

/**
 * The replay test: Issues driven through the real write path, each by its own seeded walk over the event space the model
 * test plays (`candidates`), and then every Issue of the database replayed against its row `factory.issues`.
 */
const ISSUES = 30
const MAX_STEPS = 40
const HOUR_MS = 60 * 60_000

let db: TestCluster
beforeAll(async () => {
  db = await startTestCluster()
})
afterAll(async () => {
  await db.stop()
})

const clock = fixedClock('2026-03-01T12:00:00Z')
let ids = sequentialIds()
let deps: { uow: IssueWrites; clock: typeof clock; ids: typeof ids }

beforeEach(async () => {
  await db.sql`DROP SCHEMA IF EXISTS factory CASCADE`
  await migrate(db.sql, await loadMigrations())
  clock.set(new Date('2026-03-01T12:00:00Z'))
  ids = sequentialIds()
  deps = { uow: postgresUnitOfWork(db.sql, (tx) => ({ work: postgresWorkStore(tx) })), clock, ids }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

const ev = <K extends EventKind>(kind: K, payload: IssueEvent<K>['payload'], actor: Actor) =>
  ({ kind, payload, actor }) as AnyIssueEvent

let sent = 0
async function newIssue(): Promise<Issue> {
  const filed: IssueEvent<'filed'> = {
    kind: 'filed',
    payload: {
      repo: 'example',
      title: 'the probe fails',
      kind: 'bug',
      origin: 'you',
      seat: { tier: 'sonnet', effort: 'high' },
      checkpoint: 'spec',
    },
    actor: 'factory',
  }
  return value(await fileIssue(deps, { key: key('filed', 'signal', ids.next('signal')), event: filed })).issue
}

async function send(issue: Issue, event: AnyIssueEvent): Promise<Issue> {
  sent++
  const recorded = value(await recordIssueEvent(deps, { issueId: issue.id, key: key(issue.id, `e${sent}`), event }))
  return recorded.issue
}

/** mulberry32, as the model test: the same walk for the same seed. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

async function walk(seed: number): Promise<Issue> {
  const random = prng(seed)
  let issue = await newIssue()
  const steps = 1 + Math.floor(random() * MAX_STEPS)
  for (let step = 0; step < steps; step++) {
    clock.advance(1 + Math.floor(random() * 2 * HOUR_MS))
    const options = candidates(issue, clock.now())
    // half the picks move the Issue, as in the model test, so a walk gets deep
    const moving = options.filter((option) => apply(issue, option, { now: clock.now() }).result === 'applied')
    const from = random() < 0.5 && moving.length ? moving : options
    const chosen = from[Math.floor(random() * from.length)]
    if (chosen) issue = await send(issue, chosen)
  }
  return issue
}

const FOLDED_NULL = `title = NULL, kind = NULL, origin = NULL, seat = NULL, size = NULL, checkpoint = NULL, attempt = NULL,
  watch = NULL, filed_at = NULL, updated_at = NULL, closed_at = NULL, wait = NULL`

describe('the Issue row is the fold of its events', () => {
  test('every Issue the write path made replays to its row, every column', async () => {
    for (let seed = 1; seed <= ISSUES; seed++) await walk(seed)
    const pass = await passIssueRows(db.sql, { repair: false, kept: true })
    expect(pass).toEqual({ issues: ISSUES, unfilled: 0, mismatches: [], written: 0, unreplayable: [] })
    const states: { state: string }[] = await db.sql`SELECT DISTINCT state FROM factory.issues`
    // the walks reach far: a pass over Issues that all stayed settling would prove little
    expect(states.length).toBeGreaterThan(4)
  })

  test('a settled kind and size, a seat, a timed wait and a close are on the row', async () => {
    const issue = await newIssue()
    clock.advance(HOUR_MS)
    await send(issue, ev('settled', { kind: 'feature', size: 'large' }, 'factory'))
    await send(issue, ev('seated', { tier: 'opus', effort: 'high' }, 'owner'))
    await send(issue, ev('admitted', {}, 'factory'))
    clock.advance(HOUR_MS)
    await send(issue, ev('deferred', { attempt: 1, until: '2026-03-02T00:00:00Z', reason: 'the window opens' }, 'lead'))
    const [waiting] = await db.sql`SELECT kind, size, seat, checkpoint, attempt, wait, updated_at FROM factory.issues`
    expect(waiting).toMatchObject({
      kind: 'feature',
      size: 'large',
      seat: { tier: 'opus', effort: 'high' },
      checkpoint: 'spec',
      attempt: 1,
      wait: { reason: 'timer', until: '2026-03-02T00:00:00Z', detail: 'the window opens' },
      updated_at: new Date('2026-03-01T14:00:00Z'),
    })
    clock.advance(HOUR_MS)
    await send(issue, ev('cancelled', { reason: 'not now' }, 'owner'))
    const [closed] = await db.sql`SELECT state, wait, closed_at, filed_at FROM factory.issues`
    expect(closed).toEqual({
      state: 'closed',
      wait: null,
      closed_at: new Date('2026-03-01T15:00:00Z'),
      filed_at: new Date('2026-03-01T12:00:00Z'),
    })
  })

  test('a row an earlier release wrote is filled by its next event and by the pass, and a second pass writes nothing', async () => {
    const a = await newIssue()
    const b = await newIssue()
    await db.sql.unsafe(`UPDATE factory.issues SET ${FOLDED_NULL}`)
    const before = await passIssueRows(db.sql, { repair: false, kept: true })
    expect(before).toMatchObject({ issues: 2, unfilled: 2, mismatches: [], written: 0 })
    // a lead started on the earlier release goes on here: its next event writes the whole row
    await send(a, ev('settled', {}, 'factory'))
    const [row] = await db.sql`SELECT title, filed_at FROM factory.issues WHERE id = ${a.id}`
    expect(row).toEqual({ title: 'the probe fails', filed_at: new Date('2026-03-01T12:00:00Z') })
    expect(await passIssueRows(db.sql, { repair: true, kept: false })).toMatchObject({ unfilled: 1, written: 1 })
    expect(await passIssueRows(db.sql, { repair: true, kept: false })).toMatchObject({ unfilled: 0, written: 0 })
    expect(await passIssueRows(db.sql, { repair: false, kept: true })).toMatchObject({ mismatches: [], unfilled: 0 })
    expect(b.id).toBe('issue_2' as IssueId)
  })

  test('a row a rolled-back release moved without its folded columns is a mismatch, and the pass rewrites it', async () => {
    const issue = await newIssue()
    clock.advance(HOUR_MS)
    await send(issue, ev('settled', { kind: 'feature' }, 'factory'))
    const [old] = await db.sql`SELECT kind, updated_at FROM factory.issues`
    clock.advance(HOUR_MS)
    await send(issue, ev('admitted', {}, 'factory'))
    // the earlier release's update: state and version move, the folded columns stay as they were
    await db.sql`UPDATE factory.issues SET attempt = 0, updated_at = ${old?.updated_at}`
    const seen = await passIssueRows(db.sql, { repair: false, kept: true })
    expect(seen.mismatches).toEqual([{ id: issue.id, columns: ['attempt', 'updated_at'] }])
    expect(await passIssueRows(db.sql, { repair: true, kept: false })).toMatchObject({ written: 1 })
    expect(await passIssueRows(db.sql, { repair: false, kept: true })).toMatchObject({ mismatches: [], written: 0 })
  })

  test('a log that does not replay is named, and the pass goes on', async () => {
    await newIssue()
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_99', 'example', 'settling', 1)`
    const pass = await passIssueRows(db.sql, { repair: true, kept: true })
    expect(pass.issues).toBe(2)
    expect(pass.unreplayable).toEqual([
      { id: 'issue_99', detail: 'issue issue_99: its log does not begin with filed', filled: false },
    ])
  })
})

describe('the Issue read takes the row and folds only an unfilled one', () => {
  test('a card reads the same from the columns as from the events', async () => {
    for (let seed = 1; seed <= 10; seed++) await walk(seed)
    const read = { sql: db.sql, clock, deriveSession }
    const list = () => listCards(read, { scope: 'all', limit: 100, quota: new Map() })
    const detail = () => issueDetail(read, { id: 'issue_3', quota: new Map() })
    const [filledList, filledDetail] = [await list(), await detail()]
    await db.sql.unsafe(`UPDATE factory.issues SET ${FOLDED_NULL}`)
    expect(await list()).toEqual(filledList)
    expect(await detail()).toEqual(filledDetail)
    expect(filledList.map((card) => card.filedTitle)).toEqual(Array(10).fill('the probe fails'))
  })
})
