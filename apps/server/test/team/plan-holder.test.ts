import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { teamUses } from '../../src/app/team.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import type { TeamStore } from '../../src/domains/team/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { ok, portError, err } from '../../src/kernel/result.ts'
import { readPlanHolder } from '../../src/read/plan-holder.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const NOW = new Date('2026-12-07T08:00:00Z')
let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
  const chat = async (madeId: string, endedAt: Date | null) => {
    const [row]: [{ thread: number }] = await db.sql`
      INSERT INTO factory.threads (made_id, made_at, ended_at) VALUES (${madeId}, ${NOW}, ${endedAt}) RETURNING thread`
    return row.thread
  }
  const open = await chat('open', null)
  const ended = await chat('ended', NOW)
  await db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES
    (${open}, 'software-factory', 'clear', ${NOW}), (${ended}, 'argo', 'old', ${NOW})`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, plan) VALUES
    ('issue_1', 'software-factory', 'queued', 1, 'software-factory/clear')`
})
afterAll(async () => {
  await db.stop()
})

function world(planHolder: Parameters<typeof teamUses>[0]['planHolder']) {
  const store = memoryTeamStore()
  const uow: UnitOfWork<{ team: TeamStore }> = {
    run: async (work) => work({ team: store }),
    inTransaction: () => false,
  }
  const logged: string[] = []
  const uses = teamUses({
    uow,
    clock: fixedClock(NOW),
    ids: sequentialIds(),
    wakesPerDay: 12,
    planHolder,
    log: (message) => logged.push(message),
  })
  const refer = async (about: string) => {
    const out = await uses.refer({
      from: 'queue-manager',
      to: 'planning',
      about,
      ask: 'rows',
      by: '2026-12-09',
      evidence: undefined,
    })
    if (!out.ok) throw new Error(out.error.kind)
    return out.value
  }
  return { store, refer, logged }
}

describe('a referral to planning', () => {
  const read = async (about: string) => ok(await readPlanHolder(db.sql, about))

  test('names the chat that holds the plan, asked about the plan or an Issue of it, a repeat too', async () => {
    const w = world(read)
    const holder = { chat: expect.any(Number), plan: 'software-factory/clear' }
    expect(await w.refer('software-factory/clear')).toMatchObject({ holder })
    expect(await w.refer('issue_1')).toMatchObject({ holder })
    expect(await w.refer('issue_1')).toMatchObject({ holder })
    expect(w.store.rows.map((row) => row.kind)).toEqual(['referred', 'referred'])
  })

  test('has no holder for an ended chat or a free subject, and is stored', async () => {
    const w = world(read)
    for (const about of ['argo/old', 'the queue is dry']) expect(await w.refer(about)).not.toHaveProperty('holder')
    expect(w.store.rows).toHaveLength(2)
  })

  test('is stored without a holder when the chats do not read, and says so', async () => {
    const w = world(async () => err(portError('unreadable', 'database away')))
    expect(await w.refer('software-factory/clear')).not.toHaveProperty('holder')
    expect(w.store.rows).toHaveLength(1)
    expect(w.logged).toEqual([expect.stringContaining('database away')])
  })
})
