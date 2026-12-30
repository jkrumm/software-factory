import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { postgresLoopStore } from '../../src/adapters/postgres/loop-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { fileIssue, recordIn, recordIssueEvent } from '../../src/app/issues.ts'
import { noteClaimStalls, steward, type StewardDeps } from '../../src/app/loops/steward.ts'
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
  db = await startMigratedCluster()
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

/** A lead lost three times: the machine's two restarts, then a wait for the steward. */
async function lostLead(w: ReturnType<typeof world>, name: string, detail: string) {
  const filed = await fileIssue(
    { ...w.writes, uow: w.uow },
    {
      key: key('filed', name),
      event: { kind: 'filed', payload: { repo: 'app', title: name, kind: 'bug', origin: 'you' }, actor: 'factory' },
    },
  )
  if (!filed.ok) throw new Error(JSON.stringify(filed.error))
  const id = filed.value.issue.id
  const record = async (step: string, event: AnyIssueEvent) => {
    const done = await recordIssueEvent({ ...w.writes, uow: w.uow }, { issueId: id, key: key('test', id, step), event })
    if (!done.ok || done.value.result !== 'applied') throw new Error(`${step}: ${JSON.stringify(done)}`)
  }
  await record('settled', { kind: 'settled', payload: {}, actor: 'factory' })
  for (const attempt of [1, 2, 3]) {
    await record(`admitted-${attempt}`, { kind: 'admitted', payload: {}, actor: 'factory' })
    await record(`started-${attempt}`, { kind: 'lead_started', payload: { attempt, terminal: 't' }, actor: 'factory' })
    await record(`gone-${attempt}`, { kind: 'lead_gone', payload: { attempt, detail }, actor: 'factory' })
  }
  return {
    id,
    lose: async (attempt: number) => {
      await record(`admitted-${attempt}`, { kind: 'admitted', payload: {}, actor: 'factory' })
      await record(`started-${attempt}`, {
        kind: 'lead_started',
        payload: { attempt, terminal: 't' },
        actor: 'factory',
      })
      await record(`gone-${attempt}`, { kind: 'lead_gone', payload: { attempt, detail }, actor: 'factory' })
    },
  }
}

test('a lost lead is requeued once by the steward, then stopped: one note, one signal per cause, no requeue after the note', async () => {
  const w = world()
  const findings: string[] = []
  const file: StewardDeps['file'] = async (_body, finding) => {
    findings.push(finding.subject)
    return ok({ outcome: 'filed', detail: 'new', issue: null, signal: null, reason: null })
  }
  const deps: StewardDeps = {
    ...depsOf(w, 'backoff', async () => {}, file),
    rules: { ...DEFAULT_STEWARD_RULES, minStallMs: 0, leadGoneMs: 0 },
  }
  const cause = 'git fetch failed'
  const first = await lostLead(w, 'lost to one cause', cause)
  const counted = pass()
  await steward(deps, first.id, counted)
  expect(counted).toMatchObject({ requeued: 1, problems: [] })
  expect((await w.kinds(first.id)).at(-1)).toBe('woken')

  // the next attempt is lost too: restarts 2 and one requeue are three in all
  await first.lose(4)
  const stopped = pass()
  await steward(deps, first.id, stopped)
  expect(stopped).toMatchObject({ requeued: 0, asked: 0, noted: 1, problems: [] })
  expect((await w.kinds(first.id)).at(-1)).toBe('noted')

  // the steward's own note is no news: the next passes neither requeue nor write again
  const kindsBefore = await w.kinds(first.id)
  for (let i = 0; i < 2; i++) await steward(deps, first.id, pass())
  expect(await w.kinds(first.id)).toEqual(kindsBefore)

  // five more Issues lost to the same cause: the same finding every time (intake files one signal for it)
  for (let n = 0; n < 5; n++) {
    const more = await lostLead(w, `lost to one cause ${n}`, cause)
    await steward(deps, more.id, pass())
    await more.lose(4)
    await steward(deps, more.id, pass())
  }
  expect(new Set(findings)).toEqual(new Set([`app:${cause}`]))
})

test('a claim that freed a moment ago is no stall, however old the refusals; one that stays free is', async () => {
  const w = world()
  const id = await w.blocked('refused for a claim')
  let now = T0.getTime()
  let free = true
  const deps = {
    ...w.writes,
    clock: { now: () => new Date(now) },
    uow: {
      run: (fn: (stores: object) => Promise<unknown>) =>
        w.uow.run(
          (stores) =>
            fn({
              ...stores,
              loopReads: {
                claimRefusals: async () => [
                  { issue: id, repo: 'app', since: new Date(T0.getTime() - 90 * 60_000), refusals: 20 },
                ],
              },
            }) as never,
        ),
    },
    claimStalled: async () => ok(free ? [{ issue: id, account: 'me' }] : []),
    claimStallMs: 15 * 60_000,
    claimSeenFree: new Map(),
  } as unknown as StewardDeps
  const stallsAfter = async (ms: number) => {
    now += ms
    const counted = pass()
    await noteClaimStalls(deps, counted)
    return counted.claimStalls
  }
  expect(await stallsAfter(0)).toBe(0)
  expect(await stallsAfter(60_000)).toBe(0)
  // taken and free again: the count starts over
  free = false
  expect(await stallsAfter(60_000)).toBe(0)
  free = true
  expect(await stallsAfter(60_000)).toBe(0)
  expect(await stallsAfter(120_000)).toBe(1)
  expect((await w.kinds(id)).at(-1)).toBe('noted')
})

test('a walled lead whose host has no open account ends its attempt and queues again, with no restart counted', async () => {
  const w = world()
  const id = await w.blocked('walled on a host')
  // the block is woken, so the lead hits the wall
  await w.uow.run(async ({ work }) => {
    const [row] = await db.sql`SELECT (wait ->> 'since')::int AS since FROM factory.issues WHERE id = ${id}`
    return recordIn(work, w.writes, {
      issueId: id,
      key: key('test', id, 'woken'),
      event: { kind: 'woken', payload: { since: row.since as number, detail: 'on' }, actor: 'steward' },
    })
  })
  await recordIssueEvent(
    { ...w.writes, uow: w.uow },
    {
      issueId: id,
      key: key('test', id, 'walled'),
      event: { kind: 'stalled', payload: { attempt: 1, cause: 'wall', detail: 'ran out' }, actor: 'factory' },
    },
  )
  const deps = {
    ...depsOf(w, 'backoff', async () => {}),
    seats: { seat: async () => ok({ account: 'me' }), move: async () => ok({ leaveHost: 'vps' }) },
    windows: { wall: async () => ok({ resetAt: new Date(T0.getTime() + 3_600_000) }) },
  } as unknown as StewardDeps
  const counted = pass()
  await steward(deps, id, counted)
  expect(counted).toMatchObject({ requeued: 1, problems: [] })
  expect((await w.kinds(id)).at(-1)).toBe('moved_host')
  const [row] = await db.sql`SELECT state, pinned FROM factory.issues WHERE id = ${id}`
  expect(row).toEqual({ state: 'queued', pinned: null })
})
