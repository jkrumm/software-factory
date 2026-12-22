import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { admissionPass, queueView, resumeClaim } from '../../src/app/capacity-admit.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { LEAD_PACE_STARTS, LEAD_PACE_WINDOW_MS } from '../../src/domains/capacity/admission.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { planningLoopReads } from '../../src/read/planning-loop-reads.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

beforeEach(async () => {
  await world.reset()
  world.source.add('many', {
    project: { state: 'text', sha: 'sha-many', value: { apiVersion: 'factory/v2', name: 'many', leads: 32 } },
  })
  world.accounts.rows = Array.from({ length: 16 }, (_, n) => account(`a${n}`))
  value(await syncProjects(world.deps, { fetch: false }))
})

const pass = async () => value(await admissionPass(world.deps))
/** Past the pace window, with the host still read as calm. */
const later = async () => {
  world.clock.advance(LEAD_PACE_WINDOW_MS + 1_000)
  await world.calm()
}
const aim = (target: number) => world.db.sql`UPDATE factory.slot_aim SET lead_target = ${target} WHERE id = 1`
const claims = async () => {
  const rows = await world.db.sql`SELECT issue_id FROM factory.capacity_claims ORDER BY taken_at, issue_id`
  return rows.map((row: { issue_id: string }) => row.issue_id as IssueId)
}
const queued = async (count: number) => {
  const issues: IssueId[] = []
  for (let n = 0; n < count; n++) issues.push(await world.queued({ repo: 'many' }))
  return issues
}

/** `count` leads started at the pace, each with its start recorded. */
const running = async (count: number) => {
  const issues = await queued(count)
  for (let started = 0; started < count; started += LEAD_PACE_STARTS) {
    await pass()
    await later()
  }
  for (const [n, issue] of issues.entries()) {
    await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: `t${n}` })
  }
  expect(await claims()).toHaveLength(count)
  return issues
}

/** A running lead hands its landing over, and the finalize of its attempt is done: the Issue is queued for the light session. */
const handOver = async (issue: IssueId) => {
  await world.send(issue, 'handed_over', 'handed_over', { attempt: 1, why: 'the merge window', ask: 1 })
  await world.db.sql`UPDATE factory.issue_effects SET done_at = now() WHERE issue_id = ${issue} AND done_at IS NULL`
}

/** `count` running leads above the light row. */
const builders = async (count: number) => {
  const issues = await queued(count)
  for (let started = 0; started < count; started += LEAD_PACE_STARTS) {
    await pass()
    await later()
  }
  const seat = { tier: 'sonnet', effort: 'high', role: 'lead' } as const
  for (const [n, issue] of issues.entries()) {
    await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: `t${n}`, seat })
  }
  return issues
}

const admitted = async () => (await pass()).admitted.map((a) => a.issue)

const wake = async (issue: IssueId) => {
  const [row] = await world.db.sql`SELECT wait FROM factory.issues WHERE id = ${issue}`
  const wait = row?.wait as { since: number }
  expect(await world.send(issue, 'woken', 'woken', { since: wait.since, detail: 'go on' }, 'orchestrator')).toBe(
    'working',
  )
}

describe('a woken lead and the lead aim', () => {
  test('an aim of 9 with 9 running and three paused leads woken admits none of them, and no new one, until a lead ends', async () => {
    const issues = await running(12)
    const paused = issues.slice(0, 3)
    for (const issue of paused) await world.send(issue, 'paused', 'paused', { reason: 'wait' }, 'orchestrator')
    await pass() // the claims of the paused go back
    expect(await claims()).toHaveLength(9)
    await aim(9)
    for (const issue of paused) await wake(issue)
    const [fresh] = await queued(1)
    await later()

    for (const issue of paused) {
      const held = await resumeClaim(world.deps, issue)
      expect(held).toMatchObject({ ok: false, error: { kind: 'refused', retryAfterMs: 60_000 } })
      expect(!held.ok && held.error.detail).toContain('waits for the lead aim: the host takes 9 leads')
    }
    const full = await pass()
    expect(full.admitted).toEqual([])
    expect(full.queue.find((e) => e.issue === fresh)?.reason?.kind).toBe('aim')
    expect(value(await queueView(world.deps)).woken).toBe(3)
    // held for its place, so the quiet-lead check leaves it alone
    expect(await planningLoopReads(world.db.sql).awaitsPlace(paused[0] as IssueId)).toBe(true)
    expect(await planningLoopReads(world.db.sql).awaitsPlace(issues[3] as IssueId)).toBe(false)

    // one ends: its place is the first woken lead's, not the new one's and not the later woken ones'
    const done = issues[3] as IssueId
    await world.send(done, 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'done' }, 'lead')
    expect((await pass()).admitted).toEqual([])
    const [first, second, third] = paused as [IssueId, IssueId, IssueId]
    for (const behind of [second, third]) expect(await resumeClaim(world.deps, behind)).toMatchObject({ ok: false })
    expect(value(await resumeClaim(world.deps, first))).toEqual({ result: 'taken' })
    expect(await resumeClaim(world.deps, second)).toMatchObject({ ok: false })
    expect(await claims()).toHaveLength(9)
  })

  test('woken leads start at the pace too, and a fix among them passes', async () => {
    const issues = await running(4)
    const fix = await world.queued({ repo: 'many', kind: 'incident' })
    await pass()
    await world.send(fix, 'lead_started', 'lead_started', { attempt: 1, terminal: 'tf' })
    const paused = [...issues.slice(0, 3), fix]
    for (const issue of paused) await world.send(issue, 'paused', 'paused', { reason: 'wait' }, 'orchestrator')
    await pass()
    for (const issue of paused) await wake(issue)
    await later()

    const [first, second, third] = issues as [IssueId, IssueId, IssueId]
    // the fix is first in claim order and takes one of the two starts of the window
    expect(value(await resumeClaim(world.deps, fix))).toEqual({ result: 'taken' })
    expect(value(await resumeClaim(world.deps, first))).toEqual({ result: 'taken' })
    const held = await resumeClaim(world.deps, second)
    expect(!held.ok && held.error.detail).toContain("waits for the lead aim's pace")
    expect(await resumeClaim(world.deps, third)).toMatchObject({ ok: false })
    await later()
    expect(value(await resumeClaim(world.deps, second))).toEqual({ result: 'taken' })
    expect(value(await resumeClaim(world.deps, third))).toEqual({ result: 'taken' })
  })
})

describe('a handed-over landing and the pace', () => {
  test('two landings started within the window leave both starts to new leads, and two new leads still hold a third', async () => {
    const landings = await builders(2)
    for (const issue of landings) await handOver(issue)
    expect(await admitted()).toEqual(landings)

    const fresh = await queued(3)
    expect(await admitted()).toEqual(fresh.slice(0, 2))
    const held = value(await queueView(world.deps)).queue.find((e) => e.issue === fresh[2])
    expect(held?.reason?.message).toContain("the lead aim's pace: 2 leads start in 2 minutes, 2 did")
  })

  test('a queued landing is admitted while two new leads started within the window', async () => {
    const [landing] = (await builders(1)) as [IssueId]
    const fresh = await queued(2)
    expect(await admitted()).toEqual(fresh)
    await handOver(landing)
    expect(await admitted()).toEqual([landing])
  })

  test('a handed-back Issue counts as a start again', async () => {
    const [issue] = (await builders(1)) as [IssueId]
    await handOver(issue)
    expect(await admitted()).toEqual([issue])
    await world.send(issue, 'handed_back', 'handed_over', { attempt: 2, why: 'could not land', back: true })
    await world.db.sql`UPDATE factory.issue_effects SET done_at = now() WHERE issue_id = ${issue} AND done_at IS NULL`
    await later()
    expect(await admitted()).toEqual([issue])

    const fresh = await queued(2)
    expect(await admitted()).toEqual(fresh.slice(0, 1))
  })
})

describe('the pace of lead starts', () => {
  test('eight admissible Issues from 2 running start two in two minutes, not in one tick', async () => {
    await running(2)
    const issues = await queued(8)
    const started: IssueId[][] = []
    for (let minute = 0; minute < 8; minute++) {
      const result = await pass()
      started.push(result.admitted.map((a) => a.issue))
      const waiting = result.queue.filter((e) => e.reason !== null)
      if (waiting.length > 0) {
        expect(waiting[0]?.reason).toMatchObject({ kind: 'aim' })
        expect(waiting[0]?.reason?.message).toContain("the lead aim's pace: 2 leads start in 2 minutes")
      }
      world.clock.advance(60_000)
      await world.calm()
    }
    expect(started).toEqual([
      issues.slice(0, 2),
      [],
      issues.slice(2, 4),
      [],
      issues.slice(4, 6),
      [],
      issues.slice(6),
      [],
    ])
  })
})
