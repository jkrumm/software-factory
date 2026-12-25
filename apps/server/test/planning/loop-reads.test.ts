import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { issueId } from '../../src/kernel/ids.ts'
import { planningLoopReads } from '../../src/read/planning-loop-reads.ts'
import { startWorld, type World } from './support.ts'

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

describe('the loops read Issues in the order of their numbers', () => {
  test('past Issue 10,000 the oldest is still first, and open Issues are still newest first', async () => {
    const numbered = async (n: number) => {
      await world.db.sql.unsafe(`ALTER SEQUENCE factory.issue_numbers RESTART WITH ${n}`)
      return world.file({ repo: 'solo' })
    }
    expect([await numbered(9999), await numbered(10_001)]).toEqual([issueId(9999), issueId(10_001)])
    const reads = planningLoopReads(world.db.sql)

    expect((await reads.settling(1)).map((row) => row.issue)).toEqual([issueId(9999)])
    expect((await reads.openIssues('solo', issueId(1), 1, world.clock.now())).map((c) => c.id)).toEqual([
      issueId(10_001),
    ])
    // the reads look at the row alone, so the state is set on it
    await world.db.sql`UPDATE factory.issues SET state = 'working'`
    expect(await reads.working(1)).toEqual([issueId(9999)])
    await world.db.sql`UPDATE factory.issues SET state = 'waiting', wait_reason = 'blocked'`
    expect(await reads.stalled(1)).toEqual([issueId(9999)])
  })
})
