import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { slateOf } from '../../src/app/planning-slate.ts'
import type { QueueReasons } from '../../src/read/flow.ts'
import { readPlanNews } from '../../src/read/plan-news.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-09T12:00:00Z')

describe('where the plans of a chat stand', () => {
  let db: TestCluster
  let next = 0

  /** A plan of one row, filed as an Issue in the given state. */
  const seed = async (name: string, state: 'closed' | 'waiting' | 'working' | 'queued') => {
    const { sql } = db
    const id = `issue_${++next}`
    const plan = `app/${name}`
    await sql`INSERT INTO factory.plans (id, project, plan, product, title, outcome, blob, commit, synced_at)
      VALUES (${plan}, 'app', ${name}, 'app', ${name}, 'works', 'b', 'c', ${NOW})`
    await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, outcome, plan, version)
      VALUES (${id}, 'app', ${state}, ${state === 'waiting' ? 'blocked' : null}, ${state === 'closed' ? 'done' : null},
        ${plan}, 2)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${id}, ${id}, ${id}, ${state === 'closed' ? 'closed' : 'filed'}, ${{ title: name }}, 'owner', ${NOW},
        'applied', 1, ${state})`
    const head = { title: `build ${name}`, issue: next }
    await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
      VALUES ('app', ${`${name}-one`}, ${name}, ${`docs/plan/${name}/${name}-one.yaml`}, ${state !== 'closed'}, 'b', 'c',
        ${head}, '{}'::jsonb, ${NOW})`
    return plan
  }
  const read = (refs: string[]) => readPlanNews(db.sql, refs, { now: NOW, productsFile: {}, slate: slateOf })

  test('a step held for an hour with steps behind it stands still; state and holds stay', async () => {
    const plan = await seed('held', 'queued')
    const id = `issue_${next}`
    for (const [key, needs] of [
      ['held-two', 'held-one'],
      ['held-three', 'held-two'],
    ])
      await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
        VALUES ('app', ${key}, 'held', ${`docs/plan/held/${key}.yaml`}, true, 'b', 'c',
          ${{ title: key, needs: [needs] }}, '{}'::jsonb, ${NOW})`
    const alone = await seed('alone', 'queued')
    const other = `issue_${next}`
    const asked = await seed('asked', 'waiting')
    const queue = new Map([
      [id, { kind: 'load' }],
      [other, { kind: 'load' }],
    ]) as unknown as QueueReasons
    const at = async (minutes: number, held: boolean) => {
      const options = { now: new Date(NOW.getTime() + minutes * 60_000), productsFile: {}, slate: slateOf }
      const found = await readPlanNews(db.sql, [plan, alone, asked], held ? { ...options, held: { queue } } : options)
      return new Map(found.map((look) => [look.ref, look]))
    }
    const plain = await at(61, false)
    const looks = await at(61, true)
    expect(looks.get(plan)?.still).toMatchObject({ id, key: 'held-one', behind: 2 })
    expect(looks.get(plan)?.still?.words).toContain('held by the host (host load), starts when')
    expect(looks.get(alone)?.still).toBeNull()
    expect(looks.get(asked)?.still).toBeNull()
    expect((await at(59, true)).get(plan)?.still).toBeNull()
    for (const ref of [plan, alone, asked])
      expect(looks.get(ref)).toMatchObject({ state: plain.get(ref)?.state, holds: plain.get(ref)?.holds })
  })

  beforeAll(async () => {
    db = await startMigratedCluster()
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  test('over with its card, stopped with the rows that stopped it, else other; a closed plan is in none', async () => {
    const over = await seed('over', 'closed')
    const stuck = await seed('stuck', 'waiting')
    const busy = await seed('busy', 'working')
    // a second row that only waits behind the stopped one
    await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
      VALUES ('app', 'stuck-two', 'stuck', 'docs/plan/stuck/stuck-two.yaml', true, 'b', 'c',
        ${{ title: 'behind', needs: ['stuck-one'] }}, '{}'::jsonb, ${NOW})`
    // two rows that wait on each other stop it too
    for (const [key, needs] of [
      ['stuck-three', 'stuck-four'],
      ['stuck-four', 'stuck-three'],
    ])
      await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
        VALUES ('app', ${key}, 'stuck', ${`docs/plan/stuck/${key}.yaml`}, true, 'b', 'c',
          ${{ title: key, needs: [needs] }}, '{}'::jsonb, ${NOW})`
    const paused = await seed('paused', 'waiting')
    const shut = await seed('shut', 'closed')
    for (const [plan, kind] of [
      [paused, 'paused'],
      [shut, 'closed'],
    ])
      await db.sql`INSERT INTO factory.plan_events (plan_id, kind, actor, at)
        VALUES (${plan}, ${kind}, 'owner', ${NOW})`
    const looks = new Map((await read([over, stuck, busy, paused, shut])).map((look) => [look.ref, look]))
    expect(looks.get(over)).toMatchObject({ state: 'over', since: NOW, card: { verdict: 'not_measured' } })
    expect(looks.get(stuck)).toMatchObject({ state: 'stopped' })
    expect(
      looks
        .get(stuck)
        ?.rows.map((row) => row.key)
        .toSorted(),
    ).toEqual(['stuck-four', 'stuck-one', 'stuck-three'])
    expect(looks.get(busy)).toMatchObject({ state: 'other' })
    expect(looks.get(paused)).toMatchObject({ state: 'other' })
    expect(looks.has(shut)).toBe(false)
  })
})
