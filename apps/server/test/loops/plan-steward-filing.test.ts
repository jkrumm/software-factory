import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { PlanAnswer, PlanOp, PlanRequest } from '@software-factory/contract'
import { postgresCapacityStore } from '../../src/adapters/postgres/capacity-store.ts'
import { postgresLoopStore } from '../../src/adapters/postgres/loop-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { planStewardPass, type PlanStewardDeps } from '../../src/app/loops/plan-steward.ts'
import { fileIssue } from '../../src/app/issues.ts'
import { addAfter } from '../../src/app/planning-chain.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { WORKFLOWS } from '../../src/kernel/workflows.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { loopReads } from '../../src/read/loops.ts'
import { readIssues } from '../../src/read/planning.ts'
import { startWorld, value, type World } from '../planning/support.ts'
import { fakeAgw } from '../support/agw.ts'

/** Row ren-plan-steward-filing: the plan steward reads an Issue that still waits, whatever filed it, and no Issue ever waits for it. */
let world: World
let requests: PlanRequest[] = []
/** what the model says to the next request, by the subject of its event */
let say: (request: PlanRequest) => PlanOp[] = () => []
/** runs while the model works: what happens to the world between the question and its answer */
let during: (request: PlanRequest) => Promise<void> = async () => {}

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})
beforeEach(async () => {
  await world.reset()
  requests = []
  say = () => []
  during = async () => {}
})

const PROJECT = (name: string, leads = 2) => ({
  state: 'text' as const,
  sha: `sha-${name}`,
  value: { apiVersion: 'factory/v2', name, leads },
})
const plan = (sha: string, rows: object[]) => ({ state: 'text' as const, sha, value: { version: 1, rows } })
const row = (k: string, extra: object = {}) => ({
  key: k,
  title: `Title of ${k}`,
  facts: { why: `because ${k}` },
  ...extra,
})

const uow = () =>
  postgresUnitOfWork(world.db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    planning: postgresPlanningStore(tx),
    capacity: postgresCapacityStore(tx),
    reads: readIssues(tx),
    loops: postgresLoopStore(tx),
    loopReads: loopReads(tx),
  }))

const stewardDeps = (): PlanStewardDeps => {
  const stores = uow()
  return {
    uow: stores,
    clock: world.deps.clock,
    planning: { uow: stores, clock: world.deps.clock, ids: world.deps.ids },
    agw: fakeAgw({
      plan: async (request) => {
        requests.push(request)
        await during(request)
        const answer: PlanAnswer = { ops: say(request), reason: 'the dependents do not use its output', removed: [] }
        return ok(answer)
      },
    }),
    roles: ROLES,
    retryMs: 0,
    changed: () => {},
  }
}

/** Passes until none asks: a pass asks at most three, and the plan row's own Issue waits as well. Totals of every pass. */
async function run() {
  const total = {
    looked: 0,
    asked: 0,
    freed: 0,
    raised: 0,
    amended: 0,
    seated: 0,
    joined: 0,
    edits: 0,
    unapplied: 0,
    refused: 0,
  }
  const problems: string[] = []
  for (let i = 0; i < 8; i++) {
    const pass = value(await planStewardPass(stewardDeps()))
    for (const name of Object.keys(total) as (keyof typeof total)[]) total[name] += pass[name]
    problems.push(...pass.problems)
    if (pass.asked === 0) break
  }
  return { ...total, problems }
}

const ROLES = {
  role: async (name: string) =>
    name === 'lead'
      ? ok({ tier: 'sonnet' as const, effort: 'high' as const })
      : err(portError('refused', `no role ${name}`)),
}

const later = (ms: number) => world.clock.set(new Date(world.clock.now().getTime() + ms))
const MINUTES = 60_000
const stewardRounds = WORKFLOWS.plan.retry.tries

/** The repo text of the project the plan sync made: an Issue of it is the project's. */
async function projectRepo(): Promise<string> {
  world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('seed')]) })
  value(await planningPass(world.deps))
  const [filed] = await world.db.sql`SELECT repo FROM factory.issues WHERE id = 'issue_1'`
  return (filed as { repo: string }).repo
}

/** An Issue as a person files it: stated words, optionally a stated seat or kind, then settled. */
async function filedIssue(
  repo: string,
  input: {
    title?: string
    seat?: { tier: 'sonnet' | 'opus'; effort: 'high' }
    kind?: 'bug' | 'incident' | 'feature'
  } = {},
): Promise<IssueId> {
  const n = world.deps.ids.next('signal')
  const filed = value(
    await fileIssue(world.deps, {
      key: key('filed', n),
      event: {
        kind: 'filed',
        payload: {
          repo,
          title: input.title ?? 'a change',
          kind: input.kind ?? 'feature',
          origin: 'you',
          ...(input.seat ? { seat: input.seat } : {}),
        },
        actor: 'factory',
      },
    }),
  )
  await world.send(filed.issue.id, 'facts', 'noted', { text: 'Show the coupon on the cart page.' })
  await world.send(filed.issue.id, 'settled', 'settled', {})
  return filed.issue.id
}

/** An Issue that waits after another open Issue of its repo: the only kind the plan steward reads. */
async function waitingBehind(repo: string, input: Parameters<typeof filedIssue>[1] = {}): Promise<IssueId> {
  const blocker = await filedIssue(repo)
  const issue = await filedIssue(repo, input)
  value(await addAfter(world.deps, { issue, after: [blocker] }))
  return issue
}

const events = (issue: IssueId, kind: string) =>
  world.db.sql`
    SELECT actor, result, payload FROM factory.issue_events
    WHERE issue_id = ${issue} AND kind = ${kind} AND actor = 'plan-steward' ORDER BY version`
const stateOf = async (issue: IssueId) =>
  ((await world.db.sql`SELECT state FROM factory.issues WHERE id = ${issue}`)[0] as { state: string }).state
const subjects = () => requests.map((r) => r.event.subject)
const calls = () =>
  world.db.sql`SELECT outcome, applied FROM factory.loop_calls WHERE loop = 'plan-steward' ORDER BY claimed_at, key`

let opCount = 0
const opId = () => `op_${(++opCount).toString(16).padStart(16, '0')}`
const proof = (quote: string) => ({ path: 'apps/web/src/cart.ts', line: 9, quote })
const seat = (target: string): PlanOp => ({
  kind: 'seat',
  id: opId(),
  target,
  tier: 'sonnet',
  effort: 'medium',
  why: 'a copy change on one screen',
})
const amend = (target: string, text: string): PlanOp => ({
  kind: 'amend',
  id: opId(),
  target,
  proof: proof('cart.ts'),
  text,
})
const join = (target: string, into: string): PlanOp => ({
  kind: 'join',
  id: opId(),
  target,
  into,
  proof: proof('the same coupon'),
})
const split = (target: string): PlanOp => ({
  kind: 'split',
  id: opId(),
  target,
  proof: proof('two screens'),
  parts: ['the cart page', 'the checkout page'],
})
const removeEdge = (target: string, after: string): PlanOp => ({
  kind: 'edge_remove',
  id: opId(),
  target,
  after,
  proof: proof(`${target} never imports ${after}`),
})

describe('an Issue that still waits', () => {
  test('an Issue with no open after edge is never sent, however long it waits: host capacity has nothing in the plan to change', async () => {
    const repo = await projectRepo()
    const unblocked = await filedIssue(repo)
    later(60 * MINUTES)
    expect(await run()).toMatchObject({ asked: 0 })
    expect(subjects()).not.toContain(unblocked)
  })

  test('one with a lead inside ten minutes, or one a lead started, is never sent', async () => {
    const repo = await projectRepo()
    const young = await waitingBehind(repo)
    later(9 * MINUTES)
    expect(await run()).toMatchObject({ asked: 0 })
    expect(subjects()).not.toContain(young)
    // a lead started on it: no amendment reaches a working lead
    await world.send(young, 'admitted', 'admitted', {})
    await world.send(young, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    later(20 * MINUTES)
    await run()
    expect(subjects()).not.toContain(young)
    expect(await stateOf(young)).toBe('working')
  })

  test('an incident is not read; whatever else filed an Issue is', async () => {
    const repo = await projectRepo()
    const incident = await waitingBehind(repo, { kind: 'incident' })
    const bug = await waitingBehind(repo, { kind: 'bug' })
    later(11 * MINUTES)
    await run()
    expect(subjects()).toContain(bug)
    expect(subjects()).not.toContain(incident)
    expect(requests.find((r) => r.event.subject === bug)?.event).toMatchObject({ kind: 'issue_waiting' })
    expect(requests.find((r) => r.event.subject === bug)?.event.detail).toContain('has waited')
  })

  test('with no seat stated it is seated by the plan steward with the op’s why; a stated seat is left', async () => {
    const repo = await projectRepo()
    const free = await waitingBehind(repo)
    const stated = await waitingBehind(repo, { seat: { tier: 'sonnet', effort: 'high' } })
    say = (request) =>
      request.event.subject === free || request.event.subject === stated ? [seat(request.event.subject)] : []
    later(11 * MINUTES)
    const pass = await run()
    expect(pass).toMatchObject({ seated: 1, refused: 1, problems: [] })
    const seated = await events(free, 'seated')
    expect([...seated]).toMatchObject([
      {
        actor: 'plan-steward',
        result: 'applied',
        payload: { tier: 'sonnet', effort: 'medium', why: 'a copy change on one screen' },
      },
    ])
    expect((await events(stated, 'seated')).length).toBe(0)
    // the owner's seat is never changed either
    const owned = await waitingBehind(repo)
    await world.send(owned, 'owner-seat', 'seated', { tier: 'opus', effort: 'high', why: 'hard' }, 'owner')
    later(11 * MINUTES)
    say = (request) => (request.event.subject === owned ? [seat(owned)] : [])
    await run()
    expect((await events(owned, 'seated')).length).toBe(0)
  })

  test('it gets an amended event by the plan steward that changes the key steward alone; an empty key undoes it', async () => {
    const repo = await projectRepo()
    const issue = await waitingBehind(repo, { title: 'Show the coupon' })
    say = (request) =>
      request.event.subject === issue ? [amend(issue, 'The cart total is in apps/web/src/cart.ts.')] : []
    later(11 * MINUTES)
    expect(await run()).toMatchObject({ amended: 1, problems: [] })
    const [amended] = await events(issue, 'amended')
    expect(amended).toMatchObject({ actor: 'plan-steward', result: 'applied' })
    expect((amended as { payload: { changed: unknown } }).payload.changed).toEqual([
      { name: 'steward', value: 'The cart total is in apps/web/src/cart.ts.' },
    ])
    // a repeat of the pass asks nothing twice: its own amend is no new version of the Issue
    const before = requests.length
    await run()
    expect(requests.length).toBe(before)
    // the owner's note is a new version: read again
    await world.send(issue, 'note-2', 'noted', { text: 'Also on mobile.' }, 'owner')
    await run()
    expect(requests.length).toBeGreaterThan(before)
    expect(await stateOf(issue)).toBe('queued')
  })

  test('a split answer changes only the ledger', async () => {
    const repo = await projectRepo()
    const issue = await waitingBehind(repo)
    say = (request) => (request.event.subject === issue ? [split(issue)] : [])
    later(11 * MINUTES)
    const pass = await run()
    expect(pass).toMatchObject({ unapplied: 1, amended: 0, seated: 0, joined: 0 })
    expect(await stateOf(issue)).toBe('queued')
    expect((await calls()).map((c: { outcome: string }) => c.outcome)).toContain('answered')
    expect((await events(issue, 'amended')).length + (await events(issue, 'seated')).length).toBe(0)
  })

  test('a join closes the duplicate dropped, names the other, and puts its words on the other', async () => {
    const repo = await projectRepo()
    const original = await filedIssue(repo, { title: 'Show the coupon' })
    const copy = await waitingBehind(repo, { title: 'Coupon on the cart' })
    say = (request) => (request.event.subject === copy ? [join(copy, original)] : [])
    later(11 * MINUTES)
    expect(await run()).toMatchObject({ joined: 1, problems: [] })
    expect(await stateOf(copy)).toBe('closed')
    const [closed] = await events(copy, 'closed')
    expect(closed).toMatchObject({ actor: 'plan-steward', payload: { outcome: 'dropped' } })
    expect((closed as { payload: { reason: string } }).payload.reason).toContain(original)
    const [dup] = await events(copy, 'noted')
    expect((dup as { payload: { text: string } }).payload.text).toContain(original)
    const onOriginal = await events(original, 'noted')
    expect((onOriginal[0] as { payload: { text: string } }).payload.text).toContain('Coupon on the cart')
    expect((onOriginal[0] as { payload: { text: string } }).payload.text).toContain('Show the coupon on the cart page.')
    // the other is untouched in state, and a repeat does nothing twice
    expect(await stateOf(original)).toBe('queued')
    await run()
    expect((await events(original, 'noted')).length).toBe(1)
  })

  test('an Issue with others waiting behind it is no duplicate to drop', async () => {
    const repo = await projectRepo()
    const original = await filedIssue(repo)
    const copy = await waitingBehind(repo)
    const behind = await filedIssue(repo)
    value(await addAfter(world.deps, { issue: behind, after: [copy] }))
    say = (request) => (request.event.subject === copy ? [join(copy, original)] : [])
    later(11 * MINUTES)
    expect(await run()).toMatchObject({ joined: 0, refused: 1 })
    expect(await stateOf(copy)).toBe('queued')
  })

  test('the amend before a join is not applied either: a dropped duplicate takes no other change', async () => {
    const repo = await projectRepo()
    const original = await filedIssue(repo)
    const copy = await waitingBehind(repo)
    say = (request) => (request.event.subject === copy ? [amend(copy, 'late hint'), join(copy, original)] : [])
    later(11 * MINUTES)
    expect(await run()).toMatchObject({ joined: 1, amended: 0, refused: 1 })
    expect((await events(copy, 'amended')).length).toBe(0)
  })

  test('an Issue whose plan row has unfiled rows after it is no duplicate to drop', async () => {
    const repo = await projectRepo()
    world.source.set('app', { plan: plan('p2', [row('seed'), row('later', { after: ['seed'] })]) })
    value(await planningPass(world.deps))
    const original = await filedIssue(repo)
    const hold = await filedIssue(repo)
    value(await addAfter(world.deps, { issue: 'issue_1' as IssueId, after: [hold] }))
    say = (request) => (request.event.subject === 'issue_1' ? [join('issue_1', original)] : [])
    later(11 * MINUTES)
    expect(await run()).toMatchObject({ joined: 0, refused: 1 })
    expect(await stateOf('issue_1' as IssueId)).not.toBe('closed')
  })

  test('an Issue whose call was applied, or ran out of rounds, leaves the window; a later one is asked in its turn', async () => {
    const repo = await projectRepo()
    const answered = await waitingBehind(repo)
    const broken = await waitingBehind(repo)
    const fresh = await waitingBehind(repo)
    later(11 * MINUTES)
    const reads = loopReads(world.db.sql)
    const windowOf = async () =>
      (await reads.waitingIssues(world.clock.now(), 10 * MINUTES, 100, 0, stewardRounds)).map((w) => w.issue)
    expect(await windowOf()).toEqual(expect.arrayContaining([answered, broken, fresh]))
    // pages follow the Issue number: the next page starts after the last Issue of the page before
    const first = await reads.waitingIssues(world.clock.now(), 10 * MINUTES, 2, 0, stewardRounds)
    const next = await reads.waitingIssues(
      world.clock.now(),
      10 * MINUTES,
      2,
      Number(first[1]?.issue.slice(6)),
      stewardRounds,
    )
    expect(first).toHaveLength(2)
    expect(next.length).toBeGreaterThan(0)
    expect(next.every((w) => Number(w.issue.slice(6)) > Number(first[1]?.issue.slice(6)))).toBe(true)

    // the first is answered and applied; the second's every round fails
    const deps = stewardDeps()
    const model = deps.agw
    deps.agw = {
      run: async (name, request, callKey) =>
        name === 'plan' && (request as PlanRequest).event.subject === broken
          ? err(portError('timeout', 'agw is down'))
          : model.run(name, request, callKey),
    }
    for (let i = 0; i < stewardRounds + 2; i++) value(await planStewardPass(deps))
    const left = await windowOf()
    expect(left).not.toContain(answered)
    expect(left).not.toContain(broken)
    expect(subjects()).toContain(fresh)
  })

  test('only an inferred edge is removed; a stated edge is freed on a replan event alone', async () => {
    const repo = await projectRepo()
    const blocker = await filedIssue(repo)
    const stated = await filedIssue(repo)
    const inferred = await filedIssue(repo)
    value(await addAfter(world.deps, { issue: stated, after: [blocker] }))
    value(await addAfter(world.deps, { issue: inferred, after: [blocker], inferredBy: 'triage: both touch the cart' }))
    say = (request) =>
      request.event.subject === stated
        ? [removeEdge(stated, blocker)]
        : request.event.subject === inferred
          ? [removeEdge(inferred, blocker)]
          : []
    later(11 * MINUTES)
    const pass = await run()
    expect(pass).toMatchObject({ freed: 1, refused: 1 })
    const edges = async (issue: IssueId) =>
      (await world.db.sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${issue}`).length
    expect([await edges(stated), await edges(inferred)]).toEqual([1, 0])
    expect(requests.find((r) => r.event.subject === inferred)?.event.detail).toContain('an edge the factory inferred')
    expect(requests.find((r) => r.event.subject === stated)?.event.detail).toContain('an edge its filer stated')
  })

  test('its call carries the subject’s own priority, and a lead that starts meanwhile is not amended', async () => {
    const repo = await projectRepo()
    const issue = await waitingBehind(repo)
    say = (request) => (request.event.subject === issue ? [amend(issue, 'late hint'), seat(issue)] : [])
    // the lead starts while the model works: the amendment must not reach it
    during = async (request) => {
      if (request.event.subject !== issue) return
      await world.send(issue, 'admitted', 'admitted', {})
      await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    }
    later(11 * MINUTES)
    expect(await run()).toMatchObject({ amended: 0, seated: 0, refused: 2 })
    expect(requests.find((r) => r.event.subject === issue)?.prio).toBe(0)
    expect((await events(issue, 'amended')).length).toBe(0)
    expect(await stateOf(issue)).toBe('working')
  })
})
