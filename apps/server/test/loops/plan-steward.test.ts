import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { PlanAnswer, PlanOp, PlanRequest } from '@software-factory/contract'
import { postgresCapacityStore } from '../../src/adapters/postgres/capacity-store.ts'
import { postgresLoopStore } from '../../src/adapters/postgres/loop-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { planStewardPass, type PlanStewardDeps } from '../../src/app/loops/plan-steward.ts'
import { addAfter, setPrio } from '../../src/app/planning-chain.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import { type IssueId, issueId } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { readNeeds } from '../../src/read/needs.ts'
import { loopReads } from '../../src/read/loops.ts'
import { readIssues } from '../../src/read/planning.ts'
import { startWorld, value, type World } from '../planning/support.ts'
import { fakeAgw } from '../support/agw.ts'

/** Row ren-plan-steward-replan: the plan steward frees what waits behind a stopped head, and no Replan Issue is filed for it. */
let world: World
let requests: PlanRequest[] = []
/** what the model says to the next request, by the subject of its event */
let say: (request: PlanRequest) => PlanOp[] = () => []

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
        const answer: PlanAnswer = { ops: say(request), reason: 'the dependents do not use its output', removed: [] }
        return ok(answer)
      },
    }),
    roles: { role: async () => ok({ tier: 'sonnet' as const, effort: 'high' as const }) },
    retryMs: 0,
    changed: () => {},
  }
}

let opCount = 0
const opId = () => `op_${(++opCount).toString(16).padStart(16, '0')}`
const proof = (quote: string) => ({ path: 'apps/web/src/copy.ts', line: 3, quote })
const removeEdge = (target: string, after: string): PlanOp => ({
  kind: 'edge_remove',
  id: opId(),
  target,
  after,
  proof: proof(`${target} never imports ${after}`),
})
const raise = (target: string, prio: number): PlanOp => ({
  kind: 'prio',
  id: opId(),
  target,
  prio,
  proof: proof('behind a head of priority 60'),
})

/** The events of the heads that wait: an Issue that merely waits is read as well (row ren-plan-steward-filing), and these tests are about the heads. */
const headRequests = () => requests.filter((r) => r.event.kind === 'head_waits')
const onHead = (ops: PlanOp[]) => (request: PlanRequest) => (request.event.kind === 'head_waits' ? ops : [])

const later = (ms: number) => world.clock.set(new Date(world.clock.now().getTime() + ms))
const HOURS_2 = 2 * 3_600_000
const prioOf = async (issue: IssueId) => {
  const [latest] = await world.db.sql`
    SELECT value FROM factory.planning_prios WHERE issue_id = ${issue} ORDER BY at DESC, id DESC LIMIT 1`
  return (latest as { value: number } | undefined)?.value ?? 0
}
const notesOf = async (issue: IssueId) =>
  (
    await world.db.sql`
      SELECT payload->>'text' AS text FROM factory.issue_events
      WHERE issue_id = ${issue} AND kind = 'noted' AND actor = 'plan-steward' ORDER BY version`
  ).map((r: { text: string }) => r.text)
const edgesOf = async (issue: IssueId) =>
  (await world.db.sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${issue}`).length
const calls = () =>
  world.db
    .sql`SELECT outcome, applied, answer FROM factory.loop_calls WHERE loop = 'plan-steward' ORDER BY claimed_at, key`
const replans = () => world.db.sql`SELECT issue_id FROM factory.replans`

describe('a head that waits on the owner', () => {
  async function waitingHead() {
    world.source.add('app', {
      project: PROJECT('app'),
      plan: plan('p1', [row('gate'), row('next', { after: ['gate'] })]),
    })
    value(await planningPass(world.deps))
    const head = issueId(1)
    const [filed] = await world.db.sql`SELECT repo FROM factory.issues WHERE id = ${head}`
    const repo = (filed as { repo: string }).repo
    const [one, two] = [await world.queued({ repo }), await world.queued({ repo })]
    for (const dependent of [one, two]) value(await addAfter(world.deps, { issue: dependent, after: [head] }))
    value(await setPrio(world.deps, { issue: head, value: 60, key: key('t', 'head') }))
    value(await setPrio(world.deps, { issue: one, value: 10, key: key('t', 'one') }))
    value(await setPrio(world.deps, { issue: two, value: 10, key: key('t', 'two') }))
    const at = world.clock.now()
    await world.db.sql`
      INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at)
      VALUES ('errand_1', 'ek1', ${head}, 1, 'Sign in to the portal', ${at}, ${at})`
    return { head, one, two }
  }

  test('after two hours it loses the edges that do not need its output, each with a note, and no Replan is filed', async () => {
    const { head, one, two } = await waitingHead()
    say = onHead([removeEdge(one, head), removeEdge(two, head)])

    later(HOURS_2 - 60_000)
    value(await planStewardPass(stewardDeps()))
    expect(headRequests()).toEqual([])

    later(2 * 60_000)
    const pass = value(await planStewardPass(stewardDeps()))
    expect(pass).toMatchObject({ freed: 2, problems: [] })
    expect(headRequests()).toHaveLength(1)
    expect(headRequests()[0]?.event).toMatchObject({ kind: 'head_waits', subject: head })
    expect(headRequests()[0]?.event.detail).toContain('the head waits on the owner: errand errand_1')
    expect(headRequests()[0]?.members).toEqual(expect.arrayContaining([one, two, 'next']))
    expect(headRequests()[0]?.prio).toBe(60)
    expect([await edgesOf(one), await edgesOf(two)]).toEqual([0, 0])
    for (const dependent of [one, two]) {
      const [note] = await notesOf(dependent)
      expect(note).toContain('removed stored after edge(s)')
      expect(note).toContain(`proof: apps/web/src/copy.ts:3 "${dependent} never imports ${head}"`)
    }

    // the planning pass files no Replan for the wait, and a replayed pass asks nothing twice
    expect(value(await planningPass(world.deps)).errors).toEqual([])
    expect(await replans()).toEqual([])
    expect(value(await planStewardPass(stewardDeps()))).toMatchObject({ freed: 0 })
    expect(headRequests()).toHaveLength(1)
    expect([...(await calls())].filter((c) => c.applied?.freed?.length > 0)).toMatchObject([
      { outcome: 'answered', applied: { freed: [one, two] } },
    ])
  })

  test('a freed dependent behind a head of priority 60 is raised to 60 with a note; a priority above the head is not applied', async () => {
    const { one, two, head } = await waitingHead()
    say = onHead([removeEdge(one, head), removeEdge(two, head), raise(one, 60), raise(two, 90)])
    later(HOURS_2 + 60_000)
    const pass = value(await planStewardPass(stewardDeps()))
    expect(pass).toMatchObject({ freed: 2, raised: 1, refused: 1 })
    expect([await prioOf(one), await prioOf(two)]).toEqual([60, 10])
    const notes = await notesOf(one)
    expect(notes.at(-1)).toContain('raised the priority from 10 to 60')
    expect(notes.at(-1)).toContain('proof: apps/web/src/copy.ts:3 "behind a head of priority 60"')
    expect(await notesOf(two)).toHaveLength(1)
  })

  test('the Needs you card shows the Issue went ahead without the answer', async () => {
    const { head, one, two } = await waitingHead()
    say = onHead([removeEdge(one, head)])
    later(HOURS_2 + 60_000)
    value(await planStewardPass(stewardDeps()))
    const card = (await readNeeds(world.db.sql, world.clock.now())).items.find((i) => i.id === 'errand_1')
    expect(card?.holds).toEqual({ issues: [two], rows: 1, wentAhead: { issues: [one], rows: 0 } })
  })

  test('nothing behind the head: no call', async () => {
    const head = await world.queued({ repo: 'x' })
    const at = world.clock.now()
    await world.db.sql`
      INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at)
      VALUES ('errand_1', 'ek1', ${head}, 1, 'Sign in', ${at}, ${at})`
    later(3 * 3_600_000)
    value(await planStewardPass(stewardDeps()))
    expect(headRequests()).toEqual([])
  })
})

describe('a row held behind a row that closed without shipping', () => {
  async function heldRows() {
    world.source.add('app', {
      project: PROJECT('app', 1),
      plan: plan('p1', [
        row('a'),
        row('b', { after: ['a'], after_needs: 'shipped' }),
        row('g', { after: ['a'], after_needs: 'shipped', checkpoint: 'gate' }),
      ]),
    })
    value(await planningPass(world.deps))
    await world.send(issueId(1), 'cancelled-a', 'cancelled', { reason: 'not needed' }, 'owner')
    value(await planningPass(world.deps))
  }
  const edit = (target: string): PlanOp => removeEdge(target, 'a')
  const open = (): PlanOp => ({ kind: 'amend', id: opId(), target: 'b', proof: proof('x'), text: 'new words' })

  test('one "Plan steward: app" Issue holds the edit; a gate row and an op that is no edge_remove are left alone', async () => {
    await heldRows()
    say = (request) => (request.event.subject === 'b' ? [edit('b'), open()] : [edit('g')])
    const pass = value(await planStewardPass(stewardDeps()))
    expect(pass).toMatchObject({ looked: 2, asked: 2, edits: 1, unapplied: 1, refused: 1 })
    const filed = await world.db.sql`
      SELECT i.id, i.state, f.payload->>'title' AS title, f.payload->>'kind' AS kind, f.payload->>'loop' AS loop
      FROM factory.issues i JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
      WHERE f.payload->>'loop' = 'plan-steward'`
    expect([...filed]).toMatchObject([{ title: 'Plan steward: app', kind: 'chore', state: 'queued' }])
    const [facts] = await world.db.sql`
      SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${filed[0]?.id} AND kind = 'noted' ORDER BY version LIMIT 1`
    expect((facts as { text: string }).text).toContain('row b: take `a` out of its `after`')
    expect((facts as { text: string }).text).not.toContain('row g')
    expect(await replans()).toEqual([])
    // the op that is no edge_remove is stored with its call, applied by no one
    const stored = await calls()
    expect(stored).toHaveLength(2)
    expect(
      stored.flatMap((c: { answer: { ops: { kind: string }[] } }) => c.answer.ops.map((o) => o.kind)).sort(),
    ).toEqual(['amend', 'edge_remove', 'edge_remove'])
    // a repeat of the pass files and notes nothing twice
    expect(value(await planStewardPass(stewardDeps()))).toMatchObject({ asked: 0, edits: 0 })
  })

  test('its Issue is admitted while the repo’s places are full; an ordinary one waits', async () => {
    await heldRows()
    const first = await world.queued({ repo: 'app' })
    expect((await admissionPass(world.deps).then(value)).admitted.map((a) => a.issue)).toEqual([first])
    const ordinary = await world.queued({ repo: 'app' })
    say = (request) => (request.event.subject === 'b' ? [edit('b')] : [])
    value(await planStewardPass(stewardDeps()))
    const [steward] = await world.db.sql`
      SELECT issue_id AS id FROM factory.issue_events WHERE kind = 'filed' AND payload->>'loop' = 'plan-steward'`
    world.clock.advance(61_000)
    const admitted = (await admissionPass(world.deps).then(value)).admitted.map((a) => a.issue)
    expect(admitted).toContain((steward as { id: IssueId }).id)
    expect(admitted).not.toContain(ordinary)
  })
})
