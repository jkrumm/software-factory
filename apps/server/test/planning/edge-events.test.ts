import { expect, test } from 'bun:test'
import { startTestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { fileIssue } from '../../../../tests/scenarios/flow.ts'
import { mustRoute } from '../../../../tests/scenarios/harness.ts'
import { startLab } from '../../../../tests/scenarios/planning/lab.ts'
import { type FoldedEdge, foldEdges } from '../../src/domains/planning/chain.ts'
import { issueId } from '../../src/kernel/ids.ts'
import { err, ok } from '../../src/kernel/result.ts'

const at = new Date('2026-12-06T10:00:00Z')
const later = new Date('2026-12-06T11:00:00Z')
const [issue, blocker, other, removed, swept, absent] = [
  issueId(1),
  issueId(2),
  issueId(3),
  issueId(4),
  issueId(5),
  issueId(6),
] as const

async function projection(sql: SQL): Promise<FoldedEdge[]> {
  return sql`
    SELECT issue_id AS issue, after_issue AS target, kind, days, created_at AS "createdAt",
      inferred_by AS "inferredBy", held_at AS "heldAt", satisfied_at AS "satisfiedAt"
    FROM factory.planning_edges ORDER BY issue_id, after_issue, kind`
}

const ordered = (edges: FoldedEdge[]) =>
  edges.toSorted((a, b) => `${a.issue}:${a.target}:${a.kind}`.localeCompare(`${b.issue}:${b.target}:${b.kind}`))

test('the migration and every legacy edge write replay to the same edge facts as the table', async () => {
  const db = await startTestCluster()
  try {
    const { sql } = db
    const migrations = await loadMigrations()
    const migration = migrations.find((entry) => entry.name.endsWith('_edge_events.sql'))
    if (!migration) throw new Error('edge events migration missing')
    await migrate(
      sql,
      migrations.filter((entry) => entry.name < migration.name),
    )
    for (const id of [issue, blocker, other, removed, swept, absent]) {
      await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, 'sample', 'queued', 1)`
    }
    await sql`
      INSERT INTO factory.planning_edges (issue_id, after_issue, created_at, inferred_by, satisfied_at) VALUES
        (${issue}, ${blocker}, ${at}, 'triage: shared file', ${later}),
        (${issue}, ${other}, ${later}, 'queue: same scope', NULL),
        (${other}, ${blocker}, ${at}, NULL, NULL)`
    await sql`
      INSERT INTO factory.queue_edge_removals (issue_id, after_issue, inferred_by, added_at, removed_at, kind, reason) VALUES
        (${issue}, ${other}, 'queue: prior scope', ${at}, ${later}, 'disjoint', 'previous incarnation'),
        (${issue}, ${absent}, 'triage: prior file', ${at}, ${later}, 'owner_wait', 'already gone')`

    const before = await sql`SELECT * FROM factory.planning_edges ORDER BY issue_id, after_issue`
    expect(await migrate(sql, migrations)).toContain(migration.name)
    expect(await sql`SELECT * FROM factory.planning_edges ORDER BY issue_id, after_issue`).toEqual(
      before.map((row: object) => ({ ...row, kind: 'after', days: null, held_at: null })),
    )
    const store = postgresPlanningStore(sql)
    const backfilled = await store.edgeEvents()
    expect(backfilled.map(({ op, source }) => [op, source])).toEqual([
      ['removed', 'sweep'],
      ['removed', 'sweep'],
      ['added', 'triage'],
      ['added', 'queue'],
      ['added', 'owner'],
    ])
    expect(ordered(foldEdges(backfilled))).toEqual(await projection(sql))

    const uow = postgresUnitOfWork(sql, postgresPlanningStore)
    const add = { issue, after: removed, key: '', at }
    const inferred = { issue, after: swept, key: '', at, inferredBy: 'triage: another file' }
    const sweep = { issue, after: swept, kind: 'disjoint' as const, at: later, reason: 'no shared files' }
    expect(
      await uow.run(async (tx) => {
        expect(await tx.addEdge(add)).toBe(true)
        return err('rollback')
      }),
    ).toEqual(err('rollback'))
    expect(await store.edgeEvents()).toEqual(backfilled)
    expect(ordered(foldEdges(backfilled))).toEqual(await projection(sql))

    expect(
      await uow.run(async (tx) => {
        expect(await tx.addEdge(add)).toBe(true)
        expect(await tx.addEdge(add)).toBe(false)
        expect(await tx.addEdge({ ...add, kind: 'needs', days: 7, source: 'file:abc123', actor: 'factory' })).toBe(true)
        expect(await tx.removeEdge({ ...add, actor: 'owner', reason: 'not a dependency' })).toBe(true)
        expect(await tx.removeEdge({ ...add, actor: 'owner' })).toBe(false)
        expect(await tx.addEdge(inferred)).toBe(true)
        expect(await tx.logEdgeRemoval(sweep)).toBe(true)
        expect(await tx.logEdgeRemoval(sweep)).toBe(false)
        await tx.markSatisfied([{ issue, after: other }], later)
        await tx.markSatisfied([{ issue, after: other }], at)
        return ok(null)
      }),
    ).toEqual(ok(null))

    const events = await store.edgeEvents()
    expect(events.slice(backfilled.length).map(({ kind, op, source, reason }) => [kind, op, source, reason])).toEqual([
      ['after', 'added', 'owner', null],
      ['needs', 'added', 'file:abc123', null],
      ['after', 'removed', 'verb', 'not a dependency'],
      ['after', 'added', 'triage', null],
      ['after', 'removed', 'sweep', 'no shared files'],
      ['after', 'healed', 'queue', null],
    ])
    expect(await store.edgeEvents(other)).toEqual(events.filter((event) => event.issue === other))
    expect(await store.edgeEvents(absent)).toEqual([])
    expect(await sql`SELECT reason FROM factory.queue_edge_removals WHERE after_issue = ${swept}`).toEqual([
      { reason: sweep.reason },
    ])
    expect(ordered(foldEdges(events.toReversed()))).toEqual(await projection(sql))

    // Simulate `unafter` on a rollback release that only knows the materialized table.
    await sql`DELETE FROM factory.planning_edges WHERE issue_id = ${other} AND after_issue = ${blocker}`
    expect((await store.edges()).some((edge) => edge.issue === other)).toBe(false)
    await expect(store.edgeEvents(other)).rejects.toThrow('edge history does not match planning_edges')
    await expect(store.edgeEvents()).rejects.toThrow('edge history does not match planning_edges')
    expect(await store.edgeEvents(issue)).toEqual(events.filter((event) => event.issue === issue))

    // A relaxed edge replays from its event: the history reader would refuse any difference from the table.
    const relax = { issue, after: removed, at: later, actor: 'owner' }
    expect(await store.relaxEdge(relax)).toBe(true)
    expect(await store.relaxEdge(relax)).toBe(false)
    expect((await store.edgeEvents(issue)).at(-1)).toMatchObject({ kind: 'needs', op: 'relaxed', days: 7 })
  } finally {
    await db.stop()
  }
})

test('the authenticated planning verbs record the orchestrator who acted', async () => {
  const lab = await startLab({ repos: { app: { project: 'apiVersion: factory/v2\nname: app\n' } } })
  try {
    const dependent = await fileIssue(lab, { repo: 'app', title: 'dependent' })
    const target = await fileIssue(lab, { repo: 'app', title: 'blocker' })
    const body = { issue: dependent, after: [target] }
    for (const verb of ['settle', 'unafter', 'after']) {
      await mustRoute(lab.server, 'POST', `/planning/${verb}`, 'orchestrator', body)
    }
    const events = await postgresPlanningStore(lab.world.db.sql).edgeEvents()
    expect(events.map(({ issue: from, target: to, op, source, actor }) => [from, to, op, source, actor])).toEqual([
      [dependent, target, 'added', 'verb', 'orchestrator'],
      [dependent, target, 'removed', 'verb', 'orchestrator'],
      [dependent, target, 'added', 'verb', 'orchestrator'],
    ])
  } finally {
    await lab.stop()
  }
})

test('a row target is preserved and kind is independent when a broken edge is healed or relaxed', () => {
  const target = 'sample:unfiled'
  const edge = {
    issue,
    target,
    days: null,
    source: 'owner',
    actor: 'owner',
    reason: null,
    at,
    inferredBy: null,
    heldAt: null,
    satisfiedAt: null,
  } as const
  const added = { ...edge, id: 1n, kind: 'needs', days: 7, op: 'added' } as const
  const follows = { ...edge, id: 2n, kind: 'follows', op: 'added' } as const
  const broken = { ...added, id: 3n, at: later, op: 'broken', heldAt: later } as const
  const events = [added, follows, broken]
  expect(foldEdges(events)).toMatchObject([
    { kind: 'needs', target, days: 7, heldAt: later },
    { kind: 'follows', target },
  ])
  expect(foldEdges([...events, { ...broken, id: 4n, op: 'healed', heldAt: null, satisfiedAt: later }])).toMatchObject([
    { kind: 'needs', heldAt: null, satisfiedAt: later },
    { kind: 'follows' },
  ])
  expect(foldEdges([...events, { ...broken, id: 4n, op: 'relaxed', days: null, heldAt: null }])).toMatchObject([
    { kind: 'follows' },
    { kind: 'after', target, days: null, heldAt: null },
  ])
})
