import { afterAll, beforeAll, expect, test } from 'bun:test'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg-shared'
import { postgresLoopStore } from '../../src/adapters/postgres/loop-store.ts'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { steward, type StewardDeps } from '../../src/app/loops/steward.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { DEFAULT_STEWARD_RULES, LEFT_UNDONE } from '../../src/domains/planning/stall.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { fakeAgw } from '../support/agw.ts'

/*
 * An ask takes minutes. An owner's note that lands after the steward read a stall leaves the stall as it is, so only the
 * version tells: no backoff and no drop may be written past it.
 */
let db: TestCluster
/** one id source for the file: the worlds share one database */
const ids = sequentialIds()
const T0 = new Date('2026-11-30T12:00:00Z')

beforeAll(async () => {
  db = await startTestCluster()
  await migrate(db.sql, await loadMigrations())
})
afterAll(() => db.stop())

function world() {
  const uow = postgresUnitOfWork(db.sql, (tx) => ({ work: postgresWorkStore(tx), loops: postgresLoopStore(tx) }))
  const writes = { clock: fixedClock(T0), ids }
  const record = async (issueId: IssueId, name: string, event: AnyIssueEvent) => {
    const done = await recordIssueEvent({ ...writes, uow }, { issueId, key: key('test', issueId, name), event })
    if (!done.ok || done.value.result !== 'applied') throw new Error(`${name}: ${JSON.stringify(done)}`)
  }
  const blocked = async (name: string) => {
    const filed = await fileIssue(
      { ...writes, uow },
      {
        key: key('filed', name),
        event: { kind: 'filed', payload: { repo: 'app', title: name, kind: 'bug', origin: 'you' }, actor: 'factory' },
      },
    )
    if (!filed.ok) throw new Error(JSON.stringify(filed.error))
    const id = filed.value.issue.id
    await record(id, 'settled', { kind: 'settled', payload: {}, actor: 'factory' })
    await record(id, 'admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
    await record(id, 'started', { kind: 'lead_started', payload: { attempt: 1, terminal: 't' }, actor: 'factory' })
    await record(id, 'stalled', {
      kind: 'stalled',
      payload: { attempt: 1, cause: 'blocked', detail: 'no API' },
      actor: 'lead',
    })
    return id
  }
  const note = (id: IssueId) =>
    record(id, 'late-note', { kind: 'noted', payload: { text: 'the fix landed' }, actor: 'owner' })
  const kinds = async (id: IssueId) =>
    (
      await db.sql`SELECT kind FROM factory.issue_events WHERE issue_id = ${id} AND result = 'applied' ORDER BY version`
    ).map((row: { kind: string }) => row.kind)
  return { uow, writes, blocked, note, kinds }
}

const pass = () => ({
  looked: 0,
  quiet: 0,
  woken: 0,
  requeued: 0,
  asked: 0,
  errands: 0,
  dropped: 0,
  settled: 0,
  noted: 0,
  deferred: 0,
  claimStalls: 0,
  problems: [] as string[],
})

/** Only what one stalled `blocked` Issue reaches; `during` runs while the workflow answers `action`. */
const depsOf = (
  w: ReturnType<typeof world>,
  action: 'backoff' | 'drop',
  during: () => Promise<void>,
  file: StewardDeps['file'] = async () =>
    ok({ outcome: 'filed', detail: 'new', issue: null, signal: null, reason: null }),
): StewardDeps =>
  ({
    ...w.writes,
    uow: w.uow,
    // a steward answer is held to the Errand rules, which read the MacBook alias here
    checkpoints: {},
    agw: fakeAgw({
      steward: async () => {
        await during()
        return ok({ action, note: '', reason: 'the cause is outside the lead' })
      },
    }),
    rules: { ...DEFAULT_STEWARD_RULES, minStallMs: 0 },
    retryMs: 60_000,
    file,
  }) as unknown as StewardDeps

test('a note that lands while the workflow answers stops the backoff and the drop', async () => {
  const w = world()
  for (const action of ['backoff', 'drop'] as const) {
    const id = await w.blocked(`note during the ask, ${action}`)
    const counted = pass()
    let filed = 0
    const file: StewardDeps['file'] = async () => {
      filed++
      return ok({ outcome: 'filed', detail: 'new', issue: null, signal: null, reason: null })
    }
    await steward(
      depsOf(w, action, () => w.note(id), file),
      id,
      counted,
    )
    expect(filed).toBe(0)
    expect(counted.problems).toEqual([])
    expect(counted).toMatchObject({ asked: 1, deferred: 0, dropped: 0 })
    expect((await w.kinds(id)).slice(-2)).toEqual(['stalled', 'noted'])
  }
})

test('a note that lands while the drop files its signal stops the close', async () => {
  const w = world()
  const id = await w.blocked('note during the filing')
  const counted = pass()
  const deps = depsOf(
    w,
    'drop',
    async () => {},
    async () => {
      await w.note(id)
      return ok({ outcome: 'filed', detail: 'new', issue: 'issue_kept' as IssueId, signal: null, reason: null })
    },
  )
  await steward(deps, id, counted)
  expect(counted.problems).toEqual([])
  expect(counted.dropped).toBe(0)
  expect((await w.kinds(id)).slice(-2)).toEqual(['stalled', 'noted'])
})

test('with nothing new the same answers are written', async () => {
  const w = world()
  const keeps: StewardDeps['file'] = async () =>
    ok({ outcome: 'filed', detail: 'new', issue: 'issue_kept' as IssueId, signal: null, reason: null })
  for (const [action, last] of [
    ['backoff', 'deferred'],
    ['drop', 'closed'],
  ] as const) {
    const id = await w.blocked(`quiet, ${action}`)
    await steward(
      depsOf(w, action, async () => {}, keeps),
      id,
      pass(),
    )
    expect((await w.kinds(id)).at(-1)).toBe(last)
  }
})

test('a drop whose intake keeps no Issue backs off on the top rung: the Issue stays open, with the reason', async () => {
  const w = world()
  const id = await w.blocked('intake keeps nothing')
  const counted = pass()
  const file: StewardDeps['file'] = async () =>
    ok({ outcome: 'dropped', detail: 'quiet', issue: null, signal: null, reason: 'the budget is spent' })
  await steward(
    depsOf(w, 'drop', async () => {}, file),
    id,
    counted,
  )
  expect(counted.problems).toEqual([])
  expect(counted).toMatchObject({ dropped: 0, deferred: 1 })
  expect((await w.kinds(id)).slice(-2)).toEqual(['noted', 'deferred'])
  const noted =
    await db.sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'noted' ORDER BY version`
  expect(JSON.stringify(noted)).toContain('the budget is spent')
  const deferred =
    await db.sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'deferred' ORDER BY version`
  expect(deferred.at(-1)?.payload).toMatchObject({ until: new Date(T0.getTime() + 12 * 60 * 60_000).toISOString() })
})

test('a drop whose signal is kept by an Issue closes the Issue dropped', async () => {
  const w = world()
  const kept = await w.blocked('the work lives here')
  const id = await w.blocked('kept by an Issue')
  const counted = pass()
  const file: StewardDeps['file'] = async () =>
    ok({ outcome: 'filed', detail: 'new', issue: kept, signal: null, reason: null })
  await steward(
    depsOf(w, 'drop', async () => {}, file),
    id,
    counted,
  )
  expect(counted.problems).toEqual([])
  expect(counted.dropped).toBe(1)
  expect((await w.kinds(id)).at(-1)).toBe('closed')
})

test('the work of an Issue that an earlier drop left undone is not filed again: its drop closes it', async () => {
  const w = world()
  const id = await w.blocked(`${LEFT_UNDONE}an earlier drop`)
  const counted = pass()
  let filed = 0
  const file: StewardDeps['file'] = async () => {
    filed++
    return ok({ outcome: 'filed', detail: 'new', issue: null, signal: null, reason: null })
  }
  await steward(
    depsOf(w, 'drop', async () => {}, file),
    id,
    counted,
  )
  expect(filed).toBe(0)
  expect(counted.dropped).toBe(1)
  expect((await w.kinds(id)).at(-1)).toBe('closed')
})
