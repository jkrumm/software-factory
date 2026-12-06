import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { prGatePort } from '../../src/app/planning-gates.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { GATE_CHECK_MS, checkDue, nextCheck, passes } from '../../src/domains/planning/gates.ts'
import type { GateKind } from '../../src/domains/planning/plan-tables.ts'
import type { PrLook, ReviewPort } from '../../src/domains/work/reviews.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { account, startWorld, value, type World } from './support.ts'

const T0 = new Date('2026-12-10T12:00:00Z')

describe('what passes a gate', () => {
  const date = (ref: string) => ({ kind: 'date' as const, ref })
  test('a date holds before its time and passes at it, a date without a time never passes', () => {
    const gate = date('2026-12-10T12:00:00Z')
    expect(passes(gate, { kind: 'date', now: new Date(T0.getTime() - 1) })).toBe(false)
    expect(passes(gate, { kind: 'date', now: T0 })).toBe(true)
    expect(passes(date('2026-12-10'), { kind: 'date', now: new Date('2026-12-09T23:59:59Z') })).toBe(false)
    expect(passes(date('2026-12-10'), { kind: 'date', now: new Date('2026-12-10T00:00:00Z') })).toBe(true)
    expect(passes(date('someday'), { kind: 'date', now: T0 })).toBe(false)
  })

  test('a pull request gate passes when it is approved, merged or closed, and holds while it is open', () => {
    const gate = { kind: 'pr' as const, ref: '#91' }
    expect(passes(gate, { kind: 'pr', state: 'open', approved: false })).toBe(false)
    expect(passes(gate, { kind: 'pr', state: 'open', approved: true })).toBe(true)
    expect(passes(gate, { kind: 'pr', state: 'merged', approved: false })).toBe(true)
    expect(passes(gate, { kind: 'pr', state: 'closed', approved: false })).toBe(true)
  })

  test('a reading of another kind never passes a gate', () => {
    expect(passes({ kind: 'pr', ref: '#91' }, { kind: 'date', now: T0 })).toBe(false)
  })

  test('a date is read in every pass, any other gate once in GATE_CHECK_MS; the next check says which', () => {
    const pr = { kind: 'pr' as const, ref: '#91', checkedAt: T0 }
    expect(checkDue({ kind: 'date', checkedAt: T0 }, T0)).toBe(true)
    expect(checkDue({ kind: 'pr', checkedAt: null }, T0)).toBe(true)
    expect(checkDue(pr, new Date(T0.getTime() + GATE_CHECK_MS - 1))).toBe(false)
    expect(checkDue(pr, new Date(T0.getTime() + GATE_CHECK_MS))).toBe(true)
    expect(nextCheck(pr, T0)).toEqual(new Date(T0.getTime() + GATE_CHECK_MS))
    expect(nextCheck({ ...pr, checkedAt: null }, T0)).toEqual(T0)
    expect(nextCheck({ kind: 'date', ref: '2026-12-11', checkedAt: null }, T0)).toEqual(
      new Date('2026-12-11T00:00:00Z'),
    )
  })
})

/** The gates step through the real planning pass, admission and Postgres, with a pull request reader the test controls. */
let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

class FakeReviews implements ReviewPort {
  answer: Result<PrLook> = ok({ state: 'open', decision: 'none', others: 0 })
  looks: string[] = []
  async look(input: { cwd: string | null; ref: string; work: boolean }) {
    this.looks.push(input.ref)
    return this.answer
  }
}
let reviews: FakeReviews

beforeEach(async () => {
  await world.reset()
  world.source.add('solo', {
    project: { state: 'text', sha: 'sha-solo', value: { apiVersion: 'factory/v2', name: 'solo', leads: 3, lanes: {} } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
  world.accounts.rows = [account('a'), account('b')]
  world.clock.set(T0)
  await world.calm()
  reviews = new FakeReviews()
  world.deps.gates = { pr: prGatePort(reviews) }
})

const later = (ms: number) => {
  world.clock.set(new Date(world.clock.now().getTime() + ms))
  return world.calm()
}

async function gated(kind: GateKind, ref: string): Promise<IssueId> {
  const issue = await world.queued({ repo: 'solo' })
  const saved = await world.deps.uow.run(async ({ planning }) =>
    ok(await planning.saveGate({ issue, kind, ref, defaultAnswer: null, due: null, source: 'test', createdAt: T0 })),
  )
  expect(value(saved)).toBe(true)
  return issue
}

const gatesOf = async (issue: IssueId) =>
  value(await world.deps.uow.run(async ({ planning }) => ok(await planning.gates(issue))))

describe('the gates step of the planning pass', () => {
  test('a date gate holds its Issue out, names itself in the queue, and lets it in at its time', async () => {
    const at = new Date(T0.getTime() + 24 * 3_600_000)
    const issue = await gated('date', at.toISOString())

    value(await planningPass(world.deps))
    const early = value(await admissionPass(world.deps))
    expect(early.admitted).toEqual([])
    expect(early.queue[0]).toMatchObject({ issue, reason: { kind: 'gate', opensAt: at } })
    expect(early.queue[0]?.reason?.message).toContain('date gate')
    expect(early.queue[0]?.reason?.message).toContain('next check 2026-12-11 12:00 UTC')
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: null, passedAt: null })

    world.clock.set(at)
    await world.calm()
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([{ issue, kind: 'date', ref: at.toISOString() }])
    expect((await gatesOf(issue))[0]?.passedAt).toEqual(at)
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([issue])
  })

  test('a pull request gate holds while the reader says open, once in GATE_CHECK_MS, and passes when it says merged', async () => {
    const issue = await gated('pr', '#91')

    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([])
    const held = value(await admissionPass(world.deps))
    expect(held.admitted).toEqual([])
    expect(held.queue[0]?.reason).toMatchObject({
      kind: 'gate',
      opensAt: new Date(T0.getTime() + GATE_CHECK_MS),
    })
    expect(held.queue[0]?.reason?.message).toContain('pr gate #91')
    expect(held.queue[0]?.reason?.message).toContain('next check 2026-12-10 12:15 UTC')
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: T0, passedAt: null })

    await later(60_000)
    value(await planningPass(world.deps))
    expect(reviews.looks).toEqual(['#91'])

    reviews.answer = ok({ state: 'merged', decision: 'none', others: 0 })
    await later(GATE_CHECK_MS)
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([{ issue, kind: 'pr', ref: '#91' }])
    expect(reviews.looks).toEqual(['#91', '#91'])
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([issue])
  })

  test('a reader that fails is an error of the pass and leaves the gate closed', async () => {
    const issue = await gated('pr', '#91')
    reviews.answer = err(portError('unreadable', 'gh exited 1 for 91'))

    const pass = value(await planningPass(world.deps))
    expect(pass.gatesPassed).toEqual([])
    expect(pass.errors).toEqual([`gate ${issue} pr #91: gh exited 1 for 91`])
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: T0, passedAt: null })
    expect(value(await admissionPass(world.deps)).admitted).toEqual([])
  })

  test('a replayed pass passes a gate once', async () => {
    const issue = await gated('pr', '#91')
    reviews.answer = ok({ state: 'open', decision: 'approved', others: 0 })

    expect(value(await planningPass(world.deps)).gatesPassed).toHaveLength(1)
    await later(GATE_CHECK_MS)
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([])
    expect(reviews.looks).toEqual(['#91'])
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: T0, passedAt: T0 })
  })

  test('a kind with no port is never checked, and a gate of a closed Issue is not looked at', async () => {
    const release = await gated('release', 'tag v1')
    const pass = value(await planningPass(world.deps))
    expect(pass).toMatchObject({ gatesPassed: [], errors: [] })
    expect((await gatesOf(release))[0]).toMatchObject({ checkedAt: null, passedAt: null })

    const issue = await gated('pr', '#92')
    await world.db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'dropped' WHERE id = ${issue}`
    value(await planningPass(world.deps))
    expect(reviews.looks).toEqual([])
  })
})
