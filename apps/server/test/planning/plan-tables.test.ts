import { expect, test } from 'bun:test'
import { startTestCluster } from '@software-factory/tests/pg'
import { passIssueRows } from '../../src/adapters/postgres/issue-rows.ts'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { fileIssue } from '../../src/app/issues.ts'
import type { PlanRecord, PlanRowRecord } from '../../src/domains/planning/plan-tables.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'

const at = new Date('2026-12-06T10:00:00Z')
const later = new Date('2026-12-06T11:00:00Z')

const plan: PlanRecord = {
  id: 'sample/change',
  project: 'sample',
  plan: 'change',
  product: 'a product',
  appetite: { weeks: 2 },
  decided: ['rank lives in events'],
  blob: 'blob-1',
  commit: 'commit-1',
  syncedAt: at,
}

const row: PlanRowRecord = {
  project: 'sample',
  key: 'ch-one',
  plan: 'change',
  path: 'docs/plans/change/ch-one.md',
  open: true,
  blob: 'row-blob-1',
  commit: 'commit-1',
  head: { title: 'one' },
  facts: { why: 'because' },
  paths: ['apps/server/a.ts', 'apps/server/b.ts'],
  parseError: null,
  syncedAt: at,
}

test('each plan table round-trips through the store port and an unchanged blob writes nothing', async () => {
  const db = await startTestCluster()
  try {
    await migrate(db.sql, await loadMigrations())
    const store = postgresPlanningStore(db.sql)

    expect(await store.savePlan(plan)).toBe(true)
    expect(await store.savePlan({ ...plan, commit: 'commit-2', syncedAt: later })).toBe(false)
    expect(await store.plans()).toEqual([plan])
    expect(await store.plans('other')).toEqual([])
    expect(await store.savePlan({ ...plan, blob: 'blob-2', product: 'another', syncedAt: later })).toBe(true)
    expect(await store.plans('sample')).toMatchObject([{ blob: 'blob-2', product: 'another', syncedAt: later }])

    await store.appendPlanEvent({
      plan: plan.id,
      kind: 'ranked',
      above: 'sample/older',
      actor: 'owner',
      reason: null,
      at,
    })
    await store.appendPlanEvent({
      plan: plan.id,
      kind: 'paused',
      above: null,
      actor: 'owner',
      reason: 'wait',
      at: later,
    })
    await store.appendPlanEvent({
      plan: 'sample/other',
      kind: 'closed',
      above: null,
      actor: 'factory',
      reason: null,
      at,
    })
    expect((await store.planEvents(plan.id)).map((event) => [event.kind, event.above, event.reason])).toEqual([
      ['ranked', 'sample/older', null],
      ['paused', null, 'wait'],
    ])
    expect(await store.planEvents()).toHaveLength(3)

    const broken: PlanRowRecord = {
      ...row,
      key: 'ch-two',
      path: 'docs/plans/change/ch-two.md',
      head: null,
      facts: null,
      paths: [],
      parseError: 'no head',
    }
    expect(await store.savePlanRow(row)).toBe(true)
    expect(await store.savePlanRow(broken)).toBe(true)
    expect(await store.savePlanRow({ ...row, commit: 'commit-2', syncedAt: later })).toBe(false)
    // the file moved to another plan or was closed with the same content: the row follows
    expect(await store.savePlanRow({ ...row, plan: 'moved', open: false })).toBe(true)
    expect(await store.savePlanRow(row)).toBe(true)
    expect(await store.planRows('sample')).toEqual([row, broken])
    expect(await store.planRows('sample', 'other')).toEqual([])
    const hits =
      await db.sql`SELECT key FROM factory.plan_rows WHERE paths @> ${db.sql.array(['apps/server/b.ts'], 'TEXT')}`
    expect(hits).toEqual([{ key: 'ch-one' }])
    expect(await store.savePlanRow({ ...row, blob: 'row-blob-2', open: false, paths: ['c.ts'] })).toBe(true)
    expect((await store.planRows('sample'))[0]).toMatchObject({ open: false, paths: ['c.ts'], blob: 'row-blob-2' })
    await store.removePlanRow(broken)
    expect(await store.planRows('sample')).toHaveLength(1)
    await store.removePlan(plan.id)
    expect(await store.plans()).toEqual([])

    const issue = issueRef()
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, 'sample', 'queued', 1)`
    const gate = {
      issue,
      kind: 'date' as const,
      ref: '2026-12-10',
      defaultAnswer: 'ship',
      due: later,
      source: 'file:abc',
      createdAt: at,
    }
    expect(await store.saveGate(gate)).toBe(true)
    expect(await store.saveGate(gate)).toBe(false)
    expect(await store.gates(issue)).toEqual([{ ...gate, checkedAt: null, passedAt: null, defaultedAt: null }])
    expect(await store.markGate({ issue, kind: 'date', ref: '2026-12-10', checkedAt: at })).toBe(true)
    expect(await store.markGate({ issue, kind: 'date', ref: '2026-12-10', passedAt: later })).toBe(true)
    expect((await store.gates())[0]).toMatchObject({ checkedAt: at, passedAt: later, defaultedAt: null })
    expect(await store.markGate({ issue, kind: 'pr', ref: 'none', checkedAt: at })).toBe(false)

    await store.recordFiledRow({ project: 'sample', key: 'ch-one', issue, at, plan: plan.id })
    expect(await db.sql`SELECT plan FROM factory.planning_filed_rows`).toEqual([{ plan: plan.id }])
  } finally {
    await db.stop()
  }
})

const issueRef = () => sequentialIds().next('issue')

test('a filed event with a plan rebuilds issues.plan in the replay', async () => {
  const db = await startTestCluster()
  try {
    await migrate(db.sql, await loadMigrations())
    const clock = fixedClock('2026-12-06T10:00:00Z')
    const ids = sequentialIds()
    const uow = postgresUnitOfWork(db.sql, (tx) => ({ work: postgresWorkStore(tx) }))
    const file = async (name: string, extra: { plan?: string }) => {
      const filed = {
        kind: 'filed' as const,
        payload: { repo: 'sample', title: name, kind: 'feature' as const, origin: 'you' as const, ...extra },
        actor: 'factory' as const,
      }
      const result = await fileIssue({ uow, clock, ids }, { key: key('filed', 'plan-test', name), event: filed })
      if (!result.ok) throw new Error(JSON.stringify(result.error))
      return result.value.issue
    }
    const planned = await file('planned', { plan: 'sample/change' })
    const free = await file('free', {})
    expect(planned.plan).toBe('sample/change')
    expect(free.plan).toBeUndefined()
    expect(await db.sql`SELECT id, plan FROM factory.issues ORDER BY id`).toEqual([
      { id: planned.id, plan: 'sample/change' },
      { id: free.id, plan: null },
    ])

    // a row written without the column (a release before it) is a mismatch the pass names and repairs from the event
    await db.sql`UPDATE factory.issues SET plan = NULL`
    const seen = await passIssueRows(db.sql, { repair: false, kept: true })
    expect(seen.mismatches).toEqual([{ id: planned.id, columns: ['plan'] }])
    expect(await passIssueRows(db.sql, { repair: true, kept: false })).toMatchObject({ written: 1 })
    expect(await db.sql`SELECT id, plan FROM factory.issues ORDER BY id`).toEqual([
      { id: planned.id, plan: 'sample/change' },
      { id: free.id, plan: null },
    ])
    expect(await passIssueRows(db.sql, { repair: false, kept: true })).toMatchObject({ mismatches: [], written: 0 })
  } finally {
    await db.stop()
  }
})
