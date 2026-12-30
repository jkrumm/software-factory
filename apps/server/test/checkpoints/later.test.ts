import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { YoursModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { fakeAgw } from '../support/agw.ts'
import { fileBlobStore } from '../../src/adapters/blobs/filesystem.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresDeskStore } from '../../src/adapters/postgres/desk-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import {
  askDecision,
  finishErrand,
  giveVerdict,
  raiseErrand,
  requestErrand,
  reviseArtifact,
  submitArtifact,
} from '../../src/app/checkpoints.ts'
import { awayParked } from '../../src/app/checkpoints-away.ts'
import { joinErrands } from '../../src/app/errand-join.ts'
import { screenErrands } from '../../src/app/checkpoints-errands.ts'
import { tryAnswerOpen } from '../../src/app/checkpoints-loop.ts'
import { type PageDeps, sendDuePages } from '../../src/app/checkpoints-pages.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { deskPass } from '../../src/app/loops/desk.ts'
import { type LaterDeps, type LaterInput, matterLater } from '../../src/app/matters-later.ts'
import type { CheckpointLoopDeps } from '../../src/app/checkpoints-loop.ts'
import type { ScreenState } from '../../src/domains/errands/desk.ts'
import type { PushPort } from '../../src/domains/errands/ports.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok, type Result } from '../../src/kernel/result.ts'
import { readNeeds } from '../../src/read/needs.ts'
import { laterMatters, readYours } from '../../src/read/yours.ts'

/** "Not now" over a real Postgres: a matter leaves his list until a time or the MacBook in use, and nothing pages him. */
let db: TestCluster
let blobDir: string
const clock: FixedClock = fixedClock('2026-03-02T12:00:00Z')
const HOUR = 3_600_000
const later = (hours: number): Date => new Date(clock.now().getTime() + hours * HOUR)
let deps: CheckpointLoopDeps & PageDeps & LaterDeps
let sent: string[]
let pushed: string[]
let screen: ScreenState

const push: PushPort = {
  push: async (errand) => {
    pushed.push(errand)
    return ok({ exit: 0 })
  },
  probe: async () => false,
  inUse: async () => screen,
}

beforeAll(async () => {
  db = await startMigratedCluster()
  blobDir = await mkdtemp('/tmp/factory-blobs-')
})
afterAll(async () => {
  await db.stop()
  await rm(blobDir, { recursive: true, force: true })
})

const uow = () =>
  postgresUnitOfWork(db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    checkpoints: postgresCheckpointStore(tx),
    errands: postgresErrandStore(tx),
    later: postgresLaterStore(tx),
    desk: postgresDeskStore(tx),
  }))

beforeEach(async () => {
  await resetMigrated(db.sql)
  clock.set(new Date('2026-03-02T12:00:00Z'))
  sent = []
  pushed = []
  screen = 'locked'
  deps = {
    uow: uow(),
    clock,
    ids: sequentialIds(),
    blobs: fileBlobStore(blobDir),
    consoleUrl: 'https://console.example.test',
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    agw: fakeAgw({ errandScreen: async () => ok({ verdict: 'pass', reason: 'a person must do it' }) }),
    recheckAfterMs: 0,
    notifier: {
      clear: async () => ok(undefined),
      send: async (page) => {
        sent.push(page.checkpoint)
        return ok(undefined)
      },
    },
    matters: async () => ok(laterMatters(await readNeeds(db.sql, clock.now()))),
  }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}
const record = async (issueId: IssueId, name: string, event: AnyIssueEvent) =>
  value(await recordIssueEvent(deps, { issueId, key: key('test', issueId, name), event }))

async function workingIssue(): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: {
        kind: 'filed',
        payload: { repo: 'example', title: 'the probe fails', kind: 'bug', origin: 'you', plan: 'example/build' },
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

/** An Errand of a new Issue that reached him. */
async function errand(summary: string, raw: Record<string, unknown> = {}): Promise<{ id: string; issue: IssueId }> {
  const issue = await workingIssue()
  const raised = value(
    await raiseErrand(deps, {
      issueId: issue,
      attempt: 1,
      raw: {
        need: 'hands',
        summary,
        ...(raw.cmd ? {} : { host: 'portal' }),
        tried: 'looked for a route: none',
        ...raw,
      },
    }),
  )
  value(await screenErrands(deps))
  if (!raised.errand) throw new Error('no Errand')
  return { id: raised.errand.id, issue }
}

const put = (input: Omit<LaterInput, 'by'>) => matterLater(deps, { by: 'owner', ...input })
const yours = async () => YoursModel.parse(await readYours(db.sql, await readNeeds(db.sql, clock.now()), undefined))
const ids = async () => (await yours()).matters.map((matter) => matter.id)
const notes = async (issue: IssueId): Promise<string[]> =>
  (
    await db.sql`SELECT payload->>'text' AS text FROM factory.issue_events
      WHERE issue_id = ${issue} AND kind = 'noted' AND result = 'applied' ORDER BY version`
  ).map((row: { text: string }) => row.text)
const waitOf = async (issue: IssueId) => (await db.sql`SELECT state, wait FROM factory.issues WHERE id = ${issue}`)[0]

test('a time takes the matter off the count and back at the time; its lead hears once and keeps waiting', async () => {
  const { id, issue } = await errand('Sign in to the portal')
  const waiting = await waitOf(issue)
  const until = later(48)
  expect(value(await put({ id, until, words: 'after the holiday' }))).toMatchObject({ ids: [id], told: [issue] })
  value(await put({ id, until, words: 'after the holiday' }))

  const off = await yours()
  expect(off.head).toMatchObject({ count: 0, minutes: 0, next: null, sentence: 'Nothing is yours' })
  expect(off.later).toMatchObject([{ id, until: until.toISOString(), sign: null, words: 'after the holiday' }])
  const heard = await notes(issue)
  expect(heard).toHaveLength(1)
  expect(heard[0]).toContain('He says: not before')
  expect(heard[0]).toContain('after the holiday')
  expect(await waitOf(issue)).toEqual(waiting)

  clock.advance(49 * HOUR)
  expect(await ids()).toEqual([id])
  expect((await yours()).later).toEqual([])
})

test('set again the latest holds, --now ends it, and nothing pages him while it rests', async () => {
  const { id, issue } = await errand('Sign in to the portal')
  value(await put({ id, until: later(2) }))
  value(await put({ id, until: later(30) }))
  expect(await notes(issue)).toHaveLength(2)
  clock.advance(3 * HOUR)
  value(await sendDuePages(deps))
  expect(sent).toEqual([])
  expect(await ids()).toEqual([])

  value(await put({ id, now: true }))
  expect(await ids()).toEqual([id])
  value(await sendDuePages(deps))
  expect(sent).toEqual([id])
})

test('at the MacBook: no dialog while it rests, and it is back once the MacBook is in use', async () => {
  const { id } = await errand('Unlock the 1Password vault', { need: 'secret', cmd: 'op signin' })
  value(await put({ id, sign: 'macbook' }))
  screen = 'idle'
  value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))
  expect(pushed).toEqual([])
  expect((await yours()).later).toMatchObject([{ id, sign: 'macbook', until: null }])

  // past the time its asker's own push has
  clock.advance(HOUR)
  screen = 'active'
  value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
  expect(await ids()).toEqual([id])
  // it is back on his list; its dialog waits for his Run
  expect(pushed).toEqual([])
})

test('a matter closed while it rests is in neither list, and an id that is nothing of his is refused', async () => {
  const { id } = await errand('Sign in to the portal')
  value(await put({ id, until: later(24) }))
  value(await finishErrand(deps, { errandId: id as never, outcome: 'done', note: 'signed in', by: 'owner' }))
  expect(await yours()).toMatchObject({ matters: [], later: [] })
  for (const gone of [id, 'errand_999', 'decision_999']) {
    expect(await put({ id: gone, until: later(1) })).toMatchObject({ ok: false, error: { kind: 'unknown_matter' } })
  }
})

test('a time that is gone is refused', async () => {
  const { id } = await errand('Sign in to the portal')
  expect(await put({ id, until: later(-1) })).toMatchObject({ ok: false, error: { kind: 'past' } })
})

test('an Errand that joins a resting one stays resting', async () => {
  const thing = { thing: 'device:printer' }
  const first = await errand('Restart the printer', thing)
  value(await put({ id: first.id, until: later(24) }))
  // a second Issue that asks for the same thing waits on the same Errand
  expect((await errand('The printer is stuck', thing)).id).toBe(first.id)
  expect(await yours()).toMatchObject({ matters: [], later: [{ ids: [first.id] }] })

  // and one stored beside it, as an older release or a request leaves it, is the same matter
  await db.sql`INSERT INTO factory.errands (id, key, summary, raised_at, reached_owner_at, source, need, thing)
    SELECT 'errand_900', 'key_900', 'Stuck again', raised_at + interval '1 minute', reached_owner_at, 'ask-human', need, thing
    FROM factory.errands WHERE id = ${first.id}`
  expect(await yours()).toMatchObject({ matters: [], later: [{ ids: [first.id, 'errand_900'] }] })
  value(await sendDuePages(deps))
  expect(sent).toEqual([])
})

test('a corrected request and a join keep resting, and the away letter names neither', async () => {
  const request = (command: string) =>
    requestErrand(deps, {
      raw: { source: 'agent', text: 'Renew the cache', command, key: 'cache', where: 'macbook' },
    })
  const first = value(await request('make cache')).errand.id
  value(await screenErrands(deps))
  value(await put({ id: first, until: later(24) }))
  const second = value(await request('make cache-again')).errand.id
  expect(second).not.toBe(first)
  value(await screenErrands(deps))
  expect(await yours()).toMatchObject({ matters: [], later: [{ id: second }] })
  expect(value(await awayParked(deps)).errands).toEqual([])

  const other = await errand('Sign in to the portal')
  const rested = await errand('Read the letter from the bank')
  value(await put({ id: rested.id, until: later(24) }))
  value(await joinErrands(deps, { errandId: rested.id as never, into: other.id as never, by: 'owner' }))
  expect(await ids()).toEqual([])
})

test('a joiner stays resting after the Errand he put off closes, with no pass between', async () => {
  const thing = { thing: 'device:printer' }
  const first = await errand('Restart the printer', thing)
  value(await put({ id: first.id, until: later(24) }))
  await db.sql`INSERT INTO factory.errands (id, key, summary, raised_at, reached_owner_at, source, need, thing)
    SELECT 'errand_900', 'key_900', 'Stuck again', raised_at + interval '1 minute', reached_owner_at, 'ask-human', need, thing
    FROM factory.errands WHERE id = ${first.id}`
  clock.advance(HOUR)
  value(await finishErrand(deps, { errandId: first.id as never, outcome: 'done', note: 'restarted', by: 'owner' }))
  expect(await yours()).toMatchObject({ matters: [], later: [{ id: 'errand_900' }] })
  // one raised after it closed was never one matter with it
  await db.sql`UPDATE factory.errands SET raised_at = ${later(1)} WHERE id = 'errand_900'`
  expect(await yours()).toMatchObject({ matters: [{ id: 'errand_900' }], later: [] })
})

test('a revision after his verdict is his again, whatever he put off before', async () => {
  const issue = await workingIssue()
  const submitted = value(
    await submitArtifact(deps, {
      issueId: issue,
      attempt: 1,
      raw: { kind: 'concept', title: 'The queue concept', content: '# Queue\n\nOne queue.' },
    }),
  )
  const id = submitted.artifact.id
  value(await put({ id, until: later(72) }))
  value(await giveVerdict(deps, { artifactId: id, verdict: 'changes', note: 'two queues', revision: 1, by: 'owner' }))
  value(await reviseArtifact(deps, { artifactId: id, attempt: 1, content: '# Queue\n\nTwo queues.', note: null }))
  expect(await yours()).toMatchObject({ matters: [{ id }], later: [] })
})

test('a default due before the matter is back is said, one due after it is not', async () => {
  const issue = await workingIssue()
  const asked = value(
    await askDecision(deps, {
      issueId: issue,
      attempt: 1,
      // held: a direction question that can be taken back is otherwise answered at once, with no default to wait out
      hold: 'this test waits for the default',
      form: {
        class: 'direction',
        whyYours: 'What the server logs is what its users can ask support about.',
        question: 'Which logging library should the server use?',
        recommendation: 'pino',
        checked: 'Read the package sizes.',
        options: [
          { label: 'pino', leadsTo: 'JSON lines on stdout', reversible: true, cost: 'one dependency' },
          { label: 'winston', leadsTo: 'transports to files', reversible: true, cost: 'heavier' },
        ],
        noAnswer: { consequence: 'The lead logs with pino.', default: 'pino', waitMinutes: 120 },
      },
    }),
  )
  value(await tryAnswerOpen(deps))
  const id = asked.decision?.id ?? ''

  const before = value(await put({ id, until: later(48) }))
  expect(before.notice).toMatch(/^I take "pino" on Monday at \d\d:\d\d, as said\. Answer before to change it\.$/)
  expect(value(await put({ id, until: later(1) })).notice).toBeNull()
  expect(value(await put({ id, sign: 'macbook' })).notice).toContain('I take "pino"')
})
