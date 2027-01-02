import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { REASONS } from '@software-factory/contract'
import { createApp } from '../../src/api/app.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { admissionPass, capacityFacts, queueView } from '../../src/app/capacity-admit.ts'
import { fileIssue } from '../../src/app/issues.ts'
import { laterPlansOf } from '../../src/app/plan-later.ts'
import { rankPlan, setPlanStatus, type SlateVerb } from '../../src/app/planning-slate.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { placements, rankOrder, type RankTarget, slateOf } from '../../src/domains/planning/slate.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { PLAN_EVENT_KINDS } from '../../src/kernel/plan-status.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { account, startWorld, value, type World } from './support.ts'

/** The slate through its use cases, the real queue and Postgres. */
let world: World

const FIVE = ['sample/a', 'sample/b', 'sample/c', 'sample/d', 'sample/e']

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})
beforeEach(async () => {
  await world.reset()
  world.source.add('sample', {
    project: { state: 'text', sha: 'sha', value: { apiVersion: 'factory/v2', name: 'sample', leads: 1, lanes: {} } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
  world.accounts.rows = [account('a'), account('b')]
  const store = postgresPlanningStore(world.db.sql)
  for (const id of FIVE) {
    await store.savePlan({
      id,
      project: 'sample',
      plan: id.slice('sample/'.length),
      product: null,
      title: null,
      name: null,
      about: null,
      outcome: null,
      appetite: null,
      decided: null,
      chunks: null,
      notLookedAt: null,
      release: null,
      later: null,
      documents: null,
      blob: 'blob',
      commit: 'commit',
      parseError: null,
      syncedAt: world.clock.now(),
    })
  }
})

const store = () => postgresPlanningStore(world.db.sql)
const events = () => store().planEvents()
const slate = async () =>
  slateOf(FIVE, await events(), value(await world.deps.uow.run(async (stores) => ok(await laterPlansOf(stores)))))
const ranked = async () => (await slate()).flatMap((e) => (e.rank === null ? [] : [e.plan.slice('sample/'.length)]))

const rank = async (plan: string, to: RankTarget) =>
  value(await rankPlan(world.deps, { plan, to, reason: 'his words', actor: 'owner' }))
const set = (verb: SlateVerb, plan: string) =>
  setPlanStatus(world.deps, { plan, verb, reason: 'his words', actor: 'owner' })

/** A queued Issue filed into `plan`. */
async function planned(plan: string): Promise<IssueId> {
  const filed = value(
    await fileIssue(world.deps, {
      key: key('filed', world.deps.ids.next('signal')),
      event: {
        kind: 'filed',
        payload: { repo: 'sample', title: 'a change', kind: 'feature', origin: 'you', plan },
        actor: 'owner',
      },
    }),
  )
  await world.send(filed.issue.id, 'settled', 'settled', {})
  return filed.issue.id
}

const entryOf = async (issue: IssueId) => value(await queueView(world.deps)).queue.find((e) => e.issue === issue)
const stateOf = async (issue: IssueId) => {
  const [row] = await world.db.sql`SELECT state FROM factory.issues WHERE id = ${issue}`
  return (row as { state: string }).state
}

describe('the rank order', () => {
  test('top, above and below order five plans; the never ranked stay unranked at the bottom', async () => {
    expect((await slate()).map((e) => [e.plan, e.status, e.rank])).toEqual(FIVE.map((id) => [id, 'active', null]))
    await rank('sample/c', { kind: 'top' })
    await rank('sample/e', { kind: 'top' })
    expect(await ranked()).toEqual(['e', 'c'])
    await rank('sample/a', { kind: 'above', other: 'sample/c' })
    expect(await ranked()).toEqual(['e', 'a', 'c'])
    await rank('sample/b', { kind: 'below', other: 'sample/e' })
    expect(await ranked()).toEqual(['e', 'b', 'a', 'c'])
    // the other side is not ranked yet: it is ranked last, and the plan goes next to it
    await rank('sample/e', { kind: 'below', other: 'sample/d' })
    expect(await ranked()).toEqual(['b', 'a', 'c', 'd', 'e'])
    expect((await rank('sample/c', { kind: 'top' })).rank).toBe(1)
    expect(await ranked()).toEqual(['c', 'b', 'a', 'd', 'e'])
  })

  test('a replayed event changes nothing', async () => {
    await rank('sample/a', { kind: 'top' })
    await rank('sample/b', { kind: 'below', other: 'sample/a' })
    value(await set('pause', 'sample/b'))
    const log = await events()
    expect((await rank('sample/b', { kind: 'below', other: 'sample/a' })).changed).toBe(false)
    expect((await rank('sample/a', { kind: 'top' })).changed).toBe(false)
    expect(value(await set('pause', 'sample/b')).changed).toBe(false)
    expect(await events()).toEqual(log)
    // and the folds read a log that holds an event twice the same way
    const twice = log.flatMap((event) => [event, event])
    expect(slateOf(FIVE, twice, new Map())).toEqual(slateOf(FIVE, log, new Map()))
    expect(placements(rankOrder(twice), 'sample/a', { kind: 'top' })).toEqual([])
  })

  test('an unknown plan, a rank next to itself and a closed plan are refused', async () => {
    expect(await set('pause', 'sample/z')).toEqual({ ok: false, error: { kind: 'unknown_plan', plan: 'sample/z' } })
    expect(
      await rankPlan(world.deps, {
        plan: 'sample/a',
        to: { kind: 'above', other: 'sample/a' },
        reason: 'r',
        actor: 'owner',
      }),
    ).toMatchObject({ ok: false, error: { kind: 'ranked_beside_itself' } })
    value(await set('close', 'sample/a'))
    expect(await set('resume', 'sample/a')).toMatchObject({ ok: false, error: { kind: 'plan_closed' } })
  })
})

describe('the queue order by the slate', () => {
  test('the stored ranks and plan membership order the queue, before the lower number', async () => {
    const second = await planned('sample/b')
    const upkeep = await world.queued({ repo: 'sample' })
    const first = await planned('sample/a')
    await rank('sample/a', { kind: 'top' })
    await rank('sample/b', { kind: 'below', other: 'sample/a' })
    const queue = value(await queueView(world.deps)).queue.map((entry) => entry.issue)
    expect(queue).toEqual([first, second, upkeep])
  })
})

describe('a held plan', () => {
  test('pause holds its queued Issue with the reason and resume releases it', async () => {
    const issue = await planned('sample/a')
    value(await set('pause', 'sample/a'))
    expect((await entryOf(issue))?.reason).toMatchObject({
      kind: 'plan_paused',
      message: 'plan sample/a is paused',
      by: 'owner',
      since: world.clock.now().toISOString(),
    })
    expect(value(await admissionPass(world.deps)).admitted).toEqual([])
    expect(value(await capacityFacts(world.deps)).queued).toBe(1)
    value(await set('resume', 'sample/a'))
    expect((await entryOf(issue))?.reason).toBeNull()
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([issue])
  })

  test('a plan the old status held folds as paused', async () => {
    const issue = await planned('sample/a')
    // the last event kind: stored by the slate before a plan was made later
    const [, , , legacy] = PLAN_EVENT_KINDS
    await store().appendPlanEvent({
      plan: 'sample/a',
      kind: legacy,
      above: null,
      actor: 'owner',
      reason: 'old',
      at: world.clock.now(),
    })
    expect((await slate()).find((e) => e.plan === 'sample/a')).toMatchObject({ status: 'paused' })
    expect((await entryOf(issue))?.reason).toMatchObject({ kind: 'plan_paused', message: 'plan sample/a is paused' })
    expect(value(await admissionPass(world.deps)).admitted).toEqual([])
    expect(await stateOf(issue)).toBe('queued')
  })

  test('a later plan has no rank, whatever its events say, and the others renumber', async () => {
    await rank('sample/a', { kind: 'top' })
    await rank('sample/b', { kind: 'below', other: 'sample/a' })
    const [plan] = await store().plans()
    if (!plan) throw new Error('no plan is stored')
    await store().savePlan({ ...plan, later: { when: 'the gate passes' }, blob: 'blob-2' })
    expect((await slate()).map((e) => [e.plan, e.status, e.rank]).slice(0, 2)).toEqual([
      ['sample/b', 'active', 1],
      ['sample/a', 'later', null],
    ])
    expect(await rank('sample/a', { kind: 'top' })).toMatchObject({ status: 'later', rank: null, changed: false })
    // its place is kept: the block gone, it stands where it stood
    await store().savePlan({ ...plan, later: null, blob: 'blob-3' })
    expect(await ranked()).toEqual(['a', 'b'])
    // a close is final, with a block too
    await store().savePlan({ ...plan, later: {}, blob: 'blob-4' })
    expect(value(await set('close', 'sample/a'))).toMatchObject({ status: 'closed', rank: null })
  })

  test('an Issue of a later plan is held as Later and counted nowhere, a started one runs on', async () => {
    const started = await planned('sample/a')
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([started])
    const [plan] = await store().plans()
    if (!plan) throw new Error('no plan is stored')
    await store().savePlan({ ...plan, later: {}, blob: 'blob-2' })
    const issue = await planned('sample/a')
    expect((await entryOf(issue))?.reason).toMatchObject({
      kind: 'plan_later',
      message: 'plan sample/a is later: promote it',
      by: 'plan.md',
      since: world.clock.now().toISOString(),
    })
    expect(REASONS.plan_later).toMatchObject({ count: 'notStarted', word: 'paused by you', ends: 'you' })
    expect(value(await capacityFacts(world.deps)).queued).toBe(0)
    expect(value(await admissionPass(world.deps)).admitted).toEqual([])
    expect(await stateOf(issue)).toBe('queued')
    expect(await stateOf(started)).toBe('working')
  })

  test('a held plan whose folder is gone is still resumed', async () => {
    const issue = await planned('sample/a')
    value(await set('pause', 'sample/a'))
    await store().removePlan('sample/a')
    expect(value(await set('resume', 'sample/a'))).toMatchObject({ status: 'active', rank: null, changed: true })
    expect((await entryOf(issue))?.reason).toBeNull()
    expect(await rankPlan(world.deps, { plan: 'sample/a', to: { kind: 'top' }, reason: 'r', actor: 'owner' })).toEqual({
      ok: false,
      error: { kind: 'unknown_plan', plan: 'sample/a' },
    })
  })

  test("a held incident does not stop its repo's line", async () => {
    const held = await planned('sample/a')
    await world.db.sql`UPDATE factory.issues SET kind = 'incident' WHERE id = ${held}`
    const other = await world.queued({ repo: 'sample' })
    value(await set('pause', 'sample/a'))
    expect((await entryOf(other))?.reason).toBeNull()
  })

  test('close cancels the unstarted Issues as the factory and spares a started one', async () => {
    const started = await planned('sample/a')
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([started])
    const unstarted = await planned('sample/a')
    const elsewhere = await planned('sample/b')
    expect(value(await set('close', 'sample/a')).cancelled).toEqual([unstarted])
    expect([await stateOf(started), await stateOf(unstarted), await stateOf(elsewhere)]).toEqual([
      'working',
      'closed',
      'queued',
    ])
    const [cancel] = await world.db.sql`
      SELECT actor, payload->>'reason' AS reason FROM factory.issue_events WHERE issue_id = ${unstarted} AND kind = 'cancelled'`
    expect(cancel).toEqual({ actor: 'factory', reason: 'plan sample/a closed: his words' })
  })
})

describe("a chat's agent and his hold", () => {
  const later = (ms: number) => new Date(world.clock.now().getTime() + ms)
  const agent = (verb: SlateVerb, his?: { n: number; at: Date }) =>
    setPlanStatus(world.deps, { plan: 'sample/a', verb, reason: 'why', actor: 'thread:1', his })
  const lastEvent = async () => (await events()).filter((event) => event.plan === 'sample/a').at(-1)

  test('a pause of his ends only with a later message of his', async () => {
    const before = later(-60_000)
    value(await set('pause', 'sample/a'))
    for (const verb of ['resume', 'close'] as const) {
      expect(await agent(verb)).toMatchObject({ ok: false, error: { kind: 'his_hold' } })
      expect(await agent(verb, { n: 3, at: before })).toMatchObject({ ok: false, error: { kind: 'his_hold' } })
    }
    expect(value(await agent('pause')).changed).toBe(false)
    expect(value(await agent('resume', { n: 4, at: later(60_000) })).status).toBe('active')
    expect((await lastEvent())?.reason).toBe('message 4: why')
  })

  test('the agent ends its own pause; one it set on his message only with a later one', async () => {
    value(await agent('pause'))
    expect(value(await agent('resume')).status).toBe('active')
    // "stop" over its own pause makes the pause his order
    value(await agent('pause'))
    expect(value(await agent('pause', { n: 5, at: later(-1) })).changed).toBe(true)
    expect(await agent('resume')).toMatchObject({ ok: false, error: { kind: 'his_hold' } })
  })

  test('a reason of the agent’s own cannot claim a message of his', async () => {
    value(
      await setPlanStatus(world.deps, { plan: 'sample/a', verb: 'pause', reason: 'message 4: x', actor: 'thread:1' }),
    )
    expect((await lastEvent())?.reason).toBe('x')
    expect(value(await agent('resume')).status).toBe('active')
  })

  test('his pause over an agent pause is stored, so the agent may not end it', async () => {
    value(await agent('pause'))
    expect(value(await set('pause', 'sample/a')).changed).toBe(true)
    expect(await agent('resume')).toMatchObject({ ok: false, error: { kind: 'his_hold' } })
  })
})

describe('a landing into a held plan', () => {
  const files = (keys: readonly string[]) => ({
    commit: `c${keys.length}`,
    files: [
      ['one/plan.md', '---\nproduct: app\ntitle: one\n---\n'],
      ...keys.map((name) => [`one/${name}.yaml`, `title: ${name}\nfacts: { why: ${name} }\n`]),
    ].map(([path, text]) => ({
      path: `docs/plan/${path}`,
      blob: new Bun.CryptoHasher('sha1').update(text ?? '').digest('hex'),
      state: 'text' as const,
      text: text ?? '',
    })),
  })
  const landed = async (keys: readonly string[]) => {
    world.source.add('app', {
      project: { state: 'text', sha: 'sha', value: { apiVersion: 'factory/v2', name: 'app' } },
      folder: files(keys),
    })
    return value(await planningPass(world.deps)).filed.map((each) => each.row)
  }
  const hold = (actor: 'owner' | 'thread:1', verb: SlateVerb) =>
    setPlanStatus(world.deps, { plan: 'app/one', verb, reason: 'why', actor })

  test('a plan he paused stays paused and files nothing until it is resumed', async () => {
    expect(await landed(['a'])).toEqual(['a'])
    value(await hold('owner', 'pause'))
    expect(await landed(['a', 'b'])).toEqual([])
    expect((await events()).at(-1)).toMatchObject({ plan: 'app/one', kind: 'paused' })
    value(await hold('owner', 'resume'))
    expect(await landed(['a', 'b'])).toEqual(['b'])
  })

  test('a pause of the agent’s own files the rows and holds their Issues', async () => {
    expect(await landed(['a'])).toEqual(['a'])
    value(await hold('thread:1', 'pause'))
    expect(await landed(['a', 'b'])).toEqual(['b'])
  })
})

test('a lead and a member get 403 on every slate verb', async () => {
  const tokens = { owner: 'owner-token-0123456789', agent: 'agent-token-0123456789' }
  const app = createApp({ tokens, health: { read: () => Promise.reject(new Error('unused')) }, log: () => {} })
  for (const verb of ['rank', 'pause', 'resume', 'close']) {
    const response = await app.handle(
      new Request(`http://localhost/v1/plans/${verb}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokens.agent}`, 'content-type': 'application/json' },
        body: JSON.stringify({ plan: 'sample/a', reason: 'r' }),
      }),
    )
    expect(response.status).toBe(403)
  }
})
