import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { finishErrand, raiseErrand } from '../../src/app/checkpoints.ts'
import { screenErrands } from '../../src/app/checkpoints-errands.ts'
import type { CheckpointLoopDeps } from '../../src/app/checkpoints-loop.ts'
import { joinErrands } from '../../src/app/errand-join.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok, type Result } from '../../src/kernel/result.ts'
import { readNeeds } from '../../src/read/needs.ts'
import { fakeAgw } from '../support/agw.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const clock = fixedClock('2026-03-01T12:00:00Z')
const QM = 'team:queue-manager'
let db: TestCluster
let deps: CheckpointLoopDeps

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

beforeEach(async () => {
  await resetMigrated(db.sql)
  deps = {
    uow: postgresUnitOfWork(db.sql, (tx) => ({
      work: postgresWorkStore(tx),
      checkpoints: postgresCheckpointStore(tx),
      errands: postgresErrandStore(tx),
      later: postgresLaterStore(tx),
    })),
    clock,
    ids: sequentialIds(),
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    agw: fakeAgw({ errandScreen: async () => ok({ verdict: 'pass', reason: 'a person must do it' }) }),
    recheckAfterMs: 0,
    consoleUrl: 'https://console.example.test',
  } as unknown as CheckpointLoopDeps
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

const record = async (issueId: IssueId, event: AnyIssueEvent) =>
  value(await recordIssueEvent(deps, { issueId, key: key('test', issueId, event.kind), event }))

async function workingIssue(): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: {
        kind: 'filed',
        payload: { repo: 'example', title: 'the battery', kind: 'bug', origin: 'you' },
        actor: 'factory',
      },
    }),
  )
  const id = filed.issue.id
  await record(id, { kind: 'settled', payload: {}, actor: 'factory' })
  await record(id, { kind: 'admitted', payload: {}, actor: 'factory' })
  await record(id, { kind: 'lead_started', payload: { attempt: 1, terminal: `t-${id}` }, actor: 'factory' })
  return id
}

async function reached(issueId: IssueId, summary: string, raw: Record<string, unknown> = {}) {
  const raised = value(
    await raiseErrand(deps, {
      issueId,
      attempt: 1,
      raw: {
        summary,
        detail: `Do: ${summary}`,
        tried: 'looked for another way',
        need: 'hands',
        host: 'portal',
        ...raw,
      },
    }),
  )
  value(await screenErrands(deps))
  return raised.errand
}

const waitOf = async (issueId: IssueId): Promise<unknown> => {
  const [row] = await db.sql`SELECT wait->'holds'->>'id' AS id FROM factory.issues WHERE id = ${issueId}`
  return (row as { id: string }).id
}

describe('two Errands of one matter', () => {
  test('joined after both reached him: one stays, and every Issue of the first waits on it', async () => {
    const [a, b, c] = [await workingIssue(), await workingIssue(), await workingIssue()]
    const kept = await reached(a, 'Charge the bedroom light switch battery')
    const first = await reached(b, 'Replace the cell in the hallway remote')
    // a third Issue already waits on the one that goes
    const joiner = value(
      await raiseErrand(deps, {
        issueId: c,
        attempt: 1,
        raw: { summary: 'x', tried: 'looked', need: 'hands', host: 'portal', join: first.id },
      }),
    )
    expect(joiner.result).toBe('joined')
    expect((await readNeeds(db.sql, clock.now())).items.filter((i) => i.kind === 'errand')).toHaveLength(2)

    const joined = value(await joinErrands(deps, { errandId: first.id, into: kept.id, by: QM }))
    expect(joined.result).toBe('joined')

    const open = (await readNeeds(db.sql, clock.now())).items.filter((i) => i.kind === 'errand')
    expect(open.map((i) => i.id)).toEqual([kept.id])
    expect(open[0]?.joinedIssues.toSorted()).toEqual([b, c].toSorted())
    expect(await waitOf(b)).toBe(kept.id)
    expect(await waitOf(c)).toBe(kept.id)
    expect(value(await joinErrands(deps, { errandId: first.id, into: kept.id, by: QM })).result).toBe('replayed')

    // closing the one that stays ends all three waits
    value(await finishErrand(deps, { errandId: kept.id, note: 'done', by: 'owner' }))
    const rows = await db.sql`SELECT state FROM factory.issues`
    expect(rows.map((row: { state: string }) => row.state)).toEqual(['working', 'working', 'working'])
  })

  test('a member moves a wait and raises nothing of its own', async () => {
    const a = await workingIssue()
    const event: AnyIssueEvent = {
      kind: 'errand_raised',
      payload: { attempt: 1, errand: { id: 'errand_9', summary: 'x' } },
      actor: QM,
    }
    const recorded = value(await recordIssueEvent(deps, { issueId: a, key: key('test', a, 'member'), event }))
    expect(recorded.result).toBe('refused')
  })

  test('a command or an approval is never dropped by a join', async () => {
    const [a, b, c] = [await workingIssue(), await workingIssue(), await workingIssue()]
    const plain = await reached(a, 'Charge the bedroom light switch battery')
    const command = await reached(b, 'Restart the sync agent by hand', { cmd: './restart.sh', host: 'macbook' })
    // a lead cannot state an approval: the rules decide it is one
    const approval = await reached(c, 'Say yes to the schema drop', { cmd: './drop.sh', host: 'macbook' })
    await db.sql`UPDATE factory.errands SET need = 'approval' WHERE id = ${approval.id}`
    for (const first of [command, approval]) {
      expect((await joinErrands(deps, { errandId: first.id, into: plain.id, by: QM })).ok).toBe(false)
    }
    expect(await waitOf(b)).toBe(command.id)
    expect(await waitOf(c)).toBe(approval.id)
    // the other way round keeps the command
    expect(value(await joinErrands(deps, { errandId: plain.id, into: command.id, by: QM })).result).toBe('joined')
  })

  test('another command of its own keeps both', async () => {
    const [a, b] = [await workingIssue(), await workingIssue()]
    const one = await reached(a, 'Run the backup of the vault', { cmd: './backup.sh', host: 'macbook' })
    const two = await reached(b, 'Restart the sync agent by hand', { cmd: './restart.sh', host: 'macbook' })
    const joined = await joinErrands(deps, { errandId: two.id, into: one.id, by: 'orchestrator' })
    expect(joined.ok).toBe(false)
    expect(await waitOf(b)).toBe(two.id)
  })
})
