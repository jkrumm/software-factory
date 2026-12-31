import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { setQueueState } from '../../src/app/capacity-queue.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { LEAD_PACE_STARTS, LEAD_PACE_WINDOW_MS } from '../../src/domains/capacity/admission.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

let world: World
/** A lead's seat: only a lead that started on one can hand its landing over. */
const LEAD_SEAT = { tier: 'sonnet', effort: 'high', role: 'lead' } as const

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

beforeEach(async () => {
  await world.reset()
  // a pull-request repo with three `leads:` has two places until its count is read
  world.source.add('app', {
    project: {
      state: 'text',
      sha: 'sha-app',
      value: { apiVersion: 'factory/v2', name: 'app', leads: 3, ship: [{ via: 'pr' }] },
    },
  })
  world.source.add('many', {
    project: { state: 'text', sha: 'sha-many', value: { apiVersion: 'factory/v2', name: 'many', leads: 32 } },
  })
  world.accounts.rows = Array.from({ length: 16 }, (_, n) => account(`a${n}`))
  value(await syncProjects(world.deps, { fetch: false }))
})

const pass = async () => value(await admissionPass(world.deps))
const later = async () => {
  world.clock.advance(LEAD_PACE_WINDOW_MS + 1_000)
  await world.calm()
}
const aim = (target: number) => world.db.sql`UPDATE factory.slot_aim SET lead_target = ${target} WHERE id = 1`
const claims = async () => {
  const rows = await world.db.sql`SELECT issue_id FROM factory.capacity_claims ORDER BY taken_at, issue_id`
  return rows.map((row: { issue_id: string }) => row.issue_id as IssueId)
}
const queued = async (repo: string, count: number) => {
  const issues: IssueId[] = []
  for (let n = 0; n < count; n++) issues.push(await world.queued({ repo }))
  return issues
}
/** `count` leads of a repo started at the pace, each with its start recorded. */
const running = async (repo: string, count: number) => {
  const issues = await queued(repo, count)
  for (let started = 0; started < count; started += LEAD_PACE_STARTS) {
    await pass()
    await later()
  }
  for (const [n, issue] of issues.entries()) {
    await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: `t${n}`, seat: LEAD_SEAT })
  }
  expect(await claims()).toHaveLength(count)
  return issues
}
/** A running lead hands its landing over: its claim goes back and the Issue is queued for the light session. */
const handOver = async (issue: IssueId) => {
  await world.send(issue, 'handed_over', 'handed_over', { attempt: 1, why: 'the merge window', ask: 1 })
  await world.db.sql`UPDATE factory.issue_effects SET done_at = now() WHERE issue_id = ${issue} AND done_at IS NULL`
}

describe('a queued landing is held neither by the places count nor by the lead aim', () => {
  test('the places count is full: the landing is admitted, a new Issue waits for the count, and the landing holds a place', async () => {
    // the count was 3 while three led; now it is 2, so the two others hold both places and the old rule refuses the landing
    await world.db
      .sql`INSERT INTO factory.repo_places (project, places, checked_at, stepped_at, reason) VALUES ('app', 3, ${world.clock.now()}, ${world.clock.now()}, 'test')`
    const [first, second, third] = (await running('app', 3)) as [IssueId, IssueId, IssueId]
    await world.db.sql`UPDATE factory.repo_places SET places = 2 WHERE project = 'app'`
    await handOver(first)
    const [fresh] = await queued('app', 1)
    const result = await pass()
    expect(result.admitted.map((a) => a.issue)).toEqual([first])
    const held = result.queue.find((e) => e.issue === fresh)
    expect(held?.reason?.kind).toBe('claim')
    expect(held?.reason?.message).toContain('its places count')
    expect(await claims()).toEqual([second, third, first])
  })

  test('the lead aim is reached: the landing is admitted, a new Issue waits, and the landing is a claim after', async () => {
    // three lead, the aim then reads 2: the two others hold it, so the old rule refuses the landing
    const [first, second, third] = (await running('many', 3)) as [IssueId, IssueId, IssueId]
    await aim(2)
    await handOver(first)
    const [fresh] = await queued('many', 1)
    const result = await pass()
    expect(result.admitted.map((a) => a.issue)).toEqual([first])
    expect(result.queue.find((e) => e.issue === fresh)?.reason?.kind).toBe('aim')
    expect(await claims()).toEqual([second, third, first])
  })

  test('the load over its ceiling holds a new Issue and lets a queued landing start (NL90)', async () => {
    const [issue] = (await running('many', 1)) as [IssueId]
    await handOver(issue)
    const [fresh] = await queued('many', 1)
    world.host.loadValue = ok(75)
    const result = await pass()
    expect(result.admitted.map((a) => a.issue)).toEqual([issue])
    expect(result.queue.find((e) => e.issue === fresh)?.reason?.kind).toBe('load')
    const [event] = await world.db.sql`
      SELECT payload->>'exempt' AS exempt FROM factory.issue_events
      WHERE issue_id = ${issue} AND kind = 'admitted' ORDER BY at DESC LIMIT 1`
    expect(event).toEqual({ exempt: 'landing' })
  })

  test('memory pressure and a paused queue still hold a queued landing', async () => {
    const [issue] = (await running('many', 1)) as [IssueId]
    await handOver(issue)
    const reasonOf = (result: Awaited<ReturnType<typeof pass>>) =>
      result.queue.find((e) => e.issue === issue)?.reason?.kind

    world.host.memoryValue = ok({ swapoutMbPer300s: 3100, swapUsedPct: 80 })
    expect(reasonOf(await pass())).toBe('memory')

    world.host.memoryValue = ok({ swapoutMbPer300s: 10, swapUsedPct: 40 })
    value(await setQueueState(world.deps, { project: 'many', state: 'drain', by: 'owner' }))
    expect(reasonOf(await pass())).toBe('drain')

    value(await setQueueState(world.deps, { project: 'many', state: 'run', by: 'owner' }))
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([issue])
  })

  test('a drained landing holds no slot of the lead aim: a lead of another project still starts', async () => {
    const [lead] = (await running('many', 1)) as [IssueId]
    const [landing] = (await queued('app', 1)) as [IssueId]
    await later()
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([landing])
    await world.send(landing, 'lead_started', 'lead_started', { attempt: 1, terminal: 'ta', seat: LEAD_SEAT })
    await handOver(landing)
    value(await setQueueState(world.deps, { project: 'app', state: 'drain', by: 'owner' }))
    await aim(2)
    await later()
    const [fresh] = (await queued('many', 1)) as [IssueId]
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([fresh])
    expect(await claims()).toContain(lead)
  })
})
