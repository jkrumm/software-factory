import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { IssueCureAnswer, LimitNowReply } from '@software-factory/contract'
import { createApp } from '../../src/api/app.ts'
import { freeButForCapacity } from '../../src/app/capacity-admit.ts'
import { sayCure } from '../../src/app/limit-cures.ts'
import { itemSubject, type ReviewItem } from '../../src/domains/improve/throughput-review.ts'
import { findingKeyOf } from '../../src/domains/intake/rules.ts'
import { limitCure, nextCure } from '../../src/app/next-cure.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { queueNext } from '../../src/app/queue-next.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

/** The rule over the real stores and the real queue: a standing limit puts its cure first, one at a time. */
const NOW = new Date('2026-12-25T10:30:00.000Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

beforeEach(async () => {
  await world.reset()
  world.clock.set(NOW)
  world.source.add('app', {
    project: { state: 'text' as const, sha: 'sha-app', value: { apiVersion: 'factory/v2', name: 'app', leads: 1 } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
  world.accounts.rows = [account('a')]
})

/** The open stretch of the minute, held for so many minutes. */
async function limit(kind: string, minutes: number, project: string | null = null): Promise<void> {
  await world.db.sql`DELETE FROM factory.limit_now`
  await world.db.sql`
    INSERT INTO factory.limit_now (kind, project, since, figures, seen_at)
    VALUES (${kind}, ${project}, ${ago(minutes)}, ${{ proof: [], places: null, second: null }}, ${ago(1)})`
}

const look = async (): Promise<string> =>
  value(await nextCure({ ...world.deps, sql: world.db.sql, freeButForCapacity: () => freeButForCapacity(world.deps) }))
const cures = async (limit: string, input: { notBefore?: string } = {}): Promise<IssueId> => {
  const issue = await world.queued({ repo: 'app', ...input })
  value(await sayCure(world.deps, { issue, limit, by: 'agent' }))
  return issue
}
const next = async () => value(await queueNext(world.deps).list())

describe('the rule in the host loop', () => {
  test('after 60 minutes, not 59, the oldest cure gets the place, auto, with its why', async () => {
    const first = await cures('memory')
    await cures('memory')
    await limit('memory', 59)
    expect(await look()).toBe('')
    await limit('memory', 60)
    expect(await look()).toBe(`cure next: ${first}`)
    expect(await next()).toMatchObject([{ issue: first, auto: true, why: 'cures memory', by: 'factory' }])
    // one at a time, and the entry stays when the limit changes
    await limit('processor', 90)
    expect(await look()).toBe('')
    expect((await next()).map((entry) => entry.issue)).toEqual([first])
  })

  test('one held by a date is passed over', async () => {
    await cures('memory', { notBefore: '2027-01-05T00:00:00.000Z' })
    const free = await cures('memory')
    await limit('memory', 90)
    expect(await look()).toBe(`cure next: ${free}`)
  })

  test('one a red doctor holds is not free', async () => {
    world.source.add('sick', {
      project: {
        state: 'text' as const,
        sha: 'sha-s',
        value: { apiVersion: 'factory/v2', name: 'sick', leads: 1, doctor: 'make doctor' },
      },
    })
    value(await syncProjects(world.deps, { fetch: false }))
    const issue = await world.queued({ repo: 'sick' })
    value(await sayCure(world.deps, { issue, limit: 'memory', by: 'agent' }))
    await limit('memory', 90)
    const red = { ...world.deps, doctor: { read: async () => ({ ok: false, lines: [], at: NOW }) } }
    expect(value(await freeButForCapacity(red))).not.toContain(issue)
    expect(value(await freeButForCapacity(world.deps))).toContain(issue)
  })

  test('an undone one is not chosen again', async () => {
    const issue = await cures('memory')
    await limit('memory', 90)
    await look()
    value(await queueNext(world.deps).undo(issue))
    world.clock.set(new Date(NOW.getTime() + 60_000))
    expect(await look()).toBe('')
    expect(await next()).toEqual([])
  })

  test('a limit without a cure, and a cure of another project, put nothing first', async () => {
    await cures('merge:app')
    await limit('ci', 90)
    expect(await look()).toBe('')
    world.source.add('other', {
      project: { state: 'text' as const, sha: 'sha-o', value: { apiVersion: 'factory/v2', name: 'other', leads: 1 } },
    })
    value(await syncProjects(world.deps, { fetch: false }))
    await limit('merge', 90, 'other')
    expect(await look()).toBe('')
    expect(await next()).toEqual([])
  })
})

describe('what GET /v1/limit carries', () => {
  test('none when no repair is written; the cure and the others when there is one', async () => {
    await limit('memory', 90)
    const named = (repo: string) => repo === 'app'
    expect(await limitCure(world.db.sql, NOW, named)).toEqual({ cure: 'none', others: [] })
    const first = await cures('memory')
    const second = await cures('memory')
    expect(await limitCure(world.db.sql, NOW, named)).toMatchObject({
      cure: { issue: first, state: 'waiting', auto: false, undone: false },
      others: [{ issue: second }],
    })
    await look()
    const reply = await limitCure(world.db.sql, NOW, named)
    expect(reply.cure).toMatchObject({ issue: first, state: 'next', auto: true, since: NOW.toISOString() })
    LimitNowReply.shape.cure.parse(reply.cure)
    // a work repo's Issues are not named
    expect(await limitCure(world.db.sql, NOW, () => false)).toEqual({ cure: 'none', others: [] })
  })

  test('a finding cures by its figure; a question of the review filed under the same figure does not', async () => {
    const file = async (kind: ReviewItem['kind']): Promise<IssueId> => {
      const issue = await world.queued({ repo: 'app' })
      const subject = itemSubject({ kind } as ReviewItem, 'memory')
      const opened = findingKeyOf({ loop: 'throughput', class: 'queued_minutes', subject }, 'app')
      // an Issue filed before finding keys carries its fingerprint row first
      for (const stored of [`fingerprint-${issue}`, opened])
        await world.db.sql`
          INSERT INTO factory.intake_subjects (source, subject, issue_id, filed_at, last_seen)
          VALUES ('agent:app', ${stored}, ${issue}, ${NOW}, ${NOW})`
      // the row the loop writes: the plain subject, whatever the item was
      await world.db.sql`
        INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, figure, target, direction, unit, cost_minutes)
        VALUES (${issue}, 'throughput', 'app', 'queued_minutes', 'queued_minutes:memory', ${NOW}, 2, 1, 'down', 'min', 60)`
      return issue
    }
    const asked = [await file('revert-ask'), await file('mute-finder')]
    const repair = await file('file')
    await limit('memory', 90)
    const reply = await limitCure(world.db.sql, NOW, () => true)
    expect(reply.cure).toMatchObject({ issue: repair })
    expect(reply.others.map((one) => one.issue)).not.toContain(asked[0])
    expect(await look()).toBe(`cure next: ${repair}`)
  })

  test('a shipped one still watched is live since its ship, and newer than one closed days ago', async () => {
    const old = await cures('memory')
    const fresh = await cures('memory')
    await limit('memory', 90)
    await world.db
      .sql`UPDATE factory.issues SET state = 'closed', outcome = 'done', closed_at = ${ago(3 * 1440)} WHERE id = ${old}`
    await world.db.sql`UPDATE factory.issues SET state = 'watching' WHERE id = ${fresh}`
    await world.db.sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES ('event_ship', ${fresh}, 'ship-test', 'shipped', '{}', 'lead', ${ago(60)}, 'applied', 99, 'watching')`
    const reply = await limitCure(world.db.sql, NOW, () => true)
    expect(reply.cure).toMatchObject({ issue: fresh, state: 'live', since: ago(60).toISOString() })
  })

  test('who may not use issue cures may not file with cures', async () => {
    const hermes = 'hermes-token-0123456789'
    const app = createApp({
      tokens: { owner: 'owner-token-0123456789', hermes },
      health: { read: () => Promise.reject(new Error('unused')) },
    })
    const response = await app.handle(
      new Request('http://localhost/issues', {
        method: 'POST',
        headers: { authorization: `Bearer ${hermes}`, 'content-type': 'application/json' },
        body: JSON.stringify({ repo: 'app', title: 'a repair', cures: 'memory' }),
      }),
    )
    expect(response.status).toBe(403)
  })

  test('issue cures: the same words again change nothing; an unknown project is refused', async () => {
    const issue = await world.queued({ repo: 'app' })
    expect(value(await sayCure(world.deps, { issue, limit: 'merge:app', by: 'owner' })).stored).toBe(true)
    expect(value(await sayCure(world.deps, { issue, limit: 'merge:app', by: 'owner' })).stored).toBe(false)
    expect((await sayCure(world.deps, { issue, limit: 'merge:nope', by: 'owner' })).ok).toBe(false)
    IssueCureAnswer.parse({ issue, limit: 'merge', project: 'app', stored: true })
  })
})
