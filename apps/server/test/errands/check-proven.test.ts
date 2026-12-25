import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { finishErrand, raiseErrand } from '../../src/app/checkpoints.ts'
import { checkErrandNow } from '../../src/app/checkpoints-check.ts'
import type { CheckpointLoopDeps } from '../../src/app/checkpoints-loop.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import type { CheckRun } from '../../src/domains/errands/request.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, portError, type Result } from '../../src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

/** An Errand's check closes it only after it has once exited 0, over a real Postgres. */
let db: TestCluster
const clock: FixedClock = fixedClock('2026-12-07T08:00:00Z')
let deps: CheckpointLoopDeps
let answer: CheckRun

const exit = (code: number, output = ''): CheckRun => ({ exit: code, timedOut: false, output })

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

beforeEach(async () => {
  await resetMigrated(db.sql)
  answer = exit(0)
  deps = {
    uow: postgresUnitOfWork(db.sql, (tx) => ({
      work: postgresWorkStore(tx),
      checkpoints: postgresCheckpointStore(tx),
      errands: postgresErrandStore(tx),
      later: postgresLaterStore(tx),
    })),
    clock,
    ids: sequentialIds(),
    blobs: { put: async () => err(portError('unreadable', 'x')), get: async () => err(portError('unreadable', 'x')) },
    consoleUrl: 'https://console.example.test',
    checks: {
      run: async () => {
        expect(deps.uow.inTransaction()).toBe(false)
        return answer
      },
    },
  } as unknown as CheckpointLoopDeps
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

async function workingIssue(): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: {
        kind: 'filed',
        payload: { repo: 'example', title: 'ship the change', kind: 'feature', origin: 'you' },
        actor: 'factory',
      },
    }),
  )
  const id = filed.issue.id
  const record = async (name: string, event: AnyIssueEvent) =>
    value(await recordIssueEvent(deps, { issueId: id, key: key('test', id, name), event }))
  await record('settled', { kind: 'settled', payload: {}, actor: 'factory' })
  await record('admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
  await record('lead_started', { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' })
  return id
}

const raise = async (issueId: IssueId, call?: string, check = 'drive-missing') =>
  value(
    await raiseErrand(deps, {
      issueId,
      attempt: 1,
      ...(call ? { call } : {}),
      raw: {
        need: 'hands',
        host: 'iphone',
        tried: 'looked for a route: none',
        summary: 'Plug in the drive',
        check,
      },
    }),
  )
const row = async (id: string) => (await db.sql`SELECT * FROM factory.errands WHERE id = ${id}`)[0]
const notes = async (issueId: IssueId): Promise<string[]> =>
  (
    await db.sql`SELECT payload->>'text' AS text FROM factory.issue_events
      WHERE issue_id = ${issueId} AND kind = 'noted'`
  ).map((noted: { text: string }) => noted.text)

describe("an Errand's check", () => {
  for (const [name, run] of [
    ['prose that exits 2', exit(2, 'sh: syntax error')],
    ['inverted, exit 1 while the step is missing', exit(1)],
  ] as const) {
    test(`${name}: the Errand stays open at the raise and later, and the lead is told once`, async () => {
      answer = run
      const issueId = await workingIssue()
      const raised = await raise(issueId)
      expect(raised.check).toMatchObject({ exit: run.exit, output: run.output })
      expect(raised.check?.next).toContain('--call')
      expect(raised.errand.checkNote).toStartWith('the check is broken')
      expect(value(await checkErrandNow(deps, { errandId: raised.errand.id })).outcome).toBe('broken')
      expect(await row(raised.errand.id)).toMatchObject({ done_at: null, check_needed_at: null })
      const told = await notes(issueId)
      expect(told).toHaveLength(1)
      expect(told[0]).toContain(`exit ${run.exit}`)
      // the owner's done still closes it
      const done = value(await finishErrand(deps, { errandId: raised.errand.id, note: 'plugged in' }))
      expect(done.errand).toMatchObject({ closedKind: 'done', closedBy: 'owner' })
    })
  }

  test('a bare reachability probe that passes at the raise: no re-raise instruction, the desk pass closes it and tells the Issue', async () => {
    answer = exit(0, 'ok')
    const issueId = await workingIssue()
    const raised = await raise(issueId, undefined, 'ssh example.com true')
    expect(raised.check).toMatchObject({ exit: 0, output: 'ok' })
    expect(raised.check?.next).toContain('closes on the desk pass')
    expect(raised.check?.next).not.toContain('raise it again')
    expect(raised.check?.next).not.toContain('--call')
    expect(await row(raised.errand.id)).toMatchObject({ done_at: null })
    expect(value(await checkErrandNow(deps, { errandId: raised.errand.id })).outcome).toBe('closed')
    expect(await row(raised.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
    const told = await db.sql`SELECT count(*)::int AS n FROM factory.issue_events
      WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(told[0]).toMatchObject({ n: 1 })
  })

  test('exit 0 and later 1 closes it as not needed', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    expect(raised.check).toBeUndefined()
    expect(await row(raised.errand.id)).toMatchObject({ check_needed_at: clock.now() })
    answer = exit(1)
    expect(value(await checkErrandNow(deps, { errandId: raised.errand.id })).outcome).toBe('closed')
    expect(await row(raised.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
  })

  test('closed by its lead and raised again with the same summary under a new --call is a new open Errand', async () => {
    answer = exit(1)
    const issueId = await workingIssue()
    const first = await raise(issueId, 'first')
    value(
      await finishErrand(deps, {
        errandId: first.errand.id,
        note: 'the check is the wrong way round',
        outcome: 'not_needed',
        by: 'lead',
        issue: issueId,
      }),
    )
    answer = exit(0)
    const again = await raise(issueId, 'second')
    expect(again.result).toBe('applied')
    expect(again.errand.id).not.toBe(first.errand.id)
    expect(again.errand.doneAt).toBeNull()
  })
})
