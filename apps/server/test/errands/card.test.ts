import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { type ErrandScreenAnswer, type ErrandScreenRequest, NeedsModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { fakeAgw } from '../support/agw.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { raiseErrand, requestErrand } from '../../src/app/checkpoints.ts'
import { screenErrands } from '../../src/app/checkpoints-errands.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { errandsPass } from '../../src/app/loops/errands.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import type { CheckpointLoopDeps } from '../../src/app/checkpoints-loop.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'

/**
 * The card of an Errand (minutes, why him, what if he leaves it, steps, done when): the raiser's fields are stored and
 * kept, the screen writes what is missing with the verdict, and the `errands` loop asks for the words of one that reached
 * the owner without them. A missing field never refuses or delays.
 */
let db: TestCluster
const clock = fixedClock('2026-11-13T08:00:00Z')
let deps: CheckpointLoopDeps
let asked: ErrandScreenRequest[]
let answer: (request: ErrandScreenRequest) => Result<ErrandScreenAnswer>

const written = {
  minutes: 7,
  whyHim: 'Only he has the device.',
  ifHeLeavesIt: 'The release stays unchecked.',
  steps: ['Open the app.', 'Press Sign in.'],
  doneWhen: 'The home screen shows.',
}

const agw = fakeAgw({
  errandScreen: (request) => {
    expect(deps.uow.inTransaction()).toBe(false)
    asked.push(request)
    return Promise.resolve(answer(request))
  },
})
const runner = { run: () => Promise.resolve({ exit: 0, timedOut: false, output: '' }) }

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

beforeEach(async () => {
  await resetMigrated(db.sql)
  asked = []
  answer = () => ok({ verdict: 'pass', reason: 'a person must do it', card: written, missing: [] })
  deps = {
    uow: postgresUnitOfWork(db.sql, (tx) => ({
      work: postgresWorkStore(tx),
      checkpoints: postgresCheckpointStore(tx),
      errands: postgresErrandStore(tx),
      later: postgresLaterStore(tx),
    })),
    clock,
    ids: sequentialIds(),
    blobs: { put: async () => err(portError('unreadable', 'x')), get: async () => err(portError('unreadable', 'x')) },
    consoleUrl: 'https://console.example.test',
    checks: runner,
    agw,
    recheckAfterMs: 0,
  }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}
const record = async (issueId: IssueId, name: string, event: AnyIssueEvent) =>
  value(await recordIssueEvent(deps, { issueId, key: key('test', issueId, name), event }))

async function workingIssue(repo = '/w/work-repo-1'): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: {
        kind: 'filed',
        payload: { repo, title: 'ship the change', kind: 'feature', origin: 'you' },
        actor: 'factory',
      },
    }),
  )
  const id = filed.issue.id
  await record(id, 'settled', { kind: 'settled', payload: {}, actor: 'factory' })
  await record(id, 'admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
  await record(id, 'lead_started', { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' })
  return id
}

const raise = async (raw: Record<string, unknown>) =>
  value(
    await raiseErrand(deps, {
      issueId: await workingIssue(),
      attempt: 1,
      raw: { need: 'hands', host: 'portal', tried: 'looked: none', summary: 'Sign in on the test device', ...raw },
    }),
  ).errand
const request = async (raw: Record<string, unknown>) =>
  value(await requestErrand(deps, { raw: { source: 'test-agent', need: 'hands', ...raw } })).errand
const errandsLoop = async () => value(await errandsPass({ uow: deps.uow, clock, checks: runner, agw }))
/** parsed, as the route answers it */
const needs = async (redact = false) =>
  NeedsModel.parse(needsModel(await readNeeds(db.sql, clock.now()), { redact })).items
const row = async (id: string) =>
  (await db.sql`SELECT card, card_asked_at, card_tries, reached_owner_at FROM factory.errands WHERE id = ${id}`)[0]

const given = {
  minutes: 3,
  whyYou: 'His fingerprint.',
  ifLeft: 'Nothing ships.',
  step: ['Open the portal.'],
  doneMeans: 'A green tick.',
}

describe("an Issue's Errand", () => {
  test('raised with every field keeps them, whatever the screen writes', async () => {
    const errand = await raise(given)
    value(await screenErrands(deps))
    expect(asked[0]).toMatchObject({ want: 'verdict', card: { minutes: 3, steps: ['Open the portal.'] } })
    const [item] = await needs()
    expect(item).toMatchObject({
      id: errand.id,
      card: {
        minutes: 3,
        whyHim: 'His fingerprint.',
        ifHeLeavesIt: 'Nothing ships.',
        steps: ['Open the portal.'],
        doneWhen: 'A green tick.',
        from: { minutes: 'raiser', steps: 'raiser' },
      },
      missing: [],
    })
    expect(item?.doThis.steps[0]).toBe('Open the portal.')
    expect(item?.doThis.steps.join(' ')).not.toContain('factory wrote')
  })

  test('raised with none gets the words with its verdict, and the loop asks nothing more', async () => {
    const errand = await raise({})
    value(await screenErrands(deps))
    expect(asked[0]?.card).toBeUndefined()
    expect((await row(errand.id))?.card).toMatchObject({ ...written, from: { minutes: 'screen', steps: 'screen' } })
    const [item] = await needs()
    expect(item?.doThis.steps.slice(0, 3)).toEqual([...written.steps, 'The factory wrote the steps above for you.'])
    await errandsLoop()
    expect(asked).toHaveLength(1)
  })

  test('a card of seven steps still reads', async () => {
    const steps = Array.from({ length: 7 }, (_, n) => `Press ${n + 1}.`)
    answer = () => ok({ verdict: 'pass', reason: 'a person must do it', card: { ...written, steps }, missing: [] })
    await raise({})
    value(await screenErrands(deps))
    expect((await needs())[0]?.doThis.steps).toHaveLength(9)
  })

  test('a raiser field is kept and the rest filled', async () => {
    const errand = await raise({ minutes: 2 })
    value(await screenErrands(deps))
    expect((await row(errand.id))?.card).toMatchObject({ minutes: 2, from: { minutes: 'raiser', whyHim: 'screen' } })
  })

  test('passed by rule reaches him at once and gets the words from the errands loop, one call', async () => {
    const errand = await raise({
      summary: 'Unlock the work account',
      need: 'secret',
      cmd: 'sudo -S true',
      host: 'macbook',
    })
    value(await screenErrands(deps))
    expect(asked).toHaveLength(0)
    expect((await row(errand.id))?.reached_owner_at).not.toBeNull()
    expect((await needs())[0]).toMatchObject({ card: null, missing: expect.arrayContaining(['minutes', 'steps']) })
    expect(await errandsLoop()).toMatchObject({ cards: 1 })
    expect(asked[0]).toMatchObject({ want: 'words', issue: { title: 'ship the change' } })
    expect((await needs())[0]?.card).toMatchObject(written)
    await errandsLoop()
    expect(asked).toHaveLength(1)
  })

  test('for a work repo, the read token sees no card', async () => {
    await raise(given)
    value(await screenErrands(deps))
    const [item] = await needs(true)
    expect(item).toMatchObject({ redacted: true, card: null, missing: [] })
    expect(JSON.stringify(item)).not.toContain('fingerprint')
  })
})

describe('a request', () => {
  test('reaches him at once and is filled later, with a source that is no repo name', async () => {
    const errand = await request({ text: 'Plug the sensor in', source: 'agent:some-repo' })
    expect((await row(errand.id))?.reached_owner_at).not.toBeNull()
    await errandsLoop()
    expect(asked[0]).toMatchObject({ want: 'words', issue: { repo: 'some-repo', kind: 'request' } })
    expect((await row(errand.id))?.card).toMatchObject(written)
  })

  test("sends the raiser's card scrubbed and keeps the stored one as given", async () => {
    const secret = 'export API_TOKEN=abcd1234efgh5678ijkl'
    const errand = await request({ text: 'Plug the sensor in', step: [secret] })
    await errandsLoop()
    expect(JSON.stringify(asked[0])).not.toContain('abcd1234efgh5678ijkl')
    expect((await row(errand.id))?.card).toMatchObject({ steps: [secret] })
  })

  test('with the workflow away keeps its place, is tried three times and then left', async () => {
    answer = () => err(portError('unreadable', 'agw is away'))
    const errand = await request({ text: 'Plug the sensor in', minutes: 4 })
    for (let pass = 0; pass < 5; pass++) await errandsLoop()
    expect(asked).toHaveLength(3)
    expect(await row(errand.id)).toMatchObject({ card_tries: 3, card_asked_at: null, card: { minutes: 4 } })
    expect((await needs())[0]?.id).toBe(errand.id)
  })

  test('an answer without the card costs a try', async () => {
    answer = () => ok({ verdict: 'pass', reason: 'words only' })
    const errand = await request({ text: 'Plug the sensor in' })
    await errandsLoop()
    expect(await row(errand.id)).toMatchObject({ card_tries: 1, card: null })
  })
})
