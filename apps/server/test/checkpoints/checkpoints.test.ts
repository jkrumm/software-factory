import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import {
  type AccountsView,
  type ErrandScreenAnswer,
  type ErrandScreenRequest,
  srcHash,
  dayWords,
} from '@software-factory/contract'
import { createApp } from '../../src/api/app.ts'
import { checkpointUses } from '../../src/app/checkpoints-uses.ts'
import { resetErrandsPass } from '../../src/app/reset-errands.ts'
import { healthOf } from '../../src/read/health.ts'
import { fileBlobStore } from '../../src/adapters/blobs/filesystem.ts'
import { filePictureCopies } from '../../src/adapters/blobs/picture-copies.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresCollectionStore } from '../../src/adapters/postgres/collection-store.ts'
import { summaryOf } from '../../src/api/checkpoints.ts'
import { collectionView } from '../../src/api/collections.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import {
  annotateArtifact,
  deleteAnnotation,
  editAnnotation,
  replyAnnotation,
  answerDecision,
  askDecision,
  formDigest,
  finishErrand,
  turnBackErrand,
  giveVerdict,
  listArtifacts,
  raiseErrand,
  reviseArtifact,
  showArtifact,
  showDecision,
  showPicture,
  submitArtifact,
  takeDefault,
  requestErrand,
  showErrand,
} from '../../src/app/checkpoints.ts'
import { artifactChanges } from '../../src/app/checkpoints-changes.ts'
import { placesPass } from '../../src/app/checkpoints-places.ts'
import { joinErrands } from '../../src/app/errand-join.ts'
import { returnErrand } from '../../src/app/errand-return.ts'
import { readHandedBack } from '../../src/read/errand-handed-back.ts'
import { sittingPage } from '../../src/domains/checkpoints/page.ts'
import { lookAtCheckpoints, type PageDeps, sendDuePages } from '../../src/app/checkpoints-pages.ts'
import { recheckOpen } from '../../src/app/checkpoints-recheck.ts'
import { lookAtReview, recheckReviews } from '../../src/app/checkpoints-reviews.ts'
import { closeLeftErrand, resolveErrand, screenErrands, turnBackRunItself } from '../../src/app/checkpoints-errands.ts'
import { routeSpecs } from '../../src/app/checkpoints-specs.ts'
import { type CheckpointLoopDeps, tryAnswer, tryAnswerOpen } from '../../src/app/checkpoints-loop.ts'
import { readArtifact } from '../../src/app/artifact-new.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { readNeeds } from '../../src/read/needs.ts'
import { readSince } from '../../src/read/since.ts'
import type { ArtifactId } from '../../src/domains/checkpoints/artifact.ts'
import { type DecisionId, yoursSay } from '../../src/domains/checkpoints/decision.ts'
import { ERRAND_SCREEN_BACKOFF_MS, type ErrandId } from '../../src/domains/errands/errand.ts'
import { KEYED_SETTLE_MS } from '../../src/domains/errands/request.ts'
import type { Notifier } from '../../src/domains/checkpoints/ports.ts'
import type { AgwPort } from '../../src/kernel/agw.ts'
import { fakeAgw, type Handler } from '../support/agw.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'

let db: TestCluster
let blobDir: string

beforeAll(async () => {
  db = await startMigratedCluster()
  blobDir = await mkdtemp('/tmp/factory-blobs-')
})

afterAll(async () => {
  await db.stop()
  await rm(blobDir, { recursive: true, force: true })
})

const clock: FixedClock = fixedClock('2026-03-01T12:00:00Z')
let deps: CheckpointLoopDeps & PageDeps
/** every workflow the port was asked, in order */
let agwCalls: string[]
let screenCalls: { errand: string; key: string }[]
let screenShown: ErrandScreenRequest['errand'][]
let screenAnswer: () => Result<ErrandScreenAnswer>
let sent: string[]
let sendResult: () => Result<void>
let cleared: string[]
let clearResult: () => Result<void>

let errandScreen: Handler<'errandScreen'> = (request, key) => {
  // The port is never called inside a transaction.
  expect(deps.uow.inTransaction()).toBe(false)
  screenCalls.push({ errand: request.errand.id, key })
  screenShown.push(request.errand)
  return Promise.resolve(screenAnswer())
}
const recorded = (port: AgwPort): AgwPort => ({
  run: (name, request, key) => {
    agwCalls.push(name)
    return port.run(name, request, key)
  },
})
const notifier: Notifier = {
  clear: (sequence) => {
    expect(deps.uow.inTransaction()).toBe(false)
    const result = clearResult()
    if (result.ok) cleared.push(sequence)
    return Promise.resolve(result)
  },
  send: (page) => {
    // The port is never called inside a transaction.
    expect(deps.uow.inTransaction()).toBe(false)
    const result = sendResult()
    if (result.ok) sent.push(page.key)
    return Promise.resolve(result)
  },
}

beforeEach(async () => {
  await resetMigrated(db.sql)
  clock.set(new Date('2026-03-01T12:00:00Z'))
  agwCalls = []
  screenCalls = []
  screenShown = []
  screenAnswer = () => ok({ verdict: 'pass', reason: 'a person must approve it' })
  sent = []
  sendResult = () => ok(undefined)
  cleared = []
  clearResult = () => ok(undefined)
  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    checkpoints: postgresCheckpointStore(tx),
    errands: postgresErrandStore(tx),
    later: postgresLaterStore(tx),
  }))
  deps = {
    uow,
    clock,
    ids: sequentialIds(),
    blobs: fileBlobStore(blobDir),
    consoleUrl: 'https://console.example.test',
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    agw: recorded(fakeAgw({ errandScreen: (request, key) => errandScreen(request, key) })),
    recheckAfterMs: 0,
    notifier,
  }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}
const errorOf = <T, E>(result: Result<T, E>): E => {
  if (result.ok) throw new Error(`expected an error, got ${JSON.stringify(result.value)}`)
  return result.error
}

const record = async (issueId: IssueId, name: string, event: AnyIssueEvent) =>
  value(await recordIssueEvent(deps, { issueId, key: key('test', issueId, name), event }))

/** An Issue with a lead working: attempt 1. */
async function workingIssue(
  repo = 'example',
  extra: { checkpoint?: 'spec' | 'gate'; kind?: 'incident' } = {},
): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: {
        kind: 'filed',
        // of a plan being built, so its Errand pages
        payload: { repo, title: 'the probe fails', kind: 'bug', origin: 'you', plan: 'example/build', ...extra },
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

/** A Spec that waits and is no gate: a Replan whose block changes a plan row (it is settled once the path pass runs). */
const REPLAN_SPEC = {
  kind: 'spec',
  title: 'The queue spec',
  content:
    '# Queue\n\n## Build\n\nIt.\n\n## Decided\n\nIt: why.\n\n```replan\n{"plan":["queue"],"edges":{"add":[],"remove":[]},"cancel":[]}\n```\n',
}

/** A working Issue that is a project's Replan. */
async function replanIssue(extra: { checkpoint?: 'spec' | 'gate' } = {}): Promise<IssueId> {
  const id = await workingIssue('example', extra)
  await db.sql`INSERT INTO factory.replans (issue_id, project, trigger, created_at)
    VALUES (${id}, 'example', 'stalled', ${clock.now()})`
  return id
}

/** FORM is a direction question with a reversible recommendation: held, so it waits; `decision-change.test.ts` covers the rest. */
const HELD = 'this test answers it itself'

const FORM = {
  class: 'direction',
  whyYours: 'What the server logs is what its users can ask support about.',
  question: 'Which logging library should the server use?',
  recommendation: 'pino',
  checked: 'Read the package sizes.',
  options: [
    { label: 'pino', leadsTo: 'JSON lines on stdout', reversible: true, cost: 'one dependency' },
    { label: 'winston', leadsTo: 'transports to files', reversible: true, cost: 'heavier' },
    { label: 'wipe the table', leadsTo: 'no log table', reversible: false, cost: 'the rows are gone' },
  ],
  noAnswer: { consequence: 'The lead logs with console.' },
}

/** An ask that was the owner's: it raised a Decision. */
const raised = (result: Awaited<ReturnType<typeof askDecision>>) => {
  const asked = value(result)
  if (asked.decision === null) throw new Error(`expected a Decision, got: ${asked.say}`)
  return asked
}

const ask = async (issueId: IssueId, patch: Record<string, unknown> = {}) =>
  raised(await askDecision(deps, { issueId, attempt: 1, hold: HELD, form: { ...FORM, ...patch } }))

const rows = async (table: string): Promise<number> => {
  const [row] = await db.sql.unsafe(`SELECT count(*)::int AS n FROM factory.${table}`)
  return (row as { n: number }).n
}

const showAnnotations = async (artifactId: ArtifactId) =>
  value(await showArtifact(deps, { artifactId, revision: null })).annotations.map((a) => a.annotation)

const eventsOf = async (issueId: IssueId): Promise<string[]> =>
  (
    await db.sql`SELECT kind FROM factory.issue_events WHERE issue_id = ${issueId} AND result = 'applied' ORDER BY version`
  ).map((r: { kind: string }) => r.kind)

const effectsOf = async (issueId: IssueId, kind: string): Promise<number> => {
  const [row] =
    await db.sql`SELECT count(*)::int AS n FROM factory.issue_effects WHERE issue_id = ${issueId} AND kind = ${kind}`
  return (row as { n: number }).n
}

const linePages = () => deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.pages(10)))

describe('asking', () => {
  test('a Decision makes the Issue wait for it, and is an artifact with its form as revision 1', async () => {
    const issueId = await workingIssue()
    const asked = await ask(issueId)
    expect(asked).toMatchObject({
      result: 'applied',
      issue: { state: 'waiting', waitReason: 'decision' },
      decision: { form: { recommendation: 'pino' }, answer: null, steps: [] },
    })
    const artifact = value(
      await showArtifact(deps, { artifactId: asked.decision.id as unknown as ArtifactId, revision: null }),
    )
    expect(artifact.artifact.kind).toBe('decision')
    expect(artifact.content).toContain('**wipe the table** (not reversible)')
  })

  test('a form missing a field is refused with the field named, and nothing is stored', async () => {
    const issueId = await workingIssue()
    const { recommendation: _gone, ...without } = FORM
    const error = errorOf(await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: without }))
    expect(error).toMatchObject({ kind: 'missing_field', fields: ['recommendation'] })
    expect(error.kind === 'missing_field' && error.detail).toContain('Nothing was raised: ask again with every field')
    expect(await rows('decisions')).toBe(0)
    expect(await eventsOf(issueId)).toEqual(['filed', 'settled', 'admitted', 'lead_started'])
  })

  test('a view is stored as a view, and a revision of it is checked as one', async () => {
    const issueId = await workingIssue()
    const view = (title: string) =>
      JSON.stringify({ version: 1, title, blocks: [{ block: 'Text', text: 'Written by hand.' }] })
    const stored = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: { kind: 'report', title: 'A view', contentFormat: 'view', content: view('one') },
      }),
    ).artifact
    expect(stored.format).toBe('view')
    const refused = await reviseArtifact(deps, {
      artifactId: stored.id,
      attempt: null,
      content: '{"version":1,"title":"two","blocks":[{"block":"Pie"}]}',
      note: null,
    })
    expect(!refused.ok && refused.error).toMatchObject({ kind: 'invalid' })
    expect(!refused.ok && refused.error.kind === 'invalid' && refused.error.detail).toContain('blocks.0.block')
    value(await reviseArtifact(deps, { artifactId: stored.id, attempt: null, content: view('two'), note: null }))
  })

  test('a hand-over and each revision keep their own writer and time', async () => {
    const issueId = await workingIssue()
    const filer = { session: 'session-a', folder: 'app' }
    const { artifact } = value(
      await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'report', title: 'W', content: 'one' }, filer }),
    )
    clock.set(new Date('2026-03-01T14:00:00Z'))
    value(await reviseArtifact(deps, { artifactId: artifact.id, attempt: null, content: 'two', note: null }))
    const { revisions } = value(await showArtifact(deps, { artifactId: artifact.id, revision: null }))
    expect(revisions.map((r) => [r.filer, r.createdAt.toISOString()])).toEqual([
      [filer, '2026-03-01T12:00:00.000Z'],
      [null, '2026-03-01T14:00:00.000Z'],
    ])
  })

  test('a Decision names a Spec of its own Issue, and its pictures must be ones that Spec holds', async () => {
    const issueId = await workingIssue()
    const other = await workingIssue()
    const image = 'https://img.example.com/a.png'
    const spec = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: {
          kind: 'spec',
          title: 'Panel',
          content: `## Build\n\n![a](${image})\n\n## Decided\n\nIt stays closed.\n`,
        },
      }),
    )
    const pictures = (src: string) => ({
      kind: 'pictures',
      pictures: FORM.options.map((option) => ({ option: option.label, image: src })),
    })
    expect(
      errorOf(
        await askDecision(deps, {
          issueId: other,
          attempt: 1,
          hold: 'held',
          form: { ...FORM, artifact: spec.artifact.id },
        }),
      ),
    ).toMatchObject({ kind: 'invalid' })
    expect(
      errorOf(
        await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: { ...FORM, artifact: 'artifact_none' } }),
      ),
    ).toMatchObject({ kind: 'not_found' })
    const absent = errorOf(
      await askDecision(deps, {
        issueId,
        attempt: 1,
        hold: 'held',
        form: { ...FORM, artifact: spec.artifact.id, exhibit: pictures('https://img.example.com/other.png') },
      }),
    )
    expect(absent.kind === 'invalid' && absent.detail).toContain('is not in the latest revision')
    expect(await rows('decisions')).toBe(0)
    const asked = raised(
      await askDecision(deps, {
        issueId,
        attempt: 1,
        hold: 'held',
        form: { ...FORM, artifact: spec.artifact.id, exhibit: pictures(image) },
      }),
    )
    expect(asked.decision.form).toMatchObject({ artifact: spec.artifact.id, exhibit: { kind: 'pictures' } })
  })

  test('a lead Decision whose recommended default is to keep waiting is refused with the Errand hint, nothing stored', async () => {
    const issueId = await workingIssue()
    const waiting = {
      ...FORM,
      question: 'PR #102 is green but needs an approving review: wait or merge around it?',
      recommendation: 'Keep waiting',
      options: [
        { label: 'Keep waiting', leadsTo: 'nothing', reversible: true, cost: 'nothing moves until someone approves' },
        { label: 'Merge around it', leadsTo: 'a merge', reversible: false, cost: 'bypasses the review rule' },
      ],
      noAnswer: { consequence: 'The PR stays open', default: 'Keep waiting', waitMinutes: 60 },
    }
    const error = errorOf(await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: waiting }))
    expect(error).toMatchObject({ kind: 'invalid' })
    expect(error.kind === 'invalid' && error.detail).toContain('factory errand raise')
    expect(await rows('decisions')).toBe(0)
    expect(await eventsOf(issueId)).toEqual(['filed', 'settled', 'admitted', 'lead_started'])
  })

  test('the same ask again is the same Decision: one row, one asked event', async () => {
    const issueId = await workingIssue()
    const first = await ask(issueId)
    const again = await ask(issueId)
    expect(again).toMatchObject({ result: 'replayed', decision: { id: first.decision.id } })
    expect(await rows('decisions')).toBe(1)
    expect((await eventsOf(issueId)).filter((kind) => kind === 'asked')).toHaveLength(1)
  })

  test('an Issue that is not working refuses the ask, and nothing is stored', async () => {
    const issueId = await workingIssue()
    await record(issueId, 'stalled', {
      kind: 'stalled',
      payload: { attempt: 1, cause: 'blocked', detail: 'the API is down' },
      actor: 'lead',
    })
    const error = errorOf(await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: FORM }))
    expect(error.kind).toBe('machine_refused')
    expect(await rows('decisions')).toBe(0)
  })

  test('an Issue that does not exist is unknown', async () => {
    expect(errorOf(await askDecision(deps, { issueId: 'issue_99' as IssueId, attempt: 1, form: FORM }))).toMatchObject({
      kind: 'unknown_issue',
    })
  })
})

describe('whose question it is', () => {
  test.each([
    ['no class', undefined],
    ['own_surface', 'own_surface'],
    ['owner_fact', 'owner_fact'],
    ['look', 'look'],
  ])(
    "an ask with %s is the lead's: it answers yours, stores nothing and records no asked event",
    async (_, claimed) => {
      const issueId = await workingIssue()
      const asked = value(
        await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: { ...FORM, class: claimed } }),
      )
      expect(asked).toEqual({ decision: null, yours: true, say: expect.stringContaining('Decided: <choice>') })
      // a retired class reads as no class: the same words for all three
      expect(asked.decision === null && asked.say).toBe(yoursSay({}) as string)
      expect(await rows('decisions')).toBe(0)
      expect(await eventsOf(issueId)).toEqual(['filed', 'settled', 'admitted', 'lead_started'])
    },
  )

  test('an ask with no class while a Decision is open leaves it as it was and says it still holds the Issue', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    const asked = value(
      await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: { ...FORM, class: undefined } }),
    )
    expect(asked).toMatchObject({ yours: true, say: expect.stringContaining(`${decision.id} is still open`) })
    expect(value(await showDecision(deps, decision.id))).toMatchObject({ answer: null, form: decision.form })
    expect((await eventsOf(issueId)).filter((kind) => kind === 'asked')).toHaveLength(1)
  })

  test("a bare question with no form at all is the lead's too: no field is asked of it", async () => {
    const issueId = await workingIssue()
    expect(
      value(await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: { question: 'Which one?' } })),
    ).toMatchObject({
      yours: true,
    })
    expect(await rows('decisions')).toBe(0)
  })

  test("a word that is no class is refused, so a mistyped one never reads as the lead's", async () => {
    const issueId = await workingIssue()
    const error = errorOf(
      await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: { ...FORM, class: 'spnd' } }),
    )
    expect(error).toMatchObject({ kind: 'missing_field', detail: expect.stringContaining('"spnd" is none') })
    expect(await rows('decisions')).toBe(0)
  })

  test.each(['spend', 'direction', 'irreversible', 'people', 'security'])(
    'an ask in the class %s with no default goes straight to the owner: paged, and it waits',
    async (claimed) => {
      const issueId = await workingIssue()
      const { decision } = await ask(issueId, { class: claimed })
      expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'open', settledBy: null })
      expect(value(await showDecision(deps, decision.id)).steps.map((s) => [s.step, s.outcome])).toEqual([
        ['owner', 'open'],
      ])
      expect(await rows('checkpoint_pages')).toBe(1)
      expect((await readNeeds(db.sql, clock.now())).items.map((item) => item.id)).toEqual([decision.id])
      expect(screenCalls).toEqual([])
    },
  )

  test('a wait over a day is read as a day', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId, {
      noAnswer: { consequence: 'Console logging.', default: 'pino', waitMinutes: 10_080 },
    })
    expect(decision.form.noAnswer.waitMinutes).toBe(1440)
  })
})

describe('a call', () => {
  test('the same call twice is one Decision', async () => {
    const issueId = await workingIssue()
    const first = raised(await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: FORM, call: 'a-1' }))
    const again = value(await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: FORM, call: 'a-1' }))
    expect(again).toMatchObject({ result: 'replayed', decision: { id: first.decision.id } })
    expect(await rows('decisions')).toBe(1)
  })
})

describe('amending', () => {
  const AMENDED = { question: 'Which logger, pino or winston, should the server use?', recommendation: 'winston' }

  test('a second Decision on an open question amends it: one Decision, the form replaced, revision 2, answered afresh', async () => {
    const issueId = await workingIssue()
    const first = await ask(issueId)
    value(await tryAnswer(deps, first.decision.id))
    expect(await rows('checkpoint_pages')).toBe(1)

    const amended = await ask(issueId, AMENDED)
    expect(amended).toMatchObject({
      result: 'amended',
      decision: {
        id: first.decision.id,
        askedAt: first.decision.askedAt,
        form: { recommendation: 'winston' },
        steps: [],
      },
    })
    expect(await rows('decisions')).toBe(1)
    expect((await eventsOf(issueId)).filter((kind) => kind === 'asked')).toHaveLength(1)
    const artifact = value(
      await showArtifact(deps, { artifactId: first.decision.id as unknown as ArtifactId, revision: null }),
    )
    expect(artifact.revisions.map((r) => [r.n, r.note])).toEqual([
      [1, null],
      [2, 'amended'],
    ])
    expect(artifact.content).toContain('winston')
    const [page] = await db.sql`SELECT cancelled_at FROM factory.checkpoint_pages`
    expect(page?.cancelled_at).not.toBeNull()
    expect((await readNeeds(db.sql, clock.now())).items).toEqual([])

    value(await tryAnswer(deps, first.decision.id))
    const [revived] = await db.sql`SELECT cancelled_at, body FROM factory.checkpoint_pages`
    expect(revived?.cancelled_at).toBeNull()
    expect(revived?.body).toContain('winston')

    expect(await ask(issueId, AMENDED)).toMatchObject({ result: 'replayed', decision: { id: first.decision.id } })
    expect(await ask(issueId)).toMatchObject({ result: 'amended', decision: { form: { recommendation: 'pino' } } })
    expect(await rows('decisions')).toBe(1)
  })

  test('once the first is answered a new ask is a new Decision', async () => {
    const issueId = await workingIssue()
    const first = await ask(issueId)
    value(await answerDecision(deps, { decisionId: first.decision.id, answer: 'pino' }))
    const second = await ask(issueId, AMENDED)
    expect(second).toMatchObject({ result: 'applied' })
    expect(second.decision.id).not.toBe(first.decision.id)
    expect(await rows('decisions')).toBe(2)
  })
})

describe('settling, in turn', () => {
  test('a classed ask with a default a revert undoes is in Needs, plans no page, and takes its default after its minutes', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId, {
      noAnswer: { consequence: 'Console logging.', default: 'pino', waitMinutes: 30 },
    })
    expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'open' })
    expect(await rows('checkpoint_pages')).toBe(0)
    const needs = await readNeeds(db.sql, clock.now())
    expect(needs.items.map((item) => [item.kind, item.id, item.judge])).toEqual([['decision', decision.id, null]])

    clock.advance(29 * 60_000)
    expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'open' })
    clock.advance(60_000)
    expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'answered', settledBy: 'default' })
    const shown = value(await showDecision(deps, decision.id))
    expect(shown.steps.map((s) => [s.step, s.outcome])).toEqual([['default', 'answered']])
    expect(await rows('checkpoint_pages')).toBe(0)
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
    expect(agwCalls).toEqual([])
  })

  test('a Decision whose default is still running down its wait is in Needs before any pass, with its time, and leaves with it', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId, {
      noAnswer: { consequence: 'Console logging.', default: 'pino', waitMinutes: 30 },
    })
    const needs = await readNeeds(db.sql, clock.now())
    expect(needs.items.map((item) => [item.kind, item.id])).toEqual([['decision', decision.id]])
    expect(needs.items[0]?.defaultAt).toBe(new Date(clock.now().getTime() + 30 * 60_000).toISOString())
    expect(await rows('checkpoint_pages')).toBe(0)

    clock.advance(30 * 60_000)
    value(await tryAnswer(deps, decision.id))
    expect((await readNeeds(db.sql, clock.now())).items).toEqual([])
  })

  test('the owner is reached when nothing else settles it: paged once, however often the pass runs', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    for (let i = 0; i < 3; i++) value(await tryAnswer(deps, decision.id))
    expect(agwCalls).toEqual([])
    expect(await rows('checkpoint_pages')).toBe(1)
    expect(value(await sendDuePages(deps)).sent).toHaveLength(1)
    expect(value(await sendDuePages(deps)).sent).toHaveLength(0)
    expect(sent).toHaveLength(1)

    const answered = value(await answerDecision(deps, { decisionId: decision.id, answer: 'winston' }))
    expect(answered).toMatchObject({ decision: { settledBy: 'owner', answer: 'winston' }, issue: { state: 'working' } })
    expect(await eventsOf(issueId)).toEqual(['filed', 'settled', 'admitted', 'lead_started', 'asked', 'answered'])
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
  })

  test('two answerers at once: one answer, and the other sees it', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId, {
      noAnswer: { consequence: 'Console logging.', default: 'pino', waitMinutes: 1 },
    })
    clock.advance(60_000)
    const [a, b] = await Promise.all([
      tryAnswer(deps, decision.id),
      answerDecision(deps, { decisionId: decision.id, answer: 'winston' }),
    ])
    expect([a.ok, b.ok].filter(Boolean).length).toBeGreaterThanOrEqual(1)
    expect(await eventsOf(issueId)).toContain('answered')
    expect((await eventsOf(issueId)).filter((kind) => kind === 'answered')).toHaveLength(1)
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
    const again = await answerDecision(deps, { decisionId: decision.id, answer: 'pino' })
    expect(errorOf(again)).toMatchObject({ kind: 'already_answered' })
  })

  describe('the lead takes its own default', () => {
    const withDefault = { noAnswer: { consequence: 'Console logging.', default: 'pino', waitMinutes: 1440 } }

    test('the Decision is answered as the default, the Issue works again and ship is taken', async () => {
      const issueId = await workingIssue()
      const { decision } = await ask(issueId, withDefault)
      const shipped: AnyIssueEvent = { kind: 'shipped', payload: { attempt: 1 }, actor: 'lead' }
      const early = value(
        await recordIssueEvent(deps, { issueId, key: key('test', issueId, 'ship-early'), event: shipped }),
      )
      expect(early.result).toBe('refused')

      const taken = value(await takeDefault(deps, { decisionId: decision.id, attempt: 1 }))
      expect(taken).toMatchObject({
        decision: {
          settledBy: 'default',
          answer: 'pino',
          source: expect.stringContaining('the lead took the default'),
        },
        issue: { state: 'working' },
      })
      expect(value(await showDecision(deps, decision.id)).steps.map((s) => [s.step, s.outcome])).toContainEqual([
        'default',
        'answered',
      ])
      expect(await eventsOf(issueId)).toEqual([
        'filed',
        'settled',
        'admitted',
        'lead_started',
        'asked',
        'noted',
        'answered',
      ])
      expect(await effectsOf(issueId, 'note_lead')).toBe(1)

      const after = value(await recordIssueEvent(deps, { issueId, key: key('test', issueId, 'ship'), event: shipped }))
      expect(after.issue.state).toBe('watching')
      // the pass finds nothing left to settle
      expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'answered', settledBy: 'default' })
      expect(agwCalls).toEqual([])
    })

    test('a second call is already_answered, and no event is added', async () => {
      const issueId = await workingIssue()
      const { decision } = await ask(issueId, withDefault)
      value(await takeDefault(deps, { decisionId: decision.id, attempt: 1 }))
      expect(errorOf(await takeDefault(deps, { decisionId: decision.id, attempt: 1 }))).toMatchObject({
        kind: 'already_answered',
        by: 'default',
      })
      expect((await eventsOf(issueId)).filter((kind) => kind === 'answered')).toHaveLength(1)
    })

    test('a Decision with no default, of another attempt or raised by the steward is refused', async () => {
      const issueId = await workingIssue()
      const bare = await ask(issueId)
      expect(errorOf(await takeDefault(deps, { decisionId: bare.decision.id, attempt: 1 }))).toMatchObject({
        kind: 'invalid',
        detail: expect.stringContaining('names no default'),
      })
      const other = await ask(issueId, { ...withDefault, question: 'Which formatter?' })
      expect(errorOf(await takeDefault(deps, { decisionId: other.decision.id, attempt: 2 }))).toMatchObject({
        kind: 'invalid',
        detail: expect.stringContaining('attempt 1'),
      })
      expect(errorOf(await takeDefault(deps, { decisionId: 'decision_none' as DecisionId, attempt: 1 }))).toMatchObject(
        {
          kind: 'not_found',
        },
      )
      expect(await eventsOf(issueId)).not.toContain('answered')
    })
  })

  test('a Decision whose Issue was cancelled is withdrawn without calling anyone', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    await record(issueId, 'cancel', { kind: 'cancelled', payload: { reason: 'dropped by the owner' }, actor: 'owner' })
    expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'withdrawn' })
    expect(agwCalls).toEqual([])
    expect(await rows('checkpoint_pages')).toBe(0)
    expect(value(await answerDecision(deps, { decisionId: decision.id, answer: 'pino' }))).toMatchObject({
      decision: { answer: null, withdrawnReason: expect.stringContaining('no longer waits') },
      issue: null,
    })
    expect(value(await showDecision(deps, decision.id)).withdrawnReason).toContain('no longer waits')
  })

  test('a pass over the open Decisions settles each, oldest first', async () => {
    const one = await workingIssue()
    const two = await workingIssue()
    const withDefault = { noAnswer: { consequence: 'Console logging.', default: 'pino', waitMinutes: 1 } }
    await ask(one, withDefault)
    clock.advance(1000)
    await ask(two, withDefault)
    clock.advance(60_000)
    const settled = value(await tryAnswerOpen(deps))
    expect(settled.map((s) => s.settledBy)).toEqual(['default', 'default'])
    expect(value(await tryAnswerOpen(deps))).toEqual([])
  })
})

describe('artifacts', () => {
  test('the read token reads the content of a Report outside the work repos by id; a work repo’s, a Decision and an unbound server answer as an unknown id', async () => {
    const TOKENS = { owner: 'owner-token-0123456789', read: 'read-token-0123456789' }
    const appOf = (openProjects?: () => Promise<{ name: string; repo: string }[]>) =>
      createApp({
        tokens: TOKENS,
        health: {
          read: async () => healthOf({ version: 'test', databaseFailure: null, tickAt: null, queueMovedAt: null }),
        },
        checkpoints: checkpointUses(deps),
        ...(openProjects ? { openProjects } : {}),
        log: () => {},
      })
    const app = appOf(async () => [{ name: 'example', repo: 'example' }])
    const call = (server: ReturnType<typeof appOf>, id: string, token: string) =>
      server.handle(
        new Request(`http://localhost/v1/artifacts/${id}`, { headers: { authorization: `Bearer ${token}` } }),
      )
    const open = await workingIssue('example')
    const hidden = await workingIssue('hidden')
    const report = (issueId: IssueId, title: string) =>
      submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'report', title, content: `# ${title}` } })
    const shown = value(await report(open, 'Open report')).artifact
    const secret = value(await report(hidden, 'Hidden report')).artifact
    const { decision } = await ask(open)
    value(
      await annotateArtifact(deps, {
        artifactId: shown.id,
        revision: null,
        author: 'owner',
        raw: { quote: 'Open report', comment: 'why?' },
      }),
    )

    const read = await call(app, shown.id, TOKENS.read)
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({
      content: '# Open report',
      annotations: [],
      unanchored: [],
      verdicts: [],
    })
    const owner = (await (await call(app, shown.id, TOKENS.owner)).json()) as { annotations: unknown[] }
    expect(owner.annotations).toHaveLength(1)

    const refused = await call(app, secret.id, TOKENS.read)
    const none = 'artifact_00000000-0000-7000-8000-000000000000'
    const unknown = await call(app, none, TOKENS.read)
    expect(refused.status).toBe(404)
    // the same answer an unknown id gets, the id aside
    expect(await refused.json()).toEqual({ code: 'not_found', error: `no artifact ${secret.id}` })
    expect(await unknown.json()).toEqual({ code: 'not_found', error: `no artifact ${none}` })
    expect((await call(app, secret.id, TOKENS.owner)).status).toBe(200)
    // a revision it has not got does not tell the read token that a work repo's artifact exists
    const noRevision = await app.handle(
      new Request(`http://localhost/v1/artifacts/${secret.id}?revision=99`, {
        headers: { authorization: `Bearer ${TOKENS.read}` },
      }),
    )
    expect(noRevision.status).toBe(404)
    expect((await call(app, decision.id, TOKENS.read)).status).toBe(404)
    expect((await call(appOf(), shown.id, TOKENS.read)).status).toBe(404)
    // a Decision's document has its changes too, under its own id, by the same rule of who sees it
    expect((await call(app, `${decision.id}/changes`, TOKENS.owner)).status).toBe(200)
    expect((await call(app, `${decision.id}/changes`, TOKENS.read)).status).toBe(404)
  })

  test('the list finds one view by format and title however many newer artifacts there are, and leaves a retired one out', async () => {
    const stores = postgresUnitOfWork(db.sql, (tx) => ({ checkpoints: postgresCheckpointStore(tx) }))
    const file = (id: ArtifactId, title: string, format: 'view' | 'markdown', at: string) =>
      stores.run(async ({ checkpoints }) => {
        await checkpoints.insertArtifact({
          id,
          key: key('artifact-new', id),
          issueId: null,
          repo: 'example',
          kind: 'report',
          title,
          format,
          author: 'factory',
          createdAt: new Date(at),
        })
        return ok(undefined)
      })
    const view = deps.ids.next('artifact')
    const retired = deps.ids.next('artifact')
    await file(retired, 'Where we stand', 'view', '2026-03-01T09:00:00Z')
    await file(view, 'Where we stand', 'view', '2026-03-01T10:00:00Z')
    await file(deps.ids.next('artifact'), 'Where we stand', 'markdown', '2026-03-01T11:00:00Z')
    for (let n = 0; n < 5; n++) await file(deps.ids.next('artifact'), `Newer ${n}`, 'view', `2026-03-02T0${n}:00:00Z`)
    await stores.run(async ({ checkpoints }) => {
      await checkpoints.retireArtifact(retired, new Date('2026-03-01T09:30:00Z'))
      return ok(undefined)
    })

    // five newer artifacts and a one-row window: the window alone would miss it
    expect(value(await listArtifacts(deps, { limit: 1 }))[0]?.artifact.title).toBe('Newer 4')
    const found = value(await listArtifacts(deps, { format: 'view', title: 'Where we stand', limit: 1 }))
    expect(found.map((e) => e.artifact.id)).toEqual([view])
    expect(value(await listArtifacts(deps, { title: 'Where we stand', limit: 50 }))).toHaveLength(2)

    // the route maps the two query parameters onto that filter: without title this returns "Newer 4", without contentFormat the markdown "Where we stand"
    const TOKENS = { owner: 'owner-token-0123456789' }
    const app = createApp({
      tokens: TOKENS,
      health: {
        read: async () => healthOf({ version: 'test', databaseFailure: null, tickAt: null, queueMovedAt: null }),
      },
      checkpoints: checkpointUses(deps),
      log: () => {},
    })
    const listed = await app.handle(
      new Request('http://localhost/v1/artifacts?contentFormat=view&title=Where%20we%20stand&limit=1', {
        headers: { authorization: `Bearer ${TOKENS.owner}` },
      }),
    )
    expect(listed.status).toBe(200)
    expect(((await listed.json()) as { artifacts: { id: string }[] }).artifacts.map((a) => a.id)).toEqual([view])
  })

  test('the list pages through artifacts with `before`, also ones filed at the same time, and refuses an unknown one', async () => {
    const stores = postgresUnitOfWork(db.sql, (tx) => ({ checkpoints: postgresCheckpointStore(tx) }))
    for (let n = 0; n < 5; n++) {
      const id = deps.ids.next('artifact')
      await stores.run(async ({ checkpoints }) => {
        await checkpoints.insertArtifact({
          id,
          key: key('artifact-new', id),
          issueId: null,
          repo: 'example',
          kind: 'report',
          title: `Page ${n}`,
          format: 'markdown',
          author: 'factory',
          createdAt: new Date(`2026-03-01T0${Math.floor(n / 2)}:00:00Z`),
        })
        return ok(undefined)
      })
    }
    const whole = value(await listArtifacts(deps, { limit: 50 })).map((e) => e.artifact.id)
    const paged: ArtifactId[] = []
    for (let before: ArtifactId | undefined; ; before = paged.at(-1)) {
      const page = value(await listArtifacts(deps, { limit: 2, ...(before ? { before } : {}) }))
      if (page.length === 0) break
      paged.push(...page.map((e) => e.artifact.id))
    }
    expect(paged).toEqual(whole)
    expect(errorOf(await listArtifacts(deps, { limit: 2, before: deps.ids.next('artifact') })).kind).toBe('not_found')
  })

  test('an opened page is counted apart from the read mark, once in ten minutes, and orders the list', async () => {
    const issueId = await workingIssue()
    const report = async (title: string) =>
      value(await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'report', title, content: `# ${title}` } }))
        .artifact.id
    const older = await report('Older')
    const newer = await report('Newer')
    const markOf = async (id: ArtifactId) => {
      const [mark] = await db.sql`SELECT opened_at, opened_count FROM factory.artifact_seen WHERE subject_id = ${id}`
      return mark
    }
    const read = async (id: ArtifactId, mark: { opened?: boolean; relayedBy?: 'orchestrator' } = {}) =>
      // a mark reads and writes the checkpoint store only, so the checkpoint unit of work is enough
      value(await readArtifact(deps as unknown as Parameters<typeof readArtifact>[0], { artifactId: id, ...mark }))

    // "mark read" in a list, and a mark the orchestrator relays, are no opening
    await read(older)
    expect(await markOf(older)).toEqual({ opened_at: null, opened_count: 0 })
    await read(older, { opened: true, relayedBy: 'orchestrator' })
    expect(await markOf(older)).toEqual({ opened_at: null, opened_count: 0 })

    const first = deps.clock.now()
    const shown = await read(older, { opened: true })
    expect(shown.artifact.openedAt).toEqual(first)
    expect(await markOf(older)).toEqual({ opened_at: first, opened_count: 1 })
    clock.set(new Date('2026-03-01T12:09:00Z'))
    await read(older, { opened: true })
    expect(await markOf(older)).toEqual({ opened_at: first, opened_count: 1 })
    clock.set(new Date('2026-03-01T12:10:00Z'))
    await read(older, { opened: true })
    expect(await markOf(older)).toEqual({ opened_at: deps.clock.now(), opened_count: 2 })
    // a later list mark keeps what the page recorded
    await read(older)
    expect(await markOf(older)).toMatchObject({ opened_count: 2 })

    const ids = async (filter: { byOpened?: boolean; before?: ArtifactId }) =>
      value(await listArtifacts(deps, { limit: 50, ...filter })).map((entry) => entry.artifact.id)
    expect(await ids({})).toEqual([newer, older])
    expect(await ids({ byOpened: true })).toEqual([older, newer])
    expect(await ids({ byOpened: true, before: older })).toEqual([newer])
    expect(await ids({ byOpened: true, before: newer })).toEqual([])
  })

  test('changes count from what he had open before this visit, for twelve hours', async () => {
    const issueId = await workingIssue()
    const { artifact } = value(
      await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'report', title: 'W', content: 'One line.' } }),
    )
    const open = (revision: number | null) =>
      deps.uow.run(async ({ checkpoints }) =>
        ok(await checkpoints.markArtifactSeen(artifact.id, revision, deps.clock.now(), undefined, true)),
      )
    const from = async () =>
      value(await artifactChanges(deps, { artifactId: artifact.id, from: null, to: null, byOpening: true })).from
    expect(await from()).toBeNull()
    value(await open(null))
    expect(await from()).toBe(1)
    value(await reviseArtifact(deps, { artifactId: artifact.id, attempt: null, content: 'One line. Two.', note: null }))
    // before this visit's opening is stored, and after it: the same start
    expect(await from()).toBe(1)
    value(await open(2))
    expect(await from()).toBe(1)
    // a look at the older revision moves nothing
    value(await open(1))
    const read = value(await artifactChanges(deps, { artifactId: artifact.id, from: null, to: null, byOpening: true }))
    expect(read).toMatchObject({ from: 1, to: 2, changes: [{ kind: 'added', quote: 'Two.' }] })
    clock.set(new Date(clock.now().getTime() + 13 * 3_600_000))
    value(await open(2))
    expect(await from()).toBe(2)
  })

  test('the list carries revisions, open comments, the seen mark and who it is for; a collection carries them over its pages', async () => {
    const issueId = await workingIssue()
    const evidence = (title: string) =>
      submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'report', title, content: `# ${title}` } })
    const owned = value(await evidence('Evidence')).artifact
    const ownedToo = value(await evidence('More evidence')).artifact

    const stores = postgresUnitOfWork(db.sql, (tx) => ({
      checkpoints: postgresCheckpointStore(tx),
      collections: postgresCollectionStore(tx),
    }))
    const report = deps.ids.next('artifact')
    const filedAt = deps.clock.now()
    await stores.run(async ({ checkpoints }) => {
      await checkpoints.insertArtifact({
        id: report,
        key: key('artifact-new', 'standalone'),
        issueId: null,
        repo: 'example',
        kind: 'report',
        title: 'Findings',
        format: 'markdown',
        author: 'lead',
        createdAt: filedAt,
      })
      await checkpoints.insertRevision({
        artifactId: report,
        n: 1,
        key: key('revision', report, 1),
        blob: 'blob-1',
        sha256: 'sha-1',
        bytes: 1,
        note: null,
        createdAt: filedAt,
      })
      return ok(undefined)
    })
    // he looks at revision 1; later revision 2 arrives, and he comments on it without an answer
    const seenAt = new Date('2026-03-01T13:00:00Z')
    value(await stores.run(async ({ checkpoints }) => ok(await checkpoints.markArtifactSeen(report, null, seenAt))))
    clock.set(new Date('2026-03-01T14:00:00Z'))
    value(await reviseArtifact(deps, { artifactId: report, attempt: null, content: '# Findings\n\nBody', note: 'two' }))
    value(
      await annotateArtifact(deps, {
        artifactId: report,
        revision: null,
        author: 'owner',
        raw: { quote: 'Body', comment: 'why?' },
      }),
    )

    const listed = value(await listArtifacts(deps, { limit: 50 }))
    const view = (id: string) => {
      const entry = listed.find((e) => e.artifact.id === id)
      if (!entry) throw new Error(`${id} is not listed`)
      return summaryOf(entry.artifact, [], entry.links, entry.changed, entry)
    }
    expect(view(report)).toMatchObject({
      revisionCount: 2,
      latestRevisionAt: '2026-03-01T14:00:00.000Z',
      openComments: 1,
      readAt: seenAt.toISOString(),
      readRevision: 1,
      forOwner: true,
    })
    expect(view(owned.id)).toMatchObject({
      revisionCount: 1,
      latestRevisionAt: '2026-03-01T12:00:00.000Z',
      openComments: 0,
      readAt: null,
      readRevision: null,
      forOwner: false,
    })

    // a single read (by id, by key) carries no stats: the artifact itself says whether he commented, as the list does
    const single = await stores.run(async ({ checkpoints }) =>
      ok([
        await checkpoints.artifact(report),
        await checkpoints.artifactByKey(key('artifact-new', 'standalone')),
      ] as const),
    )
    for (const read of value(single)) {
      if (!read) throw new Error('the Report vanished')
      expect(summaryOf(read, [], []).forOwner).toBe(true)
    }

    // a collection over a Report and an Issue's evidence, and one over evidence alone
    const [mixed, evidenceOnly] = [deps.ids.next('collection'), deps.ids.next('collection')]
    const readAt = new Date('2026-03-01T15:00:00Z')
    const shown = await stores.run(async ({ collections }) => {
      for (const [id, members] of [
        [mixed, [report, owned.id]],
        [evidenceOnly, [ownedToo.id]],
      ] as const) {
        await collections.insertCollection({
          id,
          key: key('collection', id),
          title: id,
          repo: 'example',
          leadArtifactId: null,
          pinnedAt: null,
          createdAt: filedAt,
        })
        for (const member of members) await collections.setArtifactCollection(member, id, null)
      }
      await collections.markCollectionSeen(mixed, readAt)
      const stats = await collections.collectionStats([mixed, evidenceOnly])
      return ok(
        await Promise.all(
          [mixed, evidenceOnly].map(async (id) => {
            const collection = await collections.collection(id)
            const entry = stats.get(id)
            if (!collection || !entry) throw new Error(`${id} vanished`)
            return collectionView(collection, entry)
          }),
        ),
      )
    })
    expect(value(shown)[0]).toMatchObject({
      memberCount: 2,
      revisionCount: 3,
      latestRevisionAt: '2026-03-01T14:00:00.000Z',
      openComments: 1,
      readAt: readAt.toISOString(),
      forOwner: true,
    })
    expect(value(shown)[1]).toMatchObject({
      memberCount: 1,
      revisionCount: 1,
      openComments: 0,
      readAt: null,
      forOwner: false,
    })
  })

  const SPEC = {
    kind: 'spec',
    title: 'The queue spec',
    content: '# Queue\n\n## Build\n\nWe keep the queue in Postgres.\n\n## Decided\n\nPostgres: it is there.',
  }

  test("an owner gate's Spec makes the Issue wait; a verdict is the lead's next turn, in one note_lead, once", async () => {
    const issueId = await workingIssue('example', { checkpoint: 'gate' })
    const submitted = value(await submitArtifact(deps, { issueId, attempt: 1, raw: SPEC }))
    expect(submitted).toMatchObject({ result: 'applied', issue: { state: 'waiting', waitReason: 'review' } })
    const artifactId = submitted.artifact.id

    const given = value(
      await giveVerdict(deps, { artifactId, verdict: 'changes', note: 'Name the lock.', revision: null }),
    )
    expect(given).toMatchObject({ result: 'applied', issue: { state: 'working' } })
    expect(given.issue?.effects.map((e) => e.kind)).toEqual(['note_lead'])
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)

    // The same verdict, or a second one on that revision, plans nothing: the first stands.
    const again = value(
      await giveVerdict(deps, { artifactId, verdict: 'changes', note: 'Name the lock.', revision: null }),
    )
    expect(again).toMatchObject({ result: 'replayed', issue: { effects: [] } })
    const second = value(await giveVerdict(deps, { artifactId, verdict: 'looks_good', note: null, revision: null }))
    expect(second).toMatchObject({ result: 'replayed', verdict: { verdict: 'changes' } })
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
    expect(await eventsOf(issueId)).toEqual([
      'filed',
      'settled',
      'admitted',
      'lead_started',
      'submitted',
      'noted',
      'verdict_given',
    ])
  })

  test("the owner's delegate gives a Spec's verdict for him; his own verdict replaces it and the lead hears so", async () => {
    const issueId = await replanIssue()
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: REPLAN_SPEC }))
    const given = value(
      await giveVerdict(deps, {
        artifactId: artifact.id,
        verdict: 'looks_good',
        note: 'technical',
        revision: null,
        by: 'orchestrator',
      }),
    )
    expect(given).toMatchObject({ result: 'applied', issue: { state: 'working' }, verdict: { by: 'orchestrator' } })
    expect(await eventsOf(issueId)).toContain('verdict_given')
    const [sent] =
      await db.sql`SELECT payload->>'text' AS text, actor FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'noted'`
    expect(sent).toMatchObject({ actor: 'orchestrator' })
    expect(sent?.text).toContain("The owner's delegate (the orchestrator) gave this verdict on his behalf")

    // a repeat of the delegate's, or its own change of mind, is a replay: the first stands
    const again = value(
      await giveVerdict(deps, {
        artifactId: artifact.id,
        verdict: 'changes',
        note: null,
        revision: null,
        by: 'orchestrator',
      }),
    )
    expect(again).toMatchObject({ result: 'replayed', verdict: { verdict: 'looks_good', by: 'orchestrator' } })

    // the owner reopens it: his verdict replaces the delegate's, and the lead hears one more note
    const reopened = value(
      await giveVerdict(deps, { artifactId: artifact.id, verdict: 'changes', note: 'Name the lock.', revision: null }),
    )
    expect(reopened).toMatchObject({ result: 'applied', verdict: { verdict: 'changes', by: 'owner' } })
    const notes =
      await db.sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'noted' AND result = 'applied' ORDER BY version`
    expect(notes).toHaveLength(2)
    expect(notes[1]?.text).toContain("The owner reopened his delegate's verdict with his own")
    expect(await effectsOf(issueId, 'note_lead')).toBe(2)

    // his verdict stands against the delegate's, and against his own again
    const last = value(
      await giveVerdict(deps, {
        artifactId: artifact.id,
        verdict: 'looks_good',
        note: null,
        revision: null,
        by: 'orchestrator',
      }),
    )
    expect(last).toMatchObject({ result: 'replayed', verdict: { verdict: 'changes', by: 'owner' } })
  })

  test("the owner reopens his delegate's verdict after the Issue closed: the verdict is replaced, and no lead is told", async () => {
    const issueId = await workingIssue()
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: SPEC }))
    value(
      await giveVerdict(deps, {
        artifactId: artifact.id,
        verdict: 'looks_good',
        note: null,
        revision: null,
        by: 'orchestrator',
      }),
    )
    await record(issueId, 'cancelled', { kind: 'cancelled', payload: { reason: 'not needed' }, actor: 'owner' })
    const reopened = value(
      await giveVerdict(deps, { artifactId: artifact.id, verdict: 'changes', note: 'No.', revision: null }),
    )
    expect(reopened).toMatchObject({ result: 'applied', verdict: { verdict: 'changes', by: 'owner' } })
    const [row] = await db.sql`SELECT verdict, by FROM factory.verdicts WHERE artifact_id = ${artifact.id}`
    expect(row).toMatchObject({ verdict: 'changes', by: 'owner' })
  })

  test('on an owner gate or a Concept the delegate relays his verdict, and his own replaces it', async () => {
    const gated = await workingIssue('example', { checkpoint: 'gate' })
    const gate = value(await submitArtifact(deps, { issueId: gated, attempt: 1, raw: SPEC }))
    const relayed = value(
      await giveVerdict(deps, {
        artifactId: gate.artifact.id,
        verdict: 'changes',
        note: 'x',
        revision: null,
        by: 'orchestrator',
      }),
    )
    expect(relayed.verdict).toMatchObject({ by: 'owner', relayedBy: 'orchestrator' })
    const [event] =
      await db.sql`SELECT actor, payload FROM factory.issue_events WHERE issue_id = ${gated} AND kind = 'verdict_given'`
    expect(event).toMatchObject({ actor: 'owner', payload: { verdict: 'changes', relayedBy: 'orchestrator' } })

    const own = value(
      await giveVerdict(deps, { artifactId: gate.artifact.id, verdict: 'looks_good', note: null, revision: null }),
    )
    expect(own).toMatchObject({ result: 'applied', verdict: { verdict: 'looks_good', by: 'owner', relayedBy: null } })

    const issueId = await workingIssue()
    const concept = value(
      await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'concept', title: 'A concept', content: '# C' } }),
    )
    const given = value(
      await giveVerdict(deps, {
        artifactId: concept.artifact.id,
        verdict: 'looks_good',
        note: null,
        revision: null,
        by: 'orchestrator',
      }),
    )
    expect(given.verdict).toMatchObject({ by: 'owner', relayedBy: 'orchestrator' })

    await deps.uow.run(async ({ checkpoints }) =>
      ok(await checkpoints.markArtifactSeen(concept.artifact.id, null, deps.clock.now(), 'orchestrator')),
    )
    const [mark] = await db.sql`SELECT relayed_by FROM factory.artifact_seen WHERE subject_id = ${concept.artifact.id}`
    expect(mark).toMatchObject({ relayed_by: 'orchestrator' })
  })

  test("a revision after the owner's Changes on a lead's plan does not wait; a stale verdict is refused", async () => {
    const issueId = await workingIssue()
    const submitted = value(await submitArtifact(deps, { issueId, attempt: 1, raw: SPEC }))
    const { artifact } = submitted
    // the lead's plan does not wait and is never screened or paged
    expect(submitted).toMatchObject({ issue: null, plan: true })
    expect(value(await routeSpecs(deps))).toEqual([])
    // his Changes reaches the lead as a note; with no wait to end, the Issue works on
    const changes = value(
      await giveVerdict(deps, { artifactId: artifact.id, verdict: 'changes', note: 'Name the lock.', revision: null }),
    )
    expect(changes.issue).toBeNull()
    expect(await eventsOf(issueId)).toEqual(['filed', 'settled', 'admitted', 'lead_started', 'noted'])
    const revised = value(
      await reviseArtifact(deps, {
        artifactId: artifact.id,
        attempt: 1,
        content: '# Queue\n\n## Build\n\nIt.\n\n## Decided\n\nIt: why.\n\nThe lock is advisory.',
        note: 'named it',
      }),
    )
    // the revision is the lead's plan like the first: no wait, no screen, no page
    expect(revised).toMatchObject({ issue: null, plan: true })
    expect(value(await routeSpecs(deps))).toEqual([])
    expect(revised.artifact.id).toBe(artifact.id)
    expect(await rows('artifact_revisions')).toBe(2)
    expect(await rows('checkpoint_pages')).toBe(0)
    expect(
      errorOf(await giveVerdict(deps, { artifactId: artifact.id, verdict: 'looks_good', note: null, revision: 1 })),
    ).toMatchObject({
      kind: 'invalid',
    })
    // the same revision again is a replay
    expect(
      value(
        await reviseArtifact(deps, {
          artifactId: artifact.id,
          attempt: 1,
          content: '# Queue\n\n## Build\n\nIt.\n\n## Decided\n\nIt: why.\n\nThe lock is advisory.',
          note: null,
        }),
      ),
    ).toMatchObject({ result: 'replayed' })
    expect(await rows('artifact_revisions')).toBe(2)
  })

  test('submitting the same hand-over twice is one artifact, one page', async () => {
    const issueId = await workingIssue('example', { checkpoint: 'gate' })
    value(await submitArtifact(deps, { issueId, attempt: 1, raw: SPEC }))
    expect(value(await submitArtifact(deps, { issueId, attempt: 1, raw: SPEC }))).toMatchObject({ result: 'replayed' })
    value(await routeSpecs(deps))
    value(await routeSpecs(deps))
    expect(await rows('artifacts')).toBe(1)
    expect(await rows('checkpoint_pages')).toBe(1)
    expect(value(await sendDuePages(deps)).sent).toHaveLength(1)
    expect(value(await sendDuePages(deps)).sent).toHaveLength(0)
  })

  test('a Report never waits and pages no one; a missing field is named', async () => {
    const issueId = await workingIssue()
    const report = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: { kind: 'report', title: 'Spike', content: 'It works.' },
      }),
    )
    expect(report).toMatchObject({ issue: null })
    expect(await rows('checkpoint_pages')).toBe(0)
    expect(
      errorOf(await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'spec', content: 'x' } })),
    ).toMatchObject({
      kind: 'missing_field',
      fields: ['title'],
    })
    // a spike's verdict is stored and wakes no one
    const verdict = value(
      await giveVerdict(deps, { artifactId: report.artifact.id, verdict: 'looks_good', note: null, revision: null }),
    )
    expect(verdict).toMatchObject({ issue: null, verdict: { verdict: 'looks_good' } })
  })

  test('a Spec that does not fit a page refuses the submit and the revision with the count, and stores nothing', async () => {
    const issueId = await workingIssue()
    const form = '## Build\n\nIt.\n\n## Decided\n\nIt: why.\n\n'
    const long = `${form}${'word '.repeat(900)}`
    const refused = errorOf(
      await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'spec', title: 'S', content: long } }),
    )
    expect(refused.kind).toBe('invalid')
    const detail = 'detail' in refused ? refused.detail : ''
    expect(detail).toContain('at most 4000')
    expect(detail).toMatch(/\d+ characters/)
    expect(detail).toContain('factory artifact new')
    expect(
      errorOf(
        await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'spec', title: 'S', content: 'Words.' } }),
      ),
    ).toMatchObject({ kind: 'invalid', detail: expect.stringContaining('## Build') })
    expect(await rows('artifacts')).toBe(0)
    // the same words fold into a details block, and a Report or Concept is not held to the form
    const folded = `${form}<details><summary>The words</summary>\n\n${'word '.repeat(900)}\n\n</details>`
    const { artifact } = value(
      await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'spec', title: 'S', content: folded } }),
    )
    value(await giveVerdict(deps, { artifactId: artifact.id, verdict: 'changes', note: null, revision: null }))
    expect(
      errorOf(await reviseArtifact(deps, { artifactId: artifact.id, attempt: 1, content: long, note: null })),
    ).toMatchObject({ kind: 'invalid', detail: expect.stringContaining('at most 4000') })
    expect(await rows('artifact_revisions')).toBe(1)
    value(await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'report', title: 'R', content: long } }))
    value(await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'concept', title: 'C', content: long } }))
  })

  test('a picture the Console would not show refuses the submit and the revision, and stores nothing', async () => {
    const issueId = await workingIssue()
    const hosts = { ...deps, imageHosts: ['images.example.com'] }
    const form = '## Build\n\nIt.\n\n## Decided\n\nIt: why.\n\n'
    const bad = `# Spec\n\n${form}![shot](https://raw.githubusercontent.com/x/y.jpg)`
    expect(
      errorOf(await submitArtifact(hosts, { issueId, attempt: 1, raw: { kind: 'spec', title: 'S', content: bad } })),
    ).toMatchObject({ kind: 'invalid', detail: expect.stringContaining('raw.githubusercontent.com') })
    expect(await rows('artifacts')).toBe(0)
    const good = `# Spec\n\n${form}![shot](https://images.example.com/y.jpg)`
    const { artifact } = value(
      await submitArtifact(hosts, { issueId, attempt: 1, raw: { kind: 'spec', title: 'S', content: good } }),
    )
    // the read carries the list: the page's Markdown renderer loads pictures from these hosts alone
    expect(value(await showArtifact(hosts, { artifactId: artifact.id, revision: null })).imageHosts).toEqual([
      'images.example.com',
    ])
    value(await giveVerdict(deps, { artifactId: artifact.id, verdict: 'changes', note: null, revision: null }))
    expect(
      errorOf(await reviseArtifact(hosts, { artifactId: artifact.id, attempt: 1, content: bad, note: null })),
    ).toMatchObject({ kind: 'invalid' })
    expect(await rows('artifact_revisions')).toBe(1)
  })

  test('a document with an allowed linked picture still shows it once the link has ended', async () => {
    const issueId = await workingIssue()
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])
    // signed at the clock's time for one hour; the server answers only while the link lives
    const link = 'https://images.example.com/y.png?X-Amz-Date=20260301T120000Z&X-Amz-Expires=3600'
    let served = 0
    const copies = filePictureCopies(`${blobDir}/pictures`, ['images.example.com'], async (url) => {
      served++
      return url === link && clock.now() < new Date('2026-03-01T13:00:00Z')
        ? new Response(png)
        : new Response('expired', { status: 403 })
    })
    const hosts = { ...deps, imageHosts: copies.hosts, copies }
    const spec = `# Spec\n\n## Build\n\nIt.\n\n## Decided\n\nIt: why.\n\n![shot](${link})`
    const { artifact } = value(
      await submitArtifact(hosts, { issueId, attempt: 1, raw: { kind: 'spec', title: 'S', content: spec } }),
    )

    clock.set(new Date('2026-03-09T12:00:00Z'))
    const shown = value(await showArtifact(hosts, { artifactId: artifact.id, revision: null }))
    const path = shown.pictures[0]?.path ?? ''
    expect(shown.pictures).toEqual([{ hash: srcHash(link), path: expect.stringContaining('/v1/artifact-pictures/') }])
    expect(value(await showPicture(hosts, path.split('/').at(-1) ?? ''))).toEqual(Buffer.from(png))
    // a revision that keeps the ended link is taken: the copy stands for it, and nothing is fetched again
    value(await reviseArtifact(hosts, { artifactId: artifact.id, attempt: 1, content: `${spec}\n\nMore.`, note: null }))
    expect(served).toBe(1)
  })

  test('a verdict on a Decision is invalid: it is answered', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    expect(
      errorOf(
        await giveVerdict(deps, {
          artifactId: decision.id as unknown as ArtifactId,
          verdict: 'looks_good',
          note: null,
          revision: null,
        }),
      ),
    ).toMatchObject({ kind: 'invalid' })
  })

  test('an annotation whose quote is gone from the revision lands in Unanchored', async () => {
    const issueId = await workingIssue()
    const { artifact } = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: {
          kind: 'report',
          title: 'Notes',
          content: '# Notes\n\nWe keep the queue in Postgres. Retries are three.',
        },
      }),
    )
    const annotate = (quote: string, comment: string, author: 'owner' | 'lead' = 'owner') =>
      annotateArtifact(deps, {
        artifactId: artifact.id,
        revision: null,
        author,
        raw: { quote, comment, path: 'Notes' },
      })
    value(await annotate('keep the queue in Postgres', 'why not Redis?'))
    value(await annotate('Retries are three', 'make it five'))
    expect(value(await annotate('Retries are three', 'make it five'))).toMatchObject({ result: 'replayed' })
    expect(await rows('annotations')).toBe(2)

    value(
      await reviseArtifact(deps, {
        artifactId: artifact.id,
        attempt: null,
        content: '# Reworked\n\nWe keep the queue in Postgres.',
        note: null,
      }),
    )
    const shown = value(await showArtifact(deps, { artifactId: artifact.id, revision: null }))
    expect(shown.revision).toBe(2)
    expect(shown.annotations.map((a) => [a.annotation.quote, a.anchor])).toEqual([
      ['keep the queue in Postgres', 'anchored'],
      ['Retries are three', 'unanchored'],
    ])
    // Looked at on the revision it was made on, it is anchored again.
    const first = value(await showArtifact(deps, { artifactId: artifact.id, revision: 1 }))
    expect(first.annotations.every((a) => a.anchor === 'anchored')).toBe(true)
  })

  test('an annotation keeps the occurrence it hangs on: equal passages are separate comments, and one without it is as before', async () => {
    const issueId = await workingIssue()
    const sentence = 'We keep the queue in Postgres.'
    const artifact = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: {
          kind: 'report',
          title: 'Notes',
          content: `# Notes\n\n${sentence}\n\n## Options\n\n${sentence}\n\n## Risks\n\n${sentence}`,
        },
      }),
    ).artifact
    const annotate = (raw: Record<string, unknown>) =>
      annotateArtifact(deps, {
        artifactId: artifact.id,
        revision: null,
        author: 'owner',
        raw: { quote: sentence, ...raw },
      })
    value(await annotate({ comment: 'why?', occurrence: 1, prefix: 'Options ', suffix: ' Risks' }))
    // the same words on the third occurrence are another comment, not a replay of the second
    value(await annotate({ comment: 'why?', occurrence: 2, prefix: 'Risks ', suffix: '' }))
    expect(value(await annotate({ comment: 'why?', occurrence: 2, prefix: 'Risks ', suffix: '' }))).toMatchObject({
      result: 'replayed',
    })
    // a comment made without them keeps its old identity and resolves to the first occurrence
    value(await annotate({ comment: 'why?' }))
    expect(value(await annotate({ comment: 'why?' }))).toMatchObject({ result: 'replayed' })
    expect(await rows('annotations')).toBe(3)

    const stored = await showAnnotations(artifact.id)
    expect(stored.map((a) => [a.occurrence, a.prefix, a.suffix])).toEqual([
      [1, 'Options ', ' Risks'],
      [2, 'Risks ', null],
      [null, null, null],
    ])
    // a revision that inserts a paragraph above keeps all three anchored, and their context with them
    value(
      await reviseArtifact(deps, {
        artifactId: artifact.id,
        attempt: null,
        content: `# Notes\n\nNew paragraph.\n\n${sentence}\n\n## Options\n\n${sentence}\n\n## Risks\n\n${sentence}`,
        note: null,
      }),
    )
    const shown = value(await showArtifact(deps, { artifactId: artifact.id, revision: null }))
    expect(shown.annotations.map((a) => [a.anchor, a.annotation.occurrence, a.annotation.prefix])).toEqual([
      ['anchored', 1, 'Options '],
      ['anchored', 2, 'Risks '],
      ['anchored', null, null],
    ])
  })

  test('an annotation hangs on a picture: whole or at a spot, each its own comment, and it follows the picture through a revision', async () => {
    const issueId = await workingIssue()
    const shots = (...pictures: [src: string, alt: string][]) =>
      pictures.map(([src, alt]) => `<img src="${src}" alt="${alt}">`).join('<p>between</p>')
    const artifact = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: {
          kind: 'report',
          title: 'Screens',
          contentFormat: 'html',
          content: `<h1>Screens</h1>${shots(['/1.png', 'one'], ['/2.png', 'two'], ['/3.png', 'three'])}`,
        },
      }),
    ).artifact
    const annotate = (raw: Record<string, unknown>) =>
      annotateArtifact(deps, { artifactId: artifact.id, revision: null, author: 'owner', raw })
    const second = { occurrence: 1, srcHash: srcHash('/2.png'), label: 'two' }
    const third = { occurrence: 2, srcHash: srcHash('/3.png'), label: 'three', x: 0.5, y: 0.25 }
    value(await annotate({ comment: 'crop it', image: second }))
    value(await annotate({ comment: 'crop it', image: third }))
    expect(value(await annotate({ comment: 'crop it', image: second }))).toMatchObject({ result: 'replayed' })
    // a quote sent along is ignored: the picture is the identity
    expect(value(await annotate({ comment: 'crop it', quote: 'something else', image: second }))).toMatchObject({
      result: 'replayed',
    })
    // the same words on another picture, or on another spot of the same one, are other comments
    value(
      await annotate({
        comment: 'crop it',
        image: { ...second, occurrence: 0, srcHash: srcHash('/1.png'), label: 'one' },
      }),
    )
    value(await annotate({ comment: 'crop it', image: { ...third, x: 0.1 } }))
    expect(await rows('annotations')).toBe(4)
    // a comment on text next to them is as before
    value(await annotate({ comment: 'why?', quote: 'Screens' }))
    expect(value(await annotate({ comment: 'why?', quote: 'Screens' }))).toMatchObject({ result: 'replayed' })
    expect(await rows('annotations')).toBe(5)

    const imageOf = async (revision: number | null) => {
      const shown = value(await showArtifact(deps, { artifactId: artifact.id, revision }))
      return shown.annotations.map((a) => ({
        quote: a.annotation.quote,
        image: a.annotation.image,
        occurrence: a.annotation.occurrence,
        anchor: a.anchor,
      }))
    }
    const first = await imageOf(null)
    expect(first.find((a) => a.image?.occurrence === 1)).toEqual({
      quote: 'Image 2: two',
      image: { ...second, x: null, y: null },
      occurrence: null,
      anchor: 'anchored',
    })
    expect(first.find((a) => a.image?.x === 0.5)).toMatchObject({
      quote: 'Image 3: three · spot 50% / 25%',
      image: third,
      anchor: 'anchored',
    })
    expect(first.find((a) => a.image === null)).toMatchObject({ quote: 'Screens', anchor: 'anchored' })
    expect((await showAnnotations(artifact.id)).find((a) => a.image?.occurrence === 1)?.image).toEqual({
      ...second,
      x: null,
      y: null,
    })

    // a revision that reorders the pictures keeps both comments anchored
    value(
      await reviseArtifact(deps, {
        artifactId: artifact.id,
        attempt: null,
        content: `<h1>Screens</h1>${shots(['/3.png', 'three'], ['/1.png', 'one'], ['/2.png', 'two'])}`,
        note: null,
      }),
    )
    expect((await imageOf(null)).every((a) => a.anchor === 'anchored')).toBe(true)

    // a revision that replaces the second picture moves its comment to Unanchored, and only that one
    value(
      await reviseArtifact(deps, {
        artifactId: artifact.id,
        attempt: null,
        content: `<h1>Screens</h1>${shots(['/1.png', 'one'], ['/9.png', 'nine'], ['/3.png', 'three'])}`,
        note: null,
      }),
    )
    expect(
      (await imageOf(null))
        .map((a) => [a.image?.srcHash === srcHash('/2.png') ? 'second' : (a.image?.label ?? 'text'), a.anchor])
        .sort(),
    ).toEqual([
      ['one', 'anchored'],
      ['second', 'unanchored'],
      ['text', 'anchored'],
      ['three', 'anchored'],
      ['three', 'anchored'],
    ])
  })

  test('a picture comment on a Markdown artifact hangs on its ![alt](src) images', async () => {
    const issueId = await workingIssue()
    const artifact = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: {
          kind: 'report',
          title: 'Notes',
          content: '# Notes\n\n![a](https://x.test/1.png)\n\n![b](https://x.test/2.png "Second")',
        },
      }),
    ).artifact
    const image = { occurrence: 1, srcHash: srcHash('https://x.test/2.png'), label: 'b' }
    value(
      await annotateArtifact(deps, {
        artifactId: artifact.id,
        revision: null,
        author: 'owner',
        raw: { comment: 'blurry', image },
      }),
    )
    expect(value(await showArtifact(deps, { artifactId: artifact.id, revision: null })).annotations).toMatchObject([
      { anchor: 'anchored', annotation: { quote: 'Image 2: b', image } },
    ])
    value(
      await reviseArtifact(deps, {
        artifactId: artifact.id,
        attempt: null,
        content: '# Notes\n\n![b](https://x.test/2.png)\n\n![a](https://x.test/1.png)',
        note: null,
      }),
    )
    expect(value(await showArtifact(deps, { artifactId: artifact.id, revision: null })).annotations[0]?.anchor).toBe(
      'anchored',
    )
    value(
      await reviseArtifact(deps, {
        artifactId: artifact.id,
        attempt: null,
        content: '# Notes\n\n![a](https://x.test/1.png)',
        note: null,
      }),
    )
    expect(value(await showArtifact(deps, { artifactId: artifact.id, revision: null })).annotations[0]?.anchor).toBe(
      'unanchored',
    )
  })

  test('the lead answers an annotation with a disposition: its own attempt only, a note for a deferral and a decline, a repeat is a replay', async () => {
    const issueId = await workingIssue()
    const artifact = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: { kind: 'spec', title: 'Plan', content: '## Build\n\nRetries are three.\n\n## Decided\n\nThree: enough.' },
      }),
    ).artifact
    value(
      await annotateArtifact(deps, {
        artifactId: artifact.id,
        revision: null,
        author: 'owner',
        raw: { quote: 'Retries are three', comment: 'make it five' },
      }),
    )
    value(
      await annotateArtifact(deps, {
        artifactId: artifact.id,
        revision: null,
        author: 'lead',
        raw: { quote: 'Retries', comment: 'a lead note' },
      }),
    )
    const [mine, leads] = await showAnnotations(artifact.id)
    expect(mine?.disposition).toBeNull()
    const reply = (raw: unknown, attempt: number | null = 1, annotationId = mine?.id ?? '') =>
      replyAnnotation(deps, { artifactId: artifact.id, annotationId, attempt, raw })

    expect(errorOf(await reply({ disposition: 'maybe' }))).toMatchObject({ kind: 'missing_field' })
    expect(errorOf(await reply({ disposition: 'declined' }))).toMatchObject({ kind: 'missing_field' })
    expect(errorOf(await reply({ disposition: 'deferred', note: '  ' }))).toMatchObject({ kind: 'missing_field' })
    expect(errorOf(await reply({ disposition: 'applied' }, null))).toMatchObject({ kind: 'missing_field' })
    expect(errorOf(await reply({ disposition: 'applied' }, 2))).toMatchObject({ kind: 'invalid' })
    expect(errorOf(await reply({ disposition: 'applied' }, 1, leads?.id))).toMatchObject({ kind: 'invalid' })
    expect(errorOf(await reply({ disposition: 'applied' }, 1, 'annotation_none'))).toMatchObject({ kind: 'not_found' })

    expect(value(await reply({ disposition: 'declined', note: '  Redis adds a second store.  ' }))).toMatchObject({
      result: 'applied',
      issue: null,
    })
    const [declined] = await showAnnotations(artifact.id)
    expect(declined).toMatchObject({ disposition: 'declined', dispositionNote: 'Redis adds a second store.' })
    expect(declined?.disposedAt).not.toBeNull()
    expect(value(await reply({ disposition: 'declined', note: 'Redis adds a second store.' }))).toMatchObject({
      result: 'replayed',
    })
    // a later answer replaces the earlier one; an applied one needs no note
    expect(value(await reply({ disposition: 'applied' }))).toMatchObject({ result: 'applied' })
    expect((await showAnnotations(artifact.id))[0]).toMatchObject({ disposition: 'applied', dispositionNote: '' })
    // new words from the owner are not answered by the reply to the old ones
    value(
      await editAnnotation(deps, {
        artifactId: artifact.id,
        annotationId: mine?.id ?? '',
        raw: { comment: 'drop retries' },
      }),
    )
    expect((await showAnnotations(artifact.id))[0]).toMatchObject({
      comment: 'drop retries',
      disposition: null,
      dispositionNote: null,
      disposedAt: null,
    })
  })

  /** A Report revised once, with one comment of the owner on a sentence the revision rewords. */
  async function commentedAndRevised() {
    const issueId = await workingIssue()
    const text = (sentence: string) => `## Build\n\nWe looked at three ways. ${sentence}. A restart picks up again.`
    const artifact = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: { kind: 'report', title: 'Plan', content: text('The queue stays in Postgres') },
      }),
    ).artifact
    value(
      await annotateArtifact(deps, {
        artifactId: artifact.id,
        revision: null,
        author: 'owner',
        raw: { quote: 'The queue stays in Postgres', path: 'Build', comment: 'why?' },
      }),
    )
    value(
      await reviseArtifact(deps, {
        artifactId: artifact.id,
        attempt: null,
        content: text('Postgres keeps the queue, as it holds the rows'),
        note: null,
      }),
    )
    const annotationId = (await showAnnotations(artifact.id))[0]?.id ?? ''
    const reply = async (raw: unknown) =>
      value(await replyAnnotation(deps, { artifactId: artifact.id, annotationId, attempt: 1, raw }))
    const shown = async () =>
      value(await showArtifact(deps, { artifactId: artifact.id, revision: null })).annotations[0]
    return { artifact, reply, shown }
  }

  test('an applied answer finds the new place by itself and stores how', async () => {
    const { reply, shown } = await commentedAndRevised()
    await reply({ disposition: 'applied' })
    expect((await shown())?.now).toMatchObject({
      how: 'around',
      quote: 'Postgres keeps the queue, as it holds the rows',
    })
    expect((await shown())?.annotation.place).toMatchObject({ revision: 2, place: { how: 'around' } })
  })

  test('an answer with --now keeps the words it states; words not in the text leave a notice with the heading', async () => {
    const { reply, shown } = await commentedAndRevised()
    expect((await reply({ disposition: 'applied', now: 'it holds the rows' })).notice).toBeNull()
    expect((await shown())?.now).toMatchObject({ how: 'stated', quote: 'it holds the rows', path: 'Build' })
    const missed = await reply({ disposition: 'applied', now: 'Redis keeps the queue' })
    expect(missed.notice).toContain('the nearest heading is "Build"')
    expect((await shown())?.now).toMatchObject({ how: 'stated', quote: 'it holds the rows' })
  })

  test('the pass places the comments of a revised document once', async () => {
    const { shown } = await commentedAndRevised()
    expect(value(await placesPass(deps))).toBe(1)
    expect((await shown())?.annotation.place).toMatchObject({ revision: 2, place: { how: 'around' } })
    expect(value(await placesPass(deps))).toBe(0)
  })

  test('the owner edits and deletes an annotation; a repeat is harmless and another artifact is not found', async () => {
    const issueId = await workingIssue()
    const submit = async (title: string) =>
      value(
        await submitArtifact(deps, {
          issueId,
          attempt: 1,
          raw: { kind: 'report', title, content: '## Build\n\nRetries are three.\n\n## Decided\n\nThree: enough.' },
        }),
      ).artifact
    const artifact = await submit('Notes')
    const other = await submit('Other')
    const made = value(
      await annotateArtifact(deps, {
        artifactId: artifact.id,
        revision: null,
        author: 'owner',
        raw: { quote: 'Retries are three', comment: 'make it five' },
      }),
    )
    expect(made.issue).toBeNull()
    const [stored] = await showAnnotations(artifact.id)
    const id = stored?.id ?? ''
    expect(stored?.editedAt).toBeNull()

    const edit = (artifactId: ArtifactId, comment: unknown) =>
      editAnnotation(deps, { artifactId, annotationId: id, raw: { comment } })
    expect(value(await edit(artifact.id, '  make it four  '))).toMatchObject({ result: 'applied', issue: null })
    const [edited] = await showAnnotations(artifact.id)
    expect(edited).toMatchObject({ comment: 'make it four', quote: 'Retries are three' })
    expect(edited?.editedAt).not.toBeNull()
    expect(value(await edit(artifact.id, 'make it four'))).toMatchObject({ result: 'replayed' })
    // the old words can be said again as a new comment after the edit
    value(
      await annotateArtifact(deps, {
        artifactId: artifact.id,
        revision: null,
        author: 'owner',
        raw: { quote: 'Retries are three', comment: 'make it five' },
      }),
    )
    expect(await rows('annotations')).toBe(2)
    // a lead's comment is not the owner's to edit
    value(
      await annotateArtifact(deps, {
        artifactId: artifact.id,
        revision: null,
        author: 'lead',
        raw: { quote: 'Retries are three', comment: 'three is the contract' },
      }),
    )
    const leads = (await showAnnotations(artifact.id)).find((a) => a.author === 'lead')
    expect(
      errorOf(
        await editAnnotation(deps, { artifactId: artifact.id, annotationId: leads?.id ?? '', raw: { comment: 'x' } }),
      ),
    ).toMatchObject({ kind: 'invalid' })
    expect(await rows('annotations')).toBe(3)
    expect(errorOf(await edit(artifact.id, '   '))).toMatchObject({ kind: 'missing_field' })
    expect(errorOf(await edit(other.id, 'x'))).toMatchObject({ kind: 'not_found', what: 'annotation' })
    expect(errorOf(await edit('artifact_none' as ArtifactId, 'x'))).toMatchObject({
      kind: 'not_found',
      what: 'artifact',
    })
    expect(
      errorOf(
        await editAnnotation(deps, { artifactId: artifact.id, annotationId: 'annotation_none', raw: { comment: 'x' } }),
      ),
    ).toMatchObject({ kind: 'not_found', what: 'annotation' })

    const remove = (artifactId: ArtifactId) => deleteAnnotation(deps, { artifactId, annotationId: id })
    expect(errorOf(await remove(other.id))).toMatchObject({ kind: 'not_found', what: 'annotation' })
    expect(await rows('annotations')).toBe(3)
    expect(value(await remove(artifact.id))).toMatchObject({ result: 'applied', issue: null })
    expect(await rows('annotations')).toBe(2)
    expect(value(await remove(artifact.id))).toMatchObject({ result: 'replayed' })
    expect(errorOf(await remove('artifact_none' as ArtifactId))).toMatchObject({ kind: 'not_found', what: 'artifact' })
    const shown = value(await showArtifact(deps, { artifactId: artifact.id, revision: null }))
    expect(shown.annotations.map((a) => a.annotation.id)).not.toContain(id)
  })

  test('revising back to older content is a new revision; the latest content again is a replay', async () => {
    const issueId = await workingIssue()
    const { artifact } = value(
      await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'report', title: 'R', content: 'X' } }),
    )
    const revise = (content: string) =>
      reviseArtifact(deps, { artifactId: artifact.id, attempt: null, content, note: null })
    expect(value(await revise('Y')).revisions).toHaveLength(2)
    expect(value(await revise('X')).revisions).toHaveLength(3)
    expect(value(await revise('X'))).toMatchObject({ result: 'replayed' })
    expect(await rows('artifact_revisions')).toBe(3)
  })

  test('a revision of a Concept needs the attempt; a Decision is not revised', async () => {
    const issueId = await workingIssue()
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: { ...SPEC, kind: 'concept' } }))
    value(await giveVerdict(deps, { artifactId: artifact.id, verdict: 'changes', note: null, revision: null }))
    expect(
      errorOf(await reviseArtifact(deps, { artifactId: artifact.id, attempt: null, content: 'v2', note: null })),
    ).toMatchObject({
      kind: 'missing_field',
      fields: ['attempt'],
    })
    const second = await workingIssue()
    const { decision } = await ask(second)
    expect(
      errorOf(
        await reviseArtifact(deps, {
          artifactId: decision.id as unknown as ArtifactId,
          attempt: 1,
          content: 'v2',
          note: null,
        }),
      ),
    ).toMatchObject({ kind: 'invalid' })
  })
})

describe('a Decision raised during a review', () => {
  const SPEC = {
    kind: 'spec',
    title: 'The queue spec',
    content: '# Queue\n\n## Build\n\nWe keep the queue in Postgres.\n\n## Decided\n\nPostgres: it is there.',
  }

  async function reviewed() {
    const issueId = await workingIssue('example', { checkpoint: 'gate' })
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: SPEC }))
    value(await routeSpecs(deps))
    return { issueId, artifactId: artifact.id }
  }
  const verdictOf = (artifactId: ArtifactId) =>
    giveVerdict(deps, { artifactId, verdict: 'looks_good', note: null, revision: null }).then(value)

  test('is taken, linked to the artifact, replayed, amended and answered like any other', async () => {
    const { issueId, artifactId } = await reviewed()
    const asked = await ask(issueId)
    expect(asked).toMatchObject({
      result: 'applied',
      issue: { state: 'waiting', waitReason: 'review' },
      decision: { artifactId },
    })
    expect(await ask(issueId)).toMatchObject({ result: 'replayed', decision: { id: asked.decision.id } })
    expect(await ask(issueId, { recommendation: 'winston' })).toMatchObject({
      result: 'amended',
      decision: { id: asked.decision.id, artifactId, form: { recommendation: 'winston' } },
    })
    expect(await rows('decisions')).toBe(1)

    const withDefault = { noAnswer: { consequence: 'Console logging.', default: 'pino', waitMinutes: 1 } }
    await ask(issueId, withDefault)
    clock.advance(60_000)
    expect(value(await tryAnswer(deps, asked.decision.id))).toMatchObject({
      status: 'answered',
      settledBy: 'default',
    })
    // The verdict is still due, so the Issue waits.
    expect(await eventsOf(issueId)).toEqual([
      'filed',
      'settled',
      'admitted',
      'lead_started',
      'submitted',
      'asked',
      'noted',
      'answered',
    ])
    expect(await effectsOf(issueId, 'note_lead')).toBe(0)
    const given = await verdictOf(artifactId)
    expect(given.issue).toMatchObject({ state: 'working' })
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
  })

  test('the verdict first: the Issue waits for the owner on the Decision, then resumes once', async () => {
    const { issueId, artifactId } = await reviewed()
    const { decision } = await ask(issueId)
    const given = await verdictOf(artifactId)
    expect(given.issue).toMatchObject({ state: 'waiting', waitReason: 'review' })
    expect(await effectsOf(issueId, 'note_lead')).toBe(0)

    value(await tryAnswer(deps, decision.id))
    const needs = await readNeeds(db.sql, clock.now())
    // The review is done with; only the Decision is left, and it names its artifact.
    expect(needs.items.map((item) => [item.kind, item.id, item.artifact])).toEqual([
      ['decision', decision.id, artifactId],
    ])
    const answered = value(await answerDecision(deps, { decisionId: decision.id, answer: 'winston' }))
    expect(answered.issue).toMatchObject({ state: 'working' })
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
    expect((await eventsOf(issueId)).filter((kind) => kind === 'answered' || kind === 'verdict_given')).toEqual([
      'verdict_given',
      'answered',
    ])
  })

  test('Needs lists the review and its Decision together until the verdict is given', async () => {
    const { issueId, artifactId } = await reviewed()
    const { decision } = await ask(issueId)
    value(await tryAnswer(deps, decision.id))
    const before = await readNeeds(db.sql, clock.now())
    expect(before.items.map((item) => [item.kind, item.id, item.artifact]).sort()).toEqual(
      [
        ['decision', decision.id, artifactId],
        ['review', artifactId, null],
      ].sort(),
    )
    await verdictOf(artifactId)
    expect((await readNeeds(db.sql, clock.now())).items.map((item) => item.kind)).toEqual(['decision'])
  })

  test('a Decision whose review wait ends by cancel is withdrawn', async () => {
    const { issueId } = await reviewed()
    const { decision } = await ask(issueId)
    await record(issueId, 'cancelled', { kind: 'cancelled', payload: { reason: 'no longer wanted' }, actor: 'owner' })
    expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'withdrawn' })
  })
})

describe('errands', () => {
  const APPROVE = {
    summary: 'Approve the App Store build',
    need: 'hands',
    host: 'portal',
    tried: 'looked for an API key route: none',
  }
  const raise = async (issueId: IssueId, raw: Record<string, unknown> = APPROVE) =>
    value(await raiseErrand(deps, { issueId, attempt: 1, raw }))
  const pageCount = async () => rows('checkpoint_pages')

  test('raised by the lead: the Issue waits, nobody is paged and the owner does not see it', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    expect(raised).toMatchObject({ result: 'applied', issue: { state: 'waiting', waitReason: 'errand' } })
    expect(await raise(issueId)).toMatchObject({ result: 'replayed' })
    expect(await rows('errands')).toBe(1)
    expect(await pageCount()).toBe(0)
    expect((await readNeeds(db.sql, clock.now())).items).toEqual([])
    expect(raised.errand.reachedOwnerAt).toBeNull()
  })

  test('the steward’s Errand is not raised past an event that arrived after it read the stall', async () => {
    const issueId = await workingIssue()
    await record(issueId, 'stalled', {
      kind: 'stalled',
      payload: { attempt: 1, cause: 'blocked', detail: 'the certificate expired' },
      actor: 'lead',
    })
    const [{ version: read }] = await db.sql`SELECT version FROM factory.issues WHERE id = ${issueId}`
    await record(issueId, 'told', { kind: 'noted', payload: { text: 'renewed already' }, actor: 'owner' })
    const stale = await raiseErrand(deps, { issueId, attempt: 1, raw: APPROVE, stall: { version: read } })
    expect(errorOf(stale).kind).toBe('version_conflict')
    expect(await rows('errands')).toBe(0)
    const fresh = value(await raiseErrand(deps, { issueId, attempt: 1, raw: APPROVE, stall: { version: read + 1 } }))
    expect(fresh).toMatchObject({ result: 'applied', issue: { state: 'waiting', waitReason: 'errand' } })
    expect((await eventsOf(issueId)).at(-1)).toBe('errand_raised')
  })

  test('a root step for the MacBook is raised and reaches the owner by rule, without the screen model', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId, {
      summary: 'Install the launchd daemon and sysctl',
      need: 'hands',
      tried: 'looked for a way without root: none',
      cmd: 'op read "op://Private/mac-mini-server/password" --account <account> | sudo -S make install-daemon',
      host: 'macbook',
    })
    expect(raised).toMatchObject({ result: 'applied' })
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])
    expect(screenCalls).toEqual([])
    expect(await pageCount()).toBe(1)
  })

  test('his done with a look: a check that still sees it keeps the Errand open and says what it printed', async () => {
    let exit = 1
    const looked = { ...deps, checks: { run: async () => ({ exit, timedOut: false, output: 'still old' }) } }
    const issueId = await workingIssue()
    const raised = value(
      await raiseErrand(looked, { issueId, attempt: 1, raw: { ...APPROVE, doneWhen: 'test -f done' } }),
    )
    value(await screenErrands(looked))
    const kept = value(await finishErrand(looked, { errandId: raised.errand.id, note: null, look: true }))
    expect(kept).toMatchObject({ result: 'applied', check: { exit: 1, output: 'still old' } })
    expect(kept.errand.doneAt).toBeNull()
    // without the look his done stands, today's way
    const closed = value(await finishErrand(looked, { errandId: raised.errand.id, note: null }))
    expect(closed.errand.doneAt).not.toBeNull()
    const again = value(
      await raiseErrand(looked, {
        issueId,
        attempt: 1,
        raw: { ...APPROVE, summary: 'Sign the other build', doneWhen: 'test -f other' },
      }),
    )
    value(await screenErrands(looked))
    exit = 0
    const agreed = value(await finishErrand(looked, { errandId: again.errand.id, note: null, look: true }))
    expect(agreed.errand.doneAt).not.toBeNull()
  })

  test('a pass reaches the owner: visible, paged once, replay safe, and the owner finishes it', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])
    expect(value(await screenErrands(deps))).toEqual([])
    expect(screenCalls).toEqual([{ errand: raised.errand.id, key: key('factory-errand', raised.errand.id, 1) }])
    expect(await pageCount()).toBe(1)
    expect((await readNeeds(db.sql, clock.now())).items).toMatchObject([
      { kind: 'errand', judge: 'a person must approve it' },
    ])
    expect(value(await sendDuePages(deps)).sent).toEqual([key('page', 'errand', raised.errand.id)])

    const done = value(await finishErrand(deps, { errandId: raised.errand.id, note: 'approved' }))
    expect(done).toMatchObject({
      result: 'applied',
      errand: { doneNote: 'approved', screenBy: 'judge' },
      issue: { state: 'working' },
    })
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
    expect(value(await finishErrand(deps, { errandId: raised.errand.id, note: null }))).toMatchObject({
      result: 'replayed',
    })
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
  })

  test('two closes at once are one close: the second is a replay', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    const close = () => finishErrand(deps, { errandId: raised.errand.id, note: null, outcome: 'not_needed' })
    // the Errand's row is held until both closes wait on it
    const closes = await db.sql.begin(async (tx) => {
      await tx`SELECT 1 FROM factory.errands WHERE id = ${raised.errand.id} FOR UPDATE`
      const both = [close(), close()]
      await Bun.sleep(300)
      return { both }
    })
    const results = (await Promise.all(closes.both)).map((result) => value(result).result)
    expect(results.toSorted()).toEqual(['applied', 'replayed'])
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
  })

  /** waits until `n` backends wait on a lock, or `work` has settled: the state the race needs, not a time */
  const untilWaiting = async (n: number, work: Promise<unknown>): Promise<void> => {
    let settled = false
    const mark = () => {
      settled = true
    }
    work.then(mark, mark)
    for (;;) {
      const [row] = await db.sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock'`
      if (settled || (row as { n: number }).n >= n) return
      await Bun.sleep(10)
    }
  }

  test('a raise that meets an Errand closing under it does not wait on the closed one', async () => {
    const first = await workingIssue()
    const second = await workingIssue()
    const open = await raise(first)
    const racing = await db.sql.begin(async (tx) => {
      await tx`SELECT 1 FROM factory.errands WHERE id = ${open.errand.id} FOR UPDATE`
      const close = finishErrand(deps, { errandId: open.errand.id, note: null })
      await untilWaiting(1, close)
      const join = raiseErrand(deps, { issueId: second, attempt: 1, raw: APPROVE })
      await untilWaiting(2, join)
      return { close, join }
    })
    expect(value(await racing.close).result).toBe('applied')
    const joined = await racing.join
    expect(joined.ok && joined.value.result === 'joined').toBe(false)
    expect(await db.sql`SELECT 1 FROM factory.errand_joins WHERE errand_id = ${open.errand.id}`).toHaveLength(0)
  })

  test('an Errand the recheck withdraws is closed by the loop as not needed, never as the owner’s done', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    await db.sql`UPDATE factory.errands SET reached_owner_at = ${clock.now()} WHERE id = ${raised.errand.id}`
    clock.set(new Date(clock.now().getTime() + 48 * 3_600_000))
    await record(issueId, 'cancelled', { kind: 'cancelled', payload: { reason: 'not wanted' }, actor: 'owner' })

    expect(value(await recheckOpen({ ...deps, recheckAfterMs: 3_600_000 }))).toMatchObject([{ outcome: 'withdrawn' }])
    const [row] = await db.sql`SELECT closed_by, closed_kind FROM factory.errands WHERE id = ${raised.errand.id}`
    expect(row).toEqual({ closed_by: 'loop', closed_kind: 'not_needed' })
  })

  test('the orchestrator closes an Errand only as done and with evidence, recorded as itself', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])

    const bare = await finishErrand(deps, { errandId: raised.errand.id, note: 'did it', by: 'orchestrator' })
    expect(bare).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    const needless = await finishErrand(deps, {
      errandId: raised.errand.id,
      note: null,
      outcome: 'not_needed',
      by: 'orchestrator',
      confirmedBy: 'the operator',
    })
    expect(needless).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    expect(value(await raiseErrandRead(raised.errand.id)).doneAt).toBeNull()

    // an approval Errand is the owner's yes: his delegate does not give it
    await db.sql`UPDATE factory.errands SET need = 'approval' WHERE id = ${raised.errand.id}`
    const approval = await finishErrand(deps, {
      errandId: raised.errand.id,
      note: null,
      by: 'orchestrator',
      confirmedBy: 'the operator',
    })
    expect(approval).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    // an approval by rule that has no stored need yet (the checkpoints pass has not reached it) is the same
    await db.sql`
      UPDATE factory.errands SET need = NULL, command = 'ssh mini ''make -C ~/gate deploy-release SHA=feedbeef'''
      WHERE id = ${raised.errand.id}`
    expect(
      await finishErrand(deps, {
        errandId: raised.errand.id,
        note: null,
        by: 'orchestrator',
        confirmedBy: 'the operator',
      }),
    ).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    await db.sql`UPDATE factory.errands SET need = 'hands', command = NULL WHERE id = ${raised.errand.id}`

    const done = value(
      await finishErrand(deps, {
        errandId: raised.errand.id,
        note: 'archive moved',
        by: 'orchestrator',
        confirmedBy: 'the MacBook operator, who listed the folder',
      }),
    )
    expect(done).toMatchObject({
      result: 'applied',
      errand: {
        closedBy: 'orchestrator',
        closedKind: 'done',
        doneNote: 'confirmed by the MacBook operator, who listed the folder · archive moved',
      },
    })
    const events = await db.sql`
      SELECT kind, actor FROM factory.issue_events WHERE issue_id = ${issueId} AND kind IN ('errand_done', 'noted') ORDER BY id`
    expect(events.filter((e: { kind: string }) => e.kind === 'errand_done')).toMatchObject([{ actor: 'orchestrator' }])
    expect(events.some((e: { actor: string }) => e.actor === 'owner')).toBe(false)
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
  })

  test('a member closes an Errand only as done and with evidence, recorded as itself; its turn-back is its own too', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])
    const bare = await finishErrand(deps, { errandId: raised.errand.id, note: 'did it', by: 'team:queue-manager' })
    expect(bare).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    const done = value(
      await finishErrand(deps, {
        errandId: raised.errand.id,
        note: null,
        by: 'team:queue-manager',
        confirmedBy: 'the merged pull request',
      }),
    )
    expect(done).toMatchObject({
      result: 'applied',
      errand: { closedBy: 'team:queue-manager', closedKind: 'done', doneNote: 'confirmed by the merged pull request' },
    })
    const events = await db.sql`
      SELECT kind, actor FROM factory.issue_events WHERE issue_id = ${issueId} AND kind IN ('errand_done', 'noted') ORDER BY id`
    expect(events.filter((e: { kind: string }) => e.kind === 'errand_done')).toMatchObject([
      { actor: 'team:queue-manager' },
    ])
    expect(events.some((e: { actor: string }) => e.actor === 'owner')).toBe(false)

    const other = await workingIssue()
    const second = await raise(other)
    value(await screenErrands(deps))
    const turned = value(
      await turnBackErrand(deps, { errandId: second.errand.id, note: 'run it yourself', by: 'team:basalt-maintainer' }),
    )
    expect(turned).toMatchObject({ errand: { closedBy: 'team:basalt-maintainer', closedKind: 'turned_back' } })
  })

  test("a member's turn-back declines the same need, a lead's close does not", async () => {
    const held = await raise(await workingIssue())
    value(await screenErrands(deps))
    value(await turnBackErrand(deps, { errandId: held.errand.id, note: 'run it yourself', by: 'team:queue-manager' }))
    const again = await raiseErrand(deps, { issueId: await workingIssue(), attempt: 1, raw: APPROVE })
    expect(errorOf(again)).toMatchObject({ detail: expect.stringContaining('turned this same need back') })

    const other = { ...APPROVE, summary: 'Press the button on the router' }
    const issueId = await workingIssue()
    const closed = await raise(issueId, other)
    const done = await finishErrand(deps, {
      errandId: closed.errand.id,
      note: 'the router came back by itself',
      outcome: 'not_needed',
      by: 'lead',
      issue: issueId,
    })
    expect(done).toMatchObject({ ok: true, value: { errand: { closedBy: 'lead', closedKind: 'not_needed' } } })
    expect((await raise(await workingIssue(), other)).result).toBe('applied')
  })

  test('the owner answers an Errand: the wait ends, every Issue hears his words, and it is not raised again', async () => {
    const issueId = await workingIssue()
    const joiner = await workingIssue()
    const raised = await raise(issueId)
    expect(await raise(joiner)).toMatchObject({ result: 'joined' })
    const answer = (patch: Record<string, unknown>) =>
      finishErrand(deps, {
        errandId: raised.errand.id,
        note: 'Which build do you mean?',
        outcome: 'answered',
        ...patch,
      })

    expect(await answer({ note: ' ' })).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    expect(await answer({ by: 'lead', issue: issueId })).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    expect(await answer({ by: 'team:queue-manager' })).toMatchObject({ ok: false, error: { kind: 'invalid' } })

    expect(value(await answer({}))).toMatchObject({
      errand: { closedKind: 'not_needed', closedBy: 'owner', answered: true, doneNote: 'Which build do you mean?' },
      issue: { state: 'working' },
    })
    for (const id of [issueId, joiner]) {
      const [done] = await db.sql`
        SELECT payload->>'answered' AS answered FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'errand_done'`
      expect(done.answered).toBe(
        `The owner answers the Errand "${APPROVE.summary}": Which build do you mean? The step itself was not done.`,
      )
    }

    // the same attempt's repeat is a replay; another Issue's raise of the same sentence is refused with his words
    expect(await raise(issueId)).toMatchObject({ result: 'replayed' })
    const again = await raiseErrand(deps, { issueId: await workingIssue(), attempt: 1, raw: APPROVE })
    expect(JSON.stringify(errorOf(again))).toContain('answered on')
    expect(JSON.stringify(errorOf(again))).toContain('Which build do you mean?')
    expect(await rows('errands')).toBe(1)
  })

  test('an answered request is refused again with his words, and a new key gets past it', async () => {
    const ask = (raw: Record<string, unknown> = {}) =>
      requestErrand(deps, { raw: { source: 'ask-human', text: 'Restart the mini now', need: 'hands', ...raw } })
    const made = value(await ask())
    value(await finishErrand(deps, { errandId: made.errand.id, note: 'Which one?', outcome: 'answered' }))
    expect(JSON.stringify(errorOf(await ask()))).toContain('Which one?')
    expect(value(await ask({ key: 'mini-restart' }))).toMatchObject({ result: 'applied' })
  })

  test("an answer is quoted to an open repo from an open repo's Errand only", async () => {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('example', 'example', 'file', '{}'), ('open-b', 'open-b', 'file', '{}'),
        ('closed-c', 'closed-c', 'file', '{"work": true}')`
    const answered = async (source: string, command: string) => {
      const made = value(
        await requestErrand(deps, { raw: { source, text: `Run it for ${source}`, command, need: 'place' } }),
      )
      value(await finishErrand(deps, { errandId: made.errand.id, note: `words of ${source}`, outcome: 'answered' }))
    }
    await answered('agent:open-b', 'make open-step')
    await answered('agent:closed-c', 'make closed-step')
    const again = async (cmd: string) =>
      raiseErrand(deps, {
        issueId: await workingIssue(),
        attempt: 1,
        raw: { summary: 'Say what to do', need: 'place', tried: 'looked: none', cmd },
      })

    expect(JSON.stringify(errorOf(await again('make open-step')))).toContain('words of agent:open-b')
    expect(value(await again('make closed-step'))).toMatchObject({ result: 'applied' })
  })

  test("the orchestrator relays the owner's answer with no confirmedBy, and the lead reads that it was relayed", async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    value(
      await finishErrand(deps, {
        errandId: raised.errand.id,
        note: 'Ship it on Sunday',
        outcome: 'answered',
        by: 'orchestrator',
      }),
    )
    const [done] = await db.sql`
      SELECT payload->>'answered' AS answered FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(done.answered).toContain('(relayed by the orchestrator): Ship it on Sunday')
  })

  test("a lead closes its own Issue's Errand as not_needed with a note, recorded as the lead's; another Issue's is refused", async () => {
    const issueId = await workingIssue()
    const other = await workingIssue()
    const raised = await raise(issueId)
    const close = (patch: Record<string, unknown>) =>
      finishErrand(deps, {
        errandId: raised.errand.id,
        note: 'the build is on TestFlight already',
        by: 'lead',
        ...patch,
      })

    // a done is the owner's hands; a close with no note, or naming no Issue, is a bad form
    expect(await close({ issue: issueId })).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    expect(await close({ issue: issueId, outcome: 'done' })).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    expect(await close({ issue: issueId, outcome: 'not_needed', note: ' ' })).toMatchObject({
      ok: false,
      error: { kind: 'invalid' },
    })
    expect(await close({ outcome: 'not_needed' })).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    // another Issue's Errand is not its to close
    expect(await close({ issue: other, outcome: 'not_needed' })).toMatchObject({
      ok: false,
      error: { kind: 'not_yours' },
    })
    expect(value(await raiseErrandRead(raised.errand.id)).doneAt).toBeNull()

    const done = value(await close({ issue: issueId, outcome: 'not_needed' }))
    expect(done).toMatchObject({
      result: 'applied',
      errand: { closedBy: 'lead', closedKind: 'not_needed', doneNote: 'the build is on TestFlight already' },
      issue: { state: 'working' },
    })
    const events = await db.sql`
      SELECT kind, actor FROM factory.issue_events WHERE issue_id = ${issueId} AND kind IN ('errand_done', 'noted') ORDER BY id`
    expect(events.map((e: { actor: string }) => e.actor)).toEqual(['factory', 'factory'])
    // a replay is the same answer, and still only its own Issue's
    expect(await close({ issue: issueId, outcome: 'not_needed' })).toMatchObject({
      ok: true,
      value: { result: 'replayed' },
    })
    expect(await close({ issue: other, outcome: 'not_needed' })).toMatchObject({
      ok: false,
      error: { kind: 'not_yours' },
    })
  })

  test('the Console brings a matter back with his words alone: a command or a check from its door is refused', async () => {
    const TOKENS = { owner: 'owner-token-0123456789', console: 'console-token-0123456789' }
    const app = createApp({
      tokens: TOKENS,
      health: {
        read: async () => healthOf({ version: 'test', databaseFailure: null, tickAt: null, queueMovedAt: null }),
      },
      checkpoints: checkpointUses(deps),
      log: () => {},
    })
    const call = (path: string, token: string, body: unknown) =>
      app.handle(
        new Request(`http://localhost${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
    const { errand } = await raise(await workingIssue())
    expect((await call(`/v1/errands/${errand.id}/done`, TOKENS.owner, { note: 'did it' })).status).toBe(200)

    const path = `/v1/errands/${errand.id}/return`
    for (const extra of [{ doneWhen: 'true' }, { cmd: 'true' }, { host: 'any' }, { tried: 'x' }])
      expect((await call(path, TOKENS.console, { say: 'It still beeps', ...extra })).status).toBe(403)
    expect((await call(path, TOKENS.console, { say: 'It still beeps' })).status).toBe(200)
  })

  test("over HTTP a lead lists Errands and closes its Issue's as not_needed; another Issue's is 403, a done is 422, and the owner is never counted", async () => {
    const TOKENS = { owner: 'owner-token-0123456789', agent: 'agent-token-0123456789' }
    const app = createApp({
      tokens: TOKENS,
      health: {
        read: async () => healthOf({ version: 'test', databaseFailure: null, tickAt: null, queueMovedAt: null }),
      },
      checkpoints: checkpointUses(deps),
      log: () => {},
    })
    const call = (method: string, path: string, token: string, body?: unknown) =>
      app.handle(
        new Request(`http://localhost${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      )
    const issueId = await workingIssue()
    const other = await workingIssue()
    const raised = await raise(issueId)
    const path = `/v1/errands/${raised.errand.id}/done`

    const listed = await call('GET', '/v1/errands?open=yes', TOKENS.agent)
    expect(listed.status).toBe(200)
    expect(((await listed.json()) as { errands: { id: string }[] }).errands.map((e) => e.id)).toEqual([
      raised.errand.id,
    ])

    const notes = { note: 'the build is on TestFlight already', outcome: 'not_needed' }
    expect((await call('POST', path, TOKENS.agent, { ...notes, issue: other })).status).toBe(403)
    expect((await call('POST', path, TOKENS.agent, { note: 'did it', issue: issueId })).status).toBe(422)
    expect((await call('POST', path, TOKENS.agent, { outcome: 'not_needed', issue: issueId })).status).toBe(422)
    expect((await call('POST', path, TOKENS.agent, notes)).status).toBe(422)
    const closed = await call('POST', path, TOKENS.agent, { ...notes, issue: issueId })
    expect(closed.status).toBe(200)
    expect(await closed.json()).toMatchObject({ errand: { closedBy: 'lead', closedKind: 'not_needed' } })
    const [row] = await db.sql`SELECT closed_by FROM factory.errands WHERE id = ${raised.errand.id}`
    expect(row.closed_by).toBe('lead')

    // a request the lead's session raised names its Issue: that Issue (and no other) closes it, over the agent token
    const made = await call('POST', '/v1/errands/requests', TOKENS.agent, {
      source: 'ask-human',
      need: 'hands',
      text: 'Plug the sensor in',
      issue: issueId,
    })
    expect(made.status).toBe(200)
    const madeId = ((await made.json()) as { errand: { id: string } }).errand.id
    const madePath = `/v1/errands/${madeId}/done`
    expect((await call('POST', madePath, TOKENS.agent, { ...notes, issue: other })).status).toBe(403)
    expect((await call('POST', madePath, TOKENS.agent, { ...notes, issue: issueId })).status).toBe(200)
  })

  test("a request a lead's session raised joins its Issue: that Issue closes it as not_needed, another Issue or none cannot", async () => {
    const issueId = await workingIssue()
    const other = await workingIssue()
    const made = value(
      await requestErrand(deps, {
        raw: { source: 'ask-human', need: 'hands', text: 'Plug the sensor in' },
        issue: issueId,
      }),
    )
    const close = (issue: IssueId) =>
      finishErrand(deps, {
        errandId: made.errand.id,
        note: 'the owner has the sensor',
        outcome: 'not_needed',
        by: 'lead',
        issue,
      })
    expect(await close(other)).toMatchObject({ ok: false, error: { kind: 'not_yours' } })
    expect(await close(issueId)).toMatchObject({
      ok: true,
      value: { errand: { closedBy: 'lead', closedKind: 'not_needed' } },
    })

    const bare = value(
      await requestErrand(deps, { raw: { source: 'ask-human', need: 'hands', text: 'Check the router' } }),
    )
    expect(
      await finishErrand(deps, {
        errandId: bare.errand.id,
        note: 'not needed',
        outcome: 'not_needed',
        by: 'lead',
        issue: issueId,
      }),
    ).toMatchObject({ ok: false, error: { kind: 'not_yours' } })
    expect(
      await requestErrand(deps, {
        raw: { source: 'ask-human', need: 'hands', text: 'Reboot the switch' },
        issue: 'issue_999999' as IssueId,
      }),
    ).toMatchObject({ ok: false, error: { kind: 'unknown_issue' } })
  })

  test("a lead's request that matches an open Errand joins it, and its Issue may close it", async () => {
    const issueId = await workingIssue()
    const first = value(
      await requestErrand(deps, { raw: { source: 'ask-human', need: 'hands', text: 'Plug the sensor in' } }),
    )
    // the same first line with a different detail is not a replay: it matches the open Errand, which it joins
    const matched = value(
      await requestErrand(deps, {
        raw: { source: 'ask-human', need: 'hands', text: 'Plug the sensor in\nthe back panel' },
        issue: issueId,
      }),
    )
    expect(matched).toMatchObject({ result: 'joined', errand: { id: first.errand.id } })
    expect(
      await finishErrand(deps, {
        errandId: first.errand.id,
        note: 'the owner has the sensor',
        outcome: 'not_needed',
        by: 'lead',
        issue: issueId,
      }),
    ).toMatchObject({ ok: true, value: { errand: { closedBy: 'lead', closedKind: 'not_needed' } } })
  })

  test('a lead closes an Errand its Issue joined', async () => {
    const issueId = await workingIssue()
    const joiner = await workingIssue()
    const raised = await raise(issueId)
    await deps.uow.run(async ({ errands }) =>
      ok(
        await errands.joinErrand({
          errandId: raised.errand.id,
          issueId: joiner,
          attempt: 1,
          joinedAt: clock.now(),
          key: key('join', raised.errand.id, joiner),
        }),
      ),
    )
    const done = await finishErrand(deps, {
      errandId: raised.errand.id,
      note: 'not needed after all',
      outcome: 'not_needed',
      by: 'lead',
      issue: joiner,
    })
    expect(done).toMatchObject({ ok: true, value: { errand: { closedBy: 'lead' } } })
  })

  test('a request a lead closes is in the band of requests closed without the owner', async () => {
    const joiner = await workingIssue()
    const made = value(
      await requestErrand(deps, { raw: { source: 'test-agent', need: 'hands', text: 'Plug the sensor in' } }),
    )
    await deps.uow.run(async ({ errands }) =>
      ok(
        await errands.joinErrand({
          errandId: made.errand.id,
          issueId: joiner,
          attempt: 1,
          joinedAt: clock.now(),
          key: key('join', made.errand.id, joiner),
        }),
      ),
    )
    const before = new Date(clock.now().getTime() - 1000)
    value(
      await finishErrand(deps, {
        errandId: made.errand.id,
        note: 'it is plugged in already',
        outcome: 'not_needed',
        by: 'lead',
        issue: joiner,
      }),
    )
    const band = (await readSince(db.sql, { now: clock.now(), since: before })).categories.errands
    expect(band.items.map((item) => item.title)).toEqual(['Plug the sensor in (no longer needed)'])
  })

  test('turned away by the screen: the wait ends, the lead hears why, nothing is paged', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    screenAnswer = () => ok({ verdict: 'turn_away', reason: 'a token can do this' })
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'turned_away' }])
    const errand = value(await raiseErrandRead(raised.errand.id))
    expect(errand).toMatchObject({ doneNote: 'a token can do this', screenBy: 'judge' })
    expect(errand.turnedAwayAt).not.toBeNull()
    expect(await eventsOf(issueId)).toContain('errand_done')
    const [event] = await db.sql`
      SELECT actor, payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(event).toMatchObject({
      actor: 'judge',
      payload: { errand: raised.errand.id, turnedAway: 'a token can do this' },
    })
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
    expect(await pageCount()).toBe(0)
    expect((await readNeeds(db.sql, clock.now())).items).toEqual([])
    expect(value(await screenErrands(deps))).toEqual([])
  })

  describe('a request from ask-human', () => {
    const ask = async (text: string, command: string | null = null) =>
      value(
        await requestErrand(deps, {
          raw: { source: 'ask-human', need: 'hands', text, ...(command ? { command } : {}) },
        }),
      )

    test('waits for the screen like a lead Errand: held out of Needs-you, then reaches the owner without a page', async () => {
      const made = await ask('Approve the sign-in dialog on the MacBook')
      expect(made.errand.reachedOwnerAt).toBeNull()
      expect((await readNeeds(db.sql, clock.now())).items).toEqual([])
      expect(value(await screenErrands(deps))).toEqual([{ errand: made.errand.id, outcome: 'reached_owner' }])
      expect(screenCalls).toEqual([{ errand: made.errand.id, key: key('factory-errand', made.errand.id, 1) }])
      expect(await pageCount()).toBe(0)
      expect((await readNeeds(db.sql, clock.now())).items).toMatchObject([
        { kind: 'errand', id: made.errand.id, issue: null, judge: 'a person must approve it', source: 'ask-human' },
      ])
    })

    describe('one need raised from two sources reaches the owner once', () => {
      const countErrands = () => rows('errands')
      const refusalCount = async (rule: string): Promise<number> => {
        const [row] = await db.sql`SELECT count(*)::int AS n FROM factory.errand_refusals WHERE rule = ${rule}`
        return (row as { n: number }).n
      }
      const bunAsk = {
        source: 'ask-human',
        need: 'hands',
        key: 'bun15-removable-volumes',
        text: 'Mini: bun und externe Platte: bitte erlauben\nDas Bun-Upgrade hat die Freigabe verworfen (docs/external-ssd.md). Bis dahin meldet der Heartbeat die Platte als nicht lesbar.',
        check: "tail -40 ~/Library/Logs/devhost-health.log | grep -q 'external volume present'",
      }
      const bunAgent = {
        source: 'agent-dotfiles-8468',
        need: 'hands',
        text: "Click Allow on bun's Removable Volumes prompt on the mini's screen\nbun's read of /Volumes/EXT/.volume-gate raises the prompt.",
        command:
          '/opt/homebrew/Cellar/bun/1.5.0/bin/bun -e \'require("fs").readFileSync("/Volumes/EXT/.volume-gate")\'',
        check: "grep 'disk ok' ~/Library/Logs/devhost-health.log | tail -n 1 | grep -q 'external volume present'",
      }

      test('a request that names the same references as an open one joins it, under other keys and words', async () => {
        const first = value(await requestErrand(deps, { raw: bunAsk }))
        const second = value(await requestErrand(deps, { raw: bunAgent }))
        expect(second).toMatchObject({ result: 'joined', errand: { id: first.errand.id } })
        expect(await countErrands()).toBe(1)
      })

      test('a different command or a key of its own is a new need', async () => {
        const first = value(await requestErrand(deps, { raw: bunAgent }))
        const other = value(
          await requestErrand(deps, {
            raw: {
              ...bunAgent,
              command: 'launchctl kickstart gui/501/bun-mirror',
              check: 'test -f /tmp/bun-mirror.ok',
            },
          }),
        )
        expect(other.result).toBe('applied')
        expect(other.errand.id).not.toBe(first.errand.id)
      })

      test('a key of its own, against another key, is a new need', async () => {
        value(await requestErrand(deps, { raw: bunAsk }))
        const keyed = value(await requestErrand(deps, { raw: { ...bunAgent, key: 'bun-other-step' } }))
        expect(keyed.result).toBe('applied')
      })

      test('an Errand the owner marked done within 48 hours turns the same need back, with when and by whom', async () => {
        const first = value(
          await requestErrand(deps, {
            raw: {
              ...bunAsk,
              check: undefined,
              text: `${bunAsk.text}\nreads /Volumes/EXT/.volume-gate and ~/Library/Logs/devhost-health.log`,
            },
          }),
        )
        clock.advance(60_000)
        await finishErrand(deps, { errandId: first.errand.id, note: 'I did that', outcome: 'done', by: 'owner' })
        clock.advance(60_000)
        const again = await requestErrand(deps, { raw: bunAgent })
        expect(again).toMatchObject({ ok: false, error: { kind: 'invalid' } })
        expect(JSON.stringify(again)).toContain(first.errand.id)
        expect(JSON.stringify(again)).toContain(`${dayWords('2026-03-01')}, 12:01 by owner`)
        expect(await refusalCount('recently_done')).toBe(1)
        clock.advance(49 * 3_600_000)
        expect(value(await requestErrand(deps, { raw: bunAgent })).result).toBe('applied')
      })

      test('a key of its own gets past a done Errand that carried none', async () => {
        const first = value(await requestErrand(deps, { raw: bunAgent }))
        await finishErrand(deps, { errandId: first.errand.id, note: 'I did that', outcome: 'done', by: 'owner' })
        const evidence = {
          summary: 'The third App ID still lacks the tick',
          detail: 'The signed build proves it for /Volumes/EXT/.volume-gate and ~/Library/Logs/devhost-health.log',
          need: 'hands' as const,
          host: 'portal' as const,
          tried: 'built and read the signature',
        }
        const issueId = await workingIssue()
        const unkeyed = await raiseErrand(deps, { issueId, attempt: 1, raw: evidence })
        expect(unkeyed).toMatchObject({ ok: false, error: { kind: 'invalid' } })
        const keyed = value(
          await raiseErrand(deps, { issueId, attempt: 1, raw: { ...evidence, needKey: 'third-app-id' } }),
        )
        expect(keyed.result).toBe('applied')
      })

      test('the same command asked again after its done is a new run, not turned back', async () => {
        const first = value(await requestErrand(deps, { raw: { ...bunAgent, check: undefined } }))
        await finishErrand(deps, { errandId: first.errand.id, note: 'ran it', outcome: 'done', by: 'owner' })
        expect(value(await requestErrand(deps, { raw: { ...bunAgent, check: undefined } })).result).toBe('applied')
      })

      test('a lead Errand on the need of one marked done is turned back too', async () => {
        const issueId = await workingIssue()
        const key = 'draw-bucket-key'
        const made = value(
          await requestErrand(deps, {
            raw: {
              source: 'plan-draw',
              need: 'secret',
              where: 'macbook',
              key,
              text: 'Draw: bucket key (2 min, MacBook, Touch ID)\nThe command creates the key basalt-ui-draw-prod under draw/prod/: save B2_KEY_ID and B2_APP_KEY in the item basalt-ui-draw.',
              command: 'b2 key create --name-prefix draw/prod/ basalt-ui-draw-prod listBuckets',
            },
          }),
        )
        await finishErrand(deps, {
          errandId: made.errand.id,
          note: 'answered on the MacBook',
          outcome: 'done',
          by: 'owner',
        })
        clock.advance(8 * 3_600_000)
        const raised = await raiseErrand(deps, {
          issueId,
          attempt: 1,
          raw: {
            summary: 'Create a Backblaze key for Draw and save it to 1Password',
            detail:
              'In the Backblaze console create an application key named basalt-ui-draw-prod with name prefix draw/prod/. Put the key id into op://vps/basalt-ui-draw/B2_KEY_ID and the key into B2_APP_KEY.',
            need: 'secret',
            host: 'portal',
            tried: 'looked for a key on the mini',
            check: 'secrets-run read op://vps/basalt-ui-draw/B2_APP_KEY prints a value',
          },
        })
        expect(raised).toMatchObject({ ok: false, error: { kind: 'invalid' } })
        expect(JSON.stringify(raised)).toContain(made.errand.id)
        expect(await refusalCount('recently_done')).toBe(1)
      })

      test('the same key asked again within the settle replaces the first before it reaches the owner', async () => {
        const reseal = {
          source: 'ask-human',
          need: 'secret',
          where: 'macbook',
          key: 'secrets-reseal-d1810b8a14',
          text: 'Seal dam-* refs for the mini',
        }
        const first = value(
          await requestErrand(deps, {
            raw: { ...reseal, command: 'git -C ~/dotfiles-private pull --ff-only && make secrets-seed-new' },
          }),
        )
        clock.advance(17_000)
        expect(value(await screenErrands(deps))).toEqual([])
        const second = value(
          await requestErrand(deps, {
            raw: {
              ...reseal,
              command: 'export SSH_AUTH_SOCK=x; git -C ~/dotfiles-private pull --ff-only && make secrets-seed-new',
            },
          }),
        )
        expect(second.superseded).toEqual([first.errand.id])
        clock.advance(KEYED_SETTLE_MS)
        expect(value(await screenErrands(deps))).toEqual([{ errand: second.errand.id, outcome: 'reached_owner' }])
        expect(value(await raiseErrandRead(first.errand.id)).reachedOwnerAt).toBeNull()
      })
    })

    test('one an agent can do is turned away with the reason, as the Errand note', async () => {
      const made = await ask('Merge the pull request', 'gh pr merge 12')
      screenAnswer = () => ok({ verdict: 'turn_away', reason: 'gh can merge it with a token' })
      expect(value(await screenErrands(deps))).toEqual([{ errand: made.errand.id, outcome: 'turned_away' }])
      expect(value(await raiseErrandRead(made.errand.id))).toMatchObject({
        doneNote: 'gh can merge it with a token',
        closedKind: 'turned_away',
        screenBy: 'judge',
      })
      expect((await readNeeds(db.sql, clock.now())).items).toEqual([])
    })

    test('a MacBook command reaches the screen as fields of its own, and a pass reaches the owner', async () => {
      const made = await requestErrand(deps, {
        raw: {
          source: 'ask-human',
          need: 'hands',
          text: 'Deploy Tinycast Home Lights',
          command: 'cd ~/SourceRoot/tinycast-extensions && git pull --ff-only && make deploy',
          where: 'macbook',
        },
      }).then(value)
      expect(value(await screenErrands(deps))).toEqual([{ errand: made.errand.id, outcome: 'reached_owner' }])
      expect(screenShown[0]).toMatchObject({
        detail: null,
        command: 'cd ~/SourceRoot/tinycast-extensions && git pull --ff-only && make deploy',
        host: 'macbook',
        need: 'place',
      })
    })

    test('a long MacBook request reaches the screen whole, its command beside its words', async () => {
      const made = await requestErrand(deps, {
        raw: {
          source: 'ask-human',
          need: 'hands',
          text: `Deploy it\n${'x'.repeat(3800)}`,
          command: `make deploy # ${'y'.repeat(1500)}`,
          where: 'macbook',
        },
      }).then(value)
      expect(value(await screenErrands(deps))).toEqual([{ errand: made.errand.id, outcome: 'reached_owner' }])
      expect(screenShown[0]?.host).toBe('macbook')
      expect(screenShown[0]?.command).toContain('make deploy')
      expect(screenShown[0]?.detail).toContain('x'.repeat(3800))
    })

    test('the first look by rule turns away a plain command without calling the screen', async () => {
      const made = await ask('Run `make deploy` on the host')
      expect(value(await screenErrands(deps))).toEqual([{ errand: made.errand.id, outcome: 'turned_away' }])
      expect(screenCalls).toEqual([])
    })
  })

  test('a rule turns away a command a token can run without calling the screen', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId, {
      summary: 'Run the migration',
      detail: 'Run `make deploy` on the host',
      need: 'hands',
      host: 'portal',
      tried: 'nothing yet',
    })
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'turned_away' }])
    expect(screenCalls).toEqual([])
    const [event] =
      await db.sql`SELECT actor FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(event).toMatchObject({ actor: 'factory' })
    expect(await pageCount()).toBe(0)
  })

  test('a screen that fails three times is held with a backoff, then the owner gets it unscreened', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    screenAnswer = () => err(portError('gone', 'agw is down'))
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'held' }])
    expect(value(await screenErrands(deps))).toEqual([])
    for (const outcome of ['held', 'reached_owner'] as const) {
      clock.set(new Date(clock.now().getTime() + ERRAND_SCREEN_BACKOFF_MS + 1))
      expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome }])
    }
    expect(screenCalls.map((call) => call.key)).toEqual(
      [1, 2, 3].map((n) => key('factory-errand', raised.errand.id, n)),
    )
    expect(value(await raiseErrandRead(raised.errand.id))).toMatchObject({ screenBy: 'failed', screenTries: 3 })
    expect(await pageCount()).toBe(1)
    const needs = await readNeeds(db.sql, clock.now())
    expect(needs.items).toMatchObject([{ kind: 'errand' }])
  })

  test('an Issue that stopped waiting finishes the Errand with no event and no page', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    await record(issueId, 'cancel', { kind: 'cancelled', payload: { reason: 'no longer needed' }, actor: 'owner' })
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'dropped' }])
    expect(screenCalls).toEqual([])
    expect(value(await raiseErrandRead(raised.errand.id))).toMatchObject({
      doneNote: 'No longer needed: the Issue no longer waits for it',
      closedKind: 'not_needed',
      closedBy: 'loop',
    })
    expect(await eventsOf(issueId)).not.toContain('errand_done')
    expect(await pageCount()).toBe(0)
  })

  test('a result that arrives after the owner acted is dropped', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId)
    screenAnswer = () => ok({ verdict: 'turn_away', reason: 'late' })
    // The owner finishes it while the call is out.
    const screen = errandScreen
    errandScreen = async (request, callKey) => {
      value(await finishErrand(deps, { errandId: raised.errand.id, note: 'done by hand' }))
      return screen(request, callKey)
    }
    try {
      expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'dropped' }])
    } finally {
      errandScreen = screen
    }
    expect(value(await raiseErrandRead(raised.errand.id))).toMatchObject({
      doneNote: 'done by hand',
      turnedAwayAt: null,
    })
    expect(await pageCount()).toBe(0)
    expect((await eventsOf(issueId)).filter((kind) => kind === 'errand_done')).toHaveLength(1)
  })

  test('an Errand a host class covers is refused at the raise: nothing is raised and the route is named', async () => {
    const issueId = await workingIssue()
    for (const [summary, route] of [
      ['Mint a door token and set the door route for kuma', 'factory door token new'],
      ['Install exiftool and magick on the mini', 'Makefile target'],
      ['Create the field X on item Y', 'secrets-run put'],
      ['Point the owner at the verdict: the Report does not show in Yours', '--repo software-factory'],
    ] as const) {
      const refused = errorOf(
        await raiseErrand(deps, {
          issueId,
          attempt: 1,
          raw: { summary, need: 'hands', host: 'portal', tried: 'nothing' },
        }),
      )
      expect(refused).toMatchObject({ kind: 'invalid' })
      expect(JSON.stringify(refused)).toContain(route)
    }
    expect(await rows('errands')).toBe(0)
    expect(await eventsOf(issueId)).not.toContain('errand_raised')
  })

  test('what the lead tried is never read by the rule screen as the ask', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId, {
      summary: 'Rotate the OAuth consent in the Google console',
      need: 'hands',
      host: 'portal',
      tried: '`gh api /repos/x` returned 403',
    })
    expect(raised.errand.detail).toBeNull()
    expect(value(await screenErrands(deps))).not.toEqual([{ errand: raised.errand.id, outcome: 'turned_away' }])
  })

  test('the same call twice is one Errand, whatever its summary', async () => {
    const issueId = await workingIssue()
    const first = value(await raiseErrand(deps, { issueId, attempt: 1, raw: APPROVE, call: 'e-1' }))
    const second = value(
      await raiseErrand(deps, { issueId, attempt: 1, raw: { ...APPROVE, summary: 'Another words' }, call: 'e-1' }),
    )
    expect(second).toMatchObject({ result: 'replayed', errand: { id: first.errand.id } })
    expect(await rows('errands')).toBe(1)
  })

  test('an Errand with no summary is refused with the field named', async () => {
    const issueId = await workingIssue()
    expect(
      errorOf(
        await raiseErrand(deps, {
          issueId,
          attempt: 1,
          raw: { detail: 'x', need: 'hands', host: 'portal', tried: 'a command' },
        }),
      ),
    ).toMatchObject({
      kind: 'missing_field',
      fields: ['summary'],
    })
  })
})

const raiseErrandRead = (id: ErrandId) =>
  deps.uow.run(async ({ errands }) => {
    const errand = await errands.errand(id)
    return errand ? ok(errand) : err({ kind: 'not_found', what: 'Errand', id } as const)
  })

describe("the owner's line", () => {
  test('a failed send backs off and is tried again for as long as the checkpoint is open; a delivery is recorded once', async () => {
    const issueId = await workingIssue()
    await ask(issueId)
    value(await tryAnswerOpen(deps))
    sendResult = () => err(portError('gone', 'ntfy answered 503'))
    expect(value(await sendDuePages(deps)).failed).toHaveLength(1)
    // inside its backoff nothing is due
    expect(value(await sendDuePages(deps))).toEqual({ sent: [], failed: [] })
    // a line that stays down for an hour: the page is still there, failing, and still tried
    for (let attempt = 2; attempt <= 12; attempt++) {
      clock.advance(5 * 60_000)
      expect(value(await sendDuePages(deps)).failed).toHaveLength(1)
    }
    const [page] = await db.sql`SELECT attempts, sent_at, error FROM factory.checkpoint_pages`
    expect(page).toMatchObject({ attempts: 12, sent_at: null, error: 'gone: ntfy answered 503' })
    expect(value(await linePages())[0]?.status).toBe('failing')

    // the line comes back: it goes once
    sendResult = () => ok(undefined)
    clock.advance(5 * 60_000)
    expect(value(await sendDuePages(deps)).sent).toHaveLength(1)
    expect(value(await sendDuePages(deps))).toEqual({ sent: [], failed: [] })
    expect(sent).toHaveLength(1)
    expect(value(await linePages())[0]?.status).toBe('sent')
  })

  /** A Decision whose page ntfy took. */
  const pagedDecision = async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    value(await tryAnswerOpen(deps))
    expect(value(await sendDuePages(deps)).sent).toHaveLength(1)
    return { issueId, id: decision.id }
  }

  test('a Decision is cleared once when it is answered, never while open or amended', async () => {
    const { issueId, id } = await pagedDecision()
    await ask(issueId, { question: 'Which logger, pino or winston, should the server use?', recommendation: 'winston' })
    value(await sendDuePages(deps))
    expect(cleared).toEqual([])

    value(await answerDecision(deps, { decisionId: id, answer: 'pino' }))
    value(await sendDuePages(deps))
    value(await sendDuePages(deps))
    expect(cleared).toEqual([id])
  })

  test('a failed clear is tried again, in the quiet hours too', async () => {
    const { id } = await pagedDecision()
    value(await answerDecision(deps, { decisionId: id, answer: 'pino' }))
    clock.set(new Date('2026-03-02T02:00:00Z'))
    clearResult = () => err(portError('gone', 'ntfy answered 503'))
    expect(value(await sendDuePages(deps)).failed).toEqual([{ key: `clear:${id}`, error: 'gone: ntfy answered 503' }])
    clearResult = () => ok(undefined)
    expect(value(await sendDuePages(deps)).failed).toEqual([])
    expect(cleared).toEqual([id])
  })

  const CONSENT = { summary: 'Rotate the OAuth consent', need: 'hands', host: 'portal', tried: 'gh api /repos/x: 403' }

  test('a finished Errand is cleared once; the sitting notice never', async () => {
    const issueId = await workingIssue()
    const { errand } = value(await raiseErrand(deps, { issueId, attempt: 1, raw: CONSENT }))
    value(await lookAtCheckpoints(deps))
    value(
      await deps.uow.run(async ({ checkpoints }) =>
        ok(
          await checkpoints.planPage(
            sittingPage({ consoleUrl: deps.consoleUrl, minutes: 3, at: clock.now() }),
            clock.now(),
          ),
        ),
      ),
    )
    expect(value(await sendDuePages(deps)).sent).toHaveLength(2)
    expect(cleared).toEqual([])
    value(await finishErrand(deps, { errandId: errand.id, note: 'approved' }))
    value(await sendDuePages(deps))
    value(await sendDuePages(deps))
    expect(cleared).toEqual([errand.id])
  })

  /** A paged Errand of an Issue of a building plan. */
  const pagedErrand = async () => {
    const issueId = await workingIssue()
    const { errand } = value(await raiseErrand(deps, { issueId, attempt: 1, raw: CONSENT }))
    value(await lookAtCheckpoints(deps))
    expect(value(await sendDuePages(deps)).sent).toHaveLength(1)
    return { issueId, id: errand.id }
  }

  test('an Errand joined into an open one that sent no page keeps its page until that one is done', async () => {
    const { id } = await pagedErrand()
    const other = await workingIssue()
    const raw = { ...CONSENT, summary: 'Renew the signing certificate', tried: 'no certificate on the mini' }
    const into = value(await raiseErrand(deps, { issueId: other, attempt: 1, raw })).errand.id
    value(await joinErrands(deps, { errandId: id, into, by: 'owner' }))
    value(await lookAtCheckpoints(deps))
    expect(value(await sendDuePages(deps)).sent).toEqual([])
    expect(cleared).toEqual([])

    value(await finishErrand(deps, { errandId: into, note: 'done' }))
    value(await sendDuePages(deps))
    expect(cleared).toEqual([id])
  })

  test('an Errand returned to him keeps the first page until the returned one is done', async () => {
    const { issueId, id } = await pagedErrand()
    value(await turnBackErrand(deps, { errandId: id, note: 'do it yourself', by: 'owner' }))
    const returned = value(
      await returnErrand(deps, { errandId: id, returner: { kind: 'lead', issueId }, tried: 'ran it: 403' }),
    )
    value(await sendDuePages(deps))
    expect(cleared).toEqual([])

    value(await finishErrand(deps, { errandId: returned.errand.id, note: 'done' }))
    value(await sendDuePages(deps))
    value(await sendDuePages(deps))
    expect([...cleared].sort()).toEqual([id].sort())
  })

  const reviewedSpec = {
    kind: 'spec',
    title: 'The queue spec',
    content: '# Queue\n\n## Build\n\nIt.\n\n## Decided\n\nIt: why.',
  }
  const pagedReview = async () => {
    const issueId = await workingIssue('example', { checkpoint: 'gate' })
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: reviewedSpec }))
    value(await lookAtCheckpoints(deps))
    expect(value(await sendDuePages(deps)).sent).toHaveLength(1)
    return { issueId, id: artifact.id }
  }

  test('a review is cleared once its newest revision has a verdict', async () => {
    const { id } = await pagedReview()
    value(await giveVerdict(deps, { artifactId: id, verdict: 'looks_good', note: null, revision: null }))
    value(await sendDuePages(deps))
    value(await sendDuePages(deps))
    expect(cleared).toEqual([id])
  })

  test('a review with a newer open revision is not cleared', async () => {
    const { id } = await pagedReview()
    value(await giveVerdict(deps, { artifactId: id, verdict: 'changes', note: 'Name the lock.', revision: null }))
    value(
      await reviseArtifact(deps, {
        artifactId: id,
        attempt: 1,
        content: `${reviewedSpec.content} The lock.`,
        note: null,
      }),
    )
    value(await sendDuePages(deps))
    expect(cleared).toEqual([])
  })

  test("a send that arrived is never sent again, and an answered checkpoint's page is never sent", async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    value(await tryAnswer(deps, decision.id))
    value(await answerDecision(deps, { decisionId: decision.id, answer: 'pino' }))
    expect(value(await sendDuePages(deps))).toEqual({ sent: [], failed: [] })
    const [page] = await db.sql`SELECT cancelled_at FROM factory.checkpoint_pages`
    expect(page?.cancelled_at).not.toBeNull()
    expect(cleared).toEqual([])
  })

  test("a button's answer is refused once the Decision was amended, and taken for the form it was written for", async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    value(await tryAnswerOpen(deps))
    const [row] = await db.sql`SELECT actions FROM factory.checkpoint_pages`
    const stale = JSON.parse((row as { actions: { body: string }[] }).actions[0]?.body ?? '') as {
      answer: string
      form: string
    }
    expect((await ask(issueId, { question: 'Which logger should the server really use?' })).result).toBe('amended')
    const refused = errorOf(await answerDecision(deps, { decisionId: decision.id, ...stale }))
    expect(refused).toMatchObject({ kind: 'form_changed' })
    const { form } = value(await showDecision(deps, decision.id))
    value(await answerDecision(deps, { decisionId: decision.id, answer: 'pino', form: formDigest(form) }))
  })

  test('a page due at 02:00 local waits for 07:00', async () => {
    clock.set(new Date(2026, 2, 2, 2, 0))
    const issueId = await workingIssue()
    await ask(issueId)
    value(await tryAnswerOpen(deps))
    expect(value(await sendDuePages(deps))).toEqual({ sent: [], failed: [] })
    clock.set(new Date(2026, 2, 2, 6, 59))
    expect(value(await sendDuePages(deps)).sent).toHaveLength(0)
    clock.set(new Date(2026, 2, 2, 7, 0))
    expect(value(await sendDuePages(deps)).sent).toHaveLength(1)
  })

  test("an incident Issue's page goes at once, at 02:00 too", async () => {
    clock.set(new Date(2026, 2, 2, 2, 0))
    const issueId = await workingIssue('example', { kind: 'incident' })
    await ask(issueId)
    value(await tryAnswerOpen(deps))
    expect(value(await sendDuePages(deps)).sent).toHaveLength(1)
  })

  test('a claim that was not recorded lapses and the page goes again (at-least-once)', async () => {
    const issueId = await workingIssue()
    await ask(issueId)
    value(await tryAnswerOpen(deps))
    await db.sql`UPDATE factory.checkpoint_pages SET claimed_until = ${new Date('2026-03-01T12:01:00Z')}, attempts = 1`
    expect(value(await sendDuePages(deps)).sent).toHaveLength(0)
    clock.advance(2 * 60_000)
    expect(value(await sendDuePages(deps)).sent).toHaveLength(1)
  })
})

describe("a dead process's claims", () => {
  test('boot gives back an unsent page and leaves a sent page alone', async () => {
    const asked = [await workingIssue(), await workingIssue()]
    const decisions: DecisionId[] = []
    for (const issueId of asked) decisions.push((await ask(issueId)).decision.id)
    value(await tryAnswerOpen(deps))
    const [done, open] = decisions
    const until = new Date(clock.now().getTime() + 900_000)
    // One page unsent; the other keeps its send, with a claim on both.
    await db.sql`UPDATE factory.checkpoint_pages SET sent_at = ${clock.now()} WHERE checkpoint = ${done}`
    await db.sql`UPDATE factory.checkpoint_pages SET claimed_until = ${until}`
    const released = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.releaseDeadClaims()))
    expect(value(released)).toEqual({ pages: 1 })
    const pages = await db.sql`
      SELECT checkpoint, claimed_until IS NOT NULL AS claimed FROM factory.checkpoint_pages`
    expect(pages).toHaveLength(2)
    expect(pages).toContainEqual({ checkpoint: done, claimed: true })
    expect(pages).toContainEqual({ checkpoint: open, claimed: false })
  })
})

describe('blobs', () => {
  test('a revision is a blob named by its content, written once', async () => {
    const issueId = await workingIssue()
    const a = value(
      await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'report', title: 'A', content: 'same' } }),
    )
    const b = value(
      await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'report', title: 'B', content: 'same' } }),
    )
    const [x, y] = await db.sql`SELECT blob, sha256 FROM factory.artifact_revisions ORDER BY created_at, artifact_id`
    expect(x?.blob).toBe(y?.blob)
    expect(a.artifact.id).not.toBe(b.artifact.id)
    expect(x?.blob).toBe(`${String(x?.sha256).slice(0, 2)}/${String(x?.sha256)}`)
    expect(errorOf(await fileBlobStore(blobDir).get('../../etc/passwd'))).toMatchObject({ kind: 'refused' })
    expect(errorOf(await fileBlobStore(blobDir).get(`00/${'0'.repeat(64)}`))).toMatchObject({ kind: 'gone' })
  })
})

describe('a Concept or Spec the owner has not answered for a day', () => {
  const SPEC = {
    kind: 'spec',
    title: 'The queue spec',
    content: '# Queue\n\n## Build\n\nOne page.\n\n## Decided\n\nOne page: short.',
  }
  const HOUR = 3_600_000
  const later = (hours: number) => clock.set(new Date(clock.now().getTime() + hours * HOUR))
  const rechecks = async () =>
    await db.sql`SELECT checkpoint_id, kind, outcome, by, through_version FROM factory.checkpoint_rechecks ORDER BY at, checkpoint_id`

  test('a flagged Issue takes its lead its defaults after the wait: a verdict by the factory, one note, the lead goes on', async () => {
    const issueId = await replanIssue({ checkpoint: 'spec' })
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: REPLAN_SPEC }))
    later(23)
    expect(value(await recheckReviews(deps))).toEqual([])
    later(2)
    expect(value(await recheckReviews(deps))).toEqual([{ artifact: artifact.id, outcome: 'defaulted' }])

    const [issue] = await db.sql`SELECT state FROM factory.issues WHERE id = ${issueId}`
    expect(issue).toMatchObject({ state: 'working' })
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
    expect(await eventsOf(issueId)).toEqual([
      'filed',
      'settled',
      'admitted',
      'lead_started',
      'submitted',
      'noted',
      'verdict_given',
    ])
    const [verdict] = await db.sql`SELECT verdict, note, by FROM factory.verdicts WHERE artifact_id = ${artifact.id}`
    expect(verdict).toMatchObject({ verdict: 'looks_good', by: 'factory' })
    expect(String(verdict.note)).toContain('no verdict in 24 hours')
    const [note] = await db.sql`
      SELECT payload->>'text' AS text, actor FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'noted' AND actor = 'factory'`
    expect(String(note.text)).toStartWith('No verdict from the owner on "The queue spec"')
    expect(await rechecks()).toEqual([
      { checkpoint_id: artifact.id, kind: 'artifact', outcome: 'settled', by: 'factory', through_version: 1 },
    ])

    // a second pass changes nothing
    expect(value(await recheckReviews(deps))).toEqual([])
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
  })

  test.each(['spec', 'concept'] as const)(
    'an unflagged Issue takes its defaults for a %s after the wait too, and the lead goes on',
    async (kind) => {
      // a Spec that waits and is no gate: a Replan that changes a plan row
      const issueId = await replanIssue()
      const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: { ...REPLAN_SPEC, kind } }))
      later(23)
      expect(value(await recheckReviews(deps))).toEqual([])
      later(2)
      expect(value(await recheckReviews(deps))).toEqual([{ artifact: artifact.id, outcome: 'defaulted' }])
      const [verdict] = await db.sql`SELECT verdict, note FROM factory.verdicts WHERE artifact_id = ${artifact.id}`
      expect(verdict).toMatchObject({ verdict: 'looks_good' })
      expect(String(verdict.note)).toContain('no verdict in 24 hours')
      const [issue] = await db.sql`SELECT state FROM factory.issues WHERE id = ${issueId}`
      expect(issue).toMatchObject({ state: 'working' })
      expect(await effectsOf(issueId, 'note_lead')).toBe(1)
      expect((await rechecks())[0]).toMatchObject({ kind: 'artifact', outcome: 'settled', by: 'factory' })
      // a later pass leaves it, and no second page was ever planned
      later(48)
      expect(value(await recheckReviews(deps))).toEqual([])
      // a Spec nobody screened was never paged; a Concept is paged at once
      expect(await rows('checkpoint_pages')).toBe(kind === 'concept' ? 1 : 0)
    },
  )

  test('an owner gate takes no default: its wait runs past the hours, and only the owner gives the verdict', async () => {
    const issueId = await workingIssue('example', { checkpoint: 'gate' })
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: SPEC }))
    later(25)
    expect(value(await recheckReviews(deps))).toEqual([])
    later(24 * 30)
    expect(value(await recheckReviews(deps))).toEqual([])
    const [waiting] = await db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issueId}`
    expect(waiting).toMatchObject({ state: 'waiting', wait_reason: 'review' })
    expect(await db.sql`SELECT 1 FROM factory.verdicts WHERE artifact_id = ${artifact.id}`).toHaveLength(0)

    const given = value(
      await giveVerdict(deps, { artifactId: artifact.id, verdict: 'looks_good', note: null, revision: null }),
    )
    expect(given.verdict.by).toBe('owner')
    const [verdict] = await db.sql`SELECT by FROM factory.verdicts WHERE artifact_id = ${artifact.id}`
    expect(verdict).toMatchObject({ by: 'owner' })
    const [after] = await db.sql`SELECT state FROM factory.issues WHERE id = ${issueId}`
    expect(after).toMatchObject({ state: 'working' })
  })

  test('an owner gate in Yours says that no default is taken', async () => {
    const issueId = await workingIssue('example', { checkpoint: 'gate' })
    value(await submitArtifact(deps, { issueId, attempt: 1, raw: { ...SPEC, kind: 'concept' } }))
    const needs = await readNeeds(db.sql, clock.now())
    const review = needs.items.find((item) => item.kind === 'review' && item.issue === issueId)
    expect(review?.summary).toContain('An owner gate: no default is taken')
  })

  test('an owner gate that closed is still withdrawn, and triage never turns it into a plain Spec', async () => {
    const issueId = await workingIssue('example', { checkpoint: 'gate' })
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: SPEC }))
    await record(issueId, 'cancelled', { kind: 'cancelled', payload: { reason: 'not needed' }, actor: 'owner' })
    later(25)
    expect(value(await recheckReviews(deps))).toEqual([{ artifact: artifact.id, outcome: 'withdrawn' }])
    const [verdict] = await db.sql`SELECT verdict, by FROM factory.verdicts WHERE artifact_id = ${artifact.id}`
    expect(verdict).toMatchObject({ verdict: 'no_longer_applies', by: 'factory' })
  })

  test('a Spec whose Issue closed meanwhile is withdrawn, and its pages are never sent', async () => {
    const issueId = await replanIssue({ checkpoint: 'spec' })
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: REPLAN_SPEC }))
    await record(issueId, 'cancelled', { kind: 'cancelled', payload: { reason: 'not needed' }, actor: 'owner' })
    later(25)
    expect(value(await recheckReviews(deps))).toEqual([{ artifact: artifact.id, outcome: 'withdrawn' }])
    const [verdict] = await db.sql`SELECT verdict, note FROM factory.verdicts WHERE artifact_id = ${artifact.id}`
    expect(verdict).toMatchObject({ verdict: 'no_longer_applies', note: 'the Issue is closed' })
    expect((await rechecks())[0]).toMatchObject({ outcome: 'withdrawn' })
  })

  test('a revision after Changes is looked at again from its own hand-over', async () => {
    const issueId = await replanIssue()
    const { artifact } = value(await submitArtifact(deps, { issueId, attempt: 1, raw: REPLAN_SPEC }))
    value(await giveVerdict(deps, { artifactId: artifact.id, verdict: 'changes', note: null, revision: null }))
    later(30)
    value(
      await reviseArtifact(deps, {
        artifactId: artifact.id,
        attempt: 1,
        content: `${REPLAN_SPEC.content}\nv2`,
        note: 'x',
      }),
    )
    later(23)
    expect(value(await recheckReviews(deps))).toEqual([])
    later(2)
    expect(value(await recheckReviews(deps))).toEqual([{ artifact: artifact.id, outcome: 'defaulted' }])
  })

  test('lookAtReview: a Concept or Spec is defaulted whatever the checkpoint, withdrawn when its Issue moved on', () => {
    const wait = {
      artifact: 'artifact_1',
      issueId: 'issue_1' as IssueId,
      kind: 'concept' as const,
      title: 't',
      revision: 1,
      at: new Date(0),
    }
    expect(lookAtReview({ wait, closed: false, waiting: true }).outcome).toBe('defaulted')
    expect(lookAtReview({ wait: { ...wait, kind: 'spec' }, closed: false, waiting: true }).outcome).toBe('defaulted')
    expect(lookAtReview({ wait, closed: false, waiting: false }).outcome).toBe('withdrawn')
    expect(lookAtReview({ wait, closed: true, waiting: true }).outcome).toBe('withdrawn')
  })
})

describe('decided by rule before the owner (issue 1714)', () => {
  const REPORT = 'mount | grep smbfs'
  const pageCount = async () => rows('checkpoint_pages')
  const raise = async (issueId: IssueId, raw: Record<string, unknown>) =>
    raiseErrand(deps, {
      issueId,
      attempt: 1,
      raw: { need: 'hands', ...(raw.cmd ? {} : { host: 'portal' }), tried: 'looked for a route: none', ...raw },
    })
  let verbCalls: string[][]
  let verbAnswer: () => Result<{ exit: number; output: string }>

  beforeEach(() => {
    verbCalls = []
    verbAnswer = () => ok({ exit: 0, output: '//host/share on /Volumes/share (smbfs)\n' })
    deps.macbook = {
      run: (verb) => {
        // the port is never called inside a transaction
        expect(deps.uow.inTransaction()).toBe(false)
        verbCalls.push(verb.verb === 'dotfiles-sync' ? [verb.verb] : [verb.verb, verb.name])
        return Promise.resolve(verbAnswer())
      },
    }
  })

  test('(e) an Errand with no need is refused and nothing is raised', async () => {
    const issueId = await workingIssue()
    const refused = errorOf(
      await raiseErrand(deps, { issueId, attempt: 1, raw: { summary: 'Approve the build', tried: 'looked' } }),
    )
    expect(refused).toMatchObject({ kind: 'missing_field' })
    expect(JSON.stringify(refused)).toContain('--need')
    expect(await rows('errands')).toBe(0)
    expect(await eventsOf(issueId)).not.toContain('errand_raised')
  })

  test('(e) a place with no command is refused', async () => {
    const issueId = await workingIssue()
    const refused = errorOf(await raise(issueId, { summary: 'Run the thing', need: 'place' }))
    expect(JSON.stringify(refused)).toContain('--cmd')
    expect(await rows('errands')).toBe(0)
  })

  test('a refusal by a rule is counted, and one that is not a rule is not', async () => {
    const issueId = await workingIssue()
    errorOf(await raise(issueId, { summary: 'Run the thing', need: 'place' }))
    errorOf(await raiseErrand(deps, { issueId, attempt: 1, raw: { summary: 'Approve the build', tried: 'looked' } }))
    const refusals = await db.sql`SELECT rule, source FROM factory.errand_refusals ORDER BY id`
    expect(
      refusals.map((row: { rule: string; source: string | null }) => ({ rule: row.rule, source: row.source })),
    ).toEqual([{ rule: 'empty_place', source: null }])
  })

  test('(a) a command that runs wholly on the mini is refused with the words to run it yourself', async () => {
    const issueId = await workingIssue()
    const refused = errorOf(
      await raise(issueId, {
        summary: 'Install the deploy gate',
        cmd: "ssh mini 'make -C ~/SourceRoot/dotfiles deploy-gate-install'",
        need: 'place',
      }),
    )
    expect(JSON.stringify(refused)).toContain('run it yourself')
    expect(await rows('errands')).toBe(0)
    // the gate's release stays his yes
    const release = await raise(issueId, {
      summary: 'Release the commit',
      cmd: "ssh mini 'make -C ~/gate deploy-release SHA=feedbeef'",
      need: 'place',
    })
    expect(value(release)).toMatchObject({ result: 'applied' })
  })

  test('(d) the same need turned back is not raised again for three days, and his note is the refusal', async () => {
    const issueId = await workingIssue()
    const body = { summary: 'The mini needs its planned restart', need: 'hands' }
    const first = value(await raise(issueId, body))
    value(
      await turnBackErrand(deps, { errandId: first.errand.id, note: 'Not tonight: restart on Sunday', by: 'owner' }),
    )
    expect(await eventsOf(issueId)).toContain('errand_turned_back')
    // the next lead, on another Issue, asks the same thing
    const next = await workingIssue()
    const again = errorOf(await raise(next, body))
    expect(JSON.stringify(again)).toContain('Not tonight: restart on Sunday')
    expect(await rows('errands')).toBe(1)
    // a different ask is not held
    expect(value(await raise(next, { summary: 'Plug in the cable', need: 'hands' }))).toMatchObject({
      result: 'applied',
    })
    // after the hold the ask is raised again
    clock.set(new Date(clock.now().getTime() + 3 * 24 * 3_600_000 + 60_000))
    expect(value(await raise(await workingIssue(), body))).toMatchObject({ result: 'applied' })
  })

  test('(d) a decline by a loop, or a done Errand, holds nothing', async () => {
    const issueId = await workingIssue()
    const body = { summary: 'Approve the build', need: 'hands' }
    const first = value(await raise(issueId, body))
    value(await finishErrand(deps, { errandId: first.errand.id, note: 'approved' }))
    expect(value(await raise(await workingIssue(), body))).toMatchObject({ result: 'applied' })
  })

  describe('a request', () => {
    const ask = (raw: Record<string, unknown>) => requestErrand(deps, { raw: { source: 'ask-human', ...raw } })

    test('(c) a bot check is refused with the route, and nothing is stored', async () => {
      const refused = errorOf(
        await ask({
          text: 'agw: example.com shows a bot check the research Chrome cannot pass. Open screen share to the mini',
          command: 'open vnc://mini',
        }),
      )
      expect(JSON.stringify(refused)).toContain('report the page as blocked')
      expect(await rows('errands')).toBe(0)
    })

    test('(e) a request that says nothing about its need is refused, and one that states it is taken', async () => {
      expect(JSON.stringify(errorOf(await ask({ text: 'Please have a look at the thing' })))).toContain('--need')
      expect(value(await ask({ text: 'Please have a look at the thing', need: 'hands' }))).toMatchObject({
        result: 'applied',
      })
    })

    test('(a) a command that runs on the mini is refused', async () => {
      const refused = errorOf(await ask({ text: 'Run it', command: 'ssh homelab docker ps' }))
      expect(JSON.stringify(refused)).toContain('keyless')
    })

    test('(g) a MacBook command that needs no human is refused on both paths, until ssh could not run it', async () => {
      deps.macbookSsh = 'laptop'
      const command = 'brew list'
      const hint = "ssh laptop '<cmd>'"
      expect(JSON.stringify(errorOf(await ask({ text: 'List the casks', command })))).toContain(hint)
      const issueId = await workingIssue()
      const body = { summary: 'List the casks', cmd: command, need: 'place' }
      expect(JSON.stringify(errorOf(await raise(issueId, body)))).toContain(hint)
      expect(await rows('errands')).toBe(0)
      const quoted = await raise(issueId, { ...body, tried: 'brew list: Operation not permitted' })
      expect(value(quoted)).toMatchObject({ result: 'applied' })
    })

    test('(d) the same ask the owner turned back is refused with his note', async () => {
      const made = value(await ask({ text: 'Restart the mini now', need: 'hands' }))
      value(await turnBackErrand(deps, { errandId: made.errand.id, note: 'No, not before the release', by: 'owner' }))
      expect(JSON.stringify(errorOf(await ask({ text: 'Restart the mini now', need: 'hands' })))).toContain(
        'No, not before the release',
      )
    })
  })

  test('(b) a read-only MacBook report runs with no dialog and its output reaches the lead', async () => {
    const issueId = await workingIssue()
    const raised = value(await raise(issueId, { summary: 'Which smb mounts are up?', cmd: REPORT, need: 'place' }))
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'ran' }])
    expect(verbCalls).toEqual([['report', 'smb-mounts']])
    expect(screenCalls).toEqual([])
    expect(await pageCount()).toBe(0)
    const errand = value(await raiseErrandRead(raised.errand.id))
    expect(errand).toMatchObject({ closedKind: 'done', closedBy: 'loop', reachedOwnerAt: null })
    expect(errand.doneNote).toContain('MacBook verb "report smb-mounts"')
    expect(errand.doneNote).toContain('//host/share on /Volumes/share (smbfs)')
    const [event] = await db.sql`
      SELECT actor, payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(event).toMatchObject({ actor: 'factory' })
    expect(JSON.stringify(event.payload)).toContain('smbfs')
    expect(await effectsOf(issueId, 'note_lead')).toBe(1)
    expect((await readNeeds(db.sql, clock.now())).items).toEqual([])
    expect(value(await screenErrands(deps))).toEqual([])
  })

  test('(b) a pull of the owner’s own repo runs through repo-pull; a standalone request is closed the same way', async () => {
    const made = value(
      await requestErrand(deps, {
        raw: {
          source: 'ask-human',
          text: 'Pull brain on the MacBook',
          command: 'git -C ~/SourceRoot/brain pull --ff-only',
          where: 'macbook',
        },
      }),
    )
    expect(value(await screenErrands(deps))).toEqual([{ errand: made.errand.id, outcome: 'ran' }])
    expect(verbCalls).toEqual([['repo-pull', 'brain']])
    expect(value(await raiseErrandRead(made.errand.id))).toMatchObject({ closedKind: 'done', closedBy: 'loop' })
    // the band of Errands closed without the owner says the factory ran it
    const band = (await readSince(db.sql, { now: clock.now(), since: new Date(clock.now().getTime() - 60_000) }))
      .categories.errands
    expect(band.items).toMatchObject([{ title: 'Pull brain on the MacBook (run by the factory)' }])
  })

  test('(b) a verb that did not run leaves the command with the owner as a place Errand, with the reason', async () => {
    // each case its own command: the same command is the same Errand
    for (const [exit, why, cmd] of [
      [255, 'did not answer', REPORT],
      [126, 'does not serve that verb', 'ntfy-mac update --check'],
    ] as const) {
      verbAnswer = () => ok({ exit, output: '' })
      const raised = value(await raise(await workingIssue(), { summary: 'Look at the MacBook', cmd, need: 'place' }))
      expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])
      expect(value(await raiseErrandRead(raised.errand.id))).toMatchObject({ need: 'place', closedKind: null })
      expect((value(await raiseErrandRead(raised.errand.id)).screenNote ?? '').includes(why)).toBe(true)
    }
    expect(screenCalls).toEqual([])
  })

  test('(b) a failed pull is the owner’s with git’s words; a port that errors is the same', async () => {
    const issueId = await workingIssue()
    verbAnswer = () => ok({ exit: 1, output: 'fatal: Not possible to fast-forward, aborting.\n' })
    const pull = value(
      await raise(issueId, {
        summary: 'Pull brain',
        cmd: 'git -C ~/SourceRoot/brain pull --ff-only',
        need: 'place',
        needKey: 'pull-brain',
      }),
    )
    expect(value(await screenErrands(deps))).toEqual([{ errand: pull.errand.id, outcome: 'reached_owner' }])
    expect(value(await raiseErrandRead(pull.errand.id)).screenNote).toContain('Not possible to fast-forward')
    verbAnswer = () => err(portError('gone', 'ssh could not start'))
    const second = value(await raise(await workingIssue(), { summary: 'Which mounts', cmd: REPORT, need: 'place' }))
    expect(value(await screenErrands(deps))).toEqual([{ errand: second.errand.id, outcome: 'reached_owner' }])
  })

  test('(b) a class command that names a secret or hands is never run', async () => {
    const issueId = await workingIssue()
    const raised = value(
      await raise(issueId, {
        summary: 'Pull the private repo: the keychain password prompt appears',
        cmd: 'git -C ~/SourceRoot/brain pull --ff-only',
        need: 'secret',
      }),
    )
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])
    expect(verbCalls).toEqual([])
    expect(value(await raiseErrandRead(raised.errand.id))).toMatchObject({ need: 'secret' })
  })

  test('(b) an Errand with its own check is not run by a verb: the check decides, so it reaches the owner', async () => {
    const raised = value(
      await raise(await workingIssue(), {
        summary: 'Pull brain',
        cmd: 'git -C ~/SourceRoot/brain pull --ff-only',
        need: 'place',
        check: 'true',
      }),
    )
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])
    expect(verbCalls).toEqual([])
  })

  test('(b) with no MacBook port the class command reaches the owner as before', async () => {
    delete deps.macbook
    const issueId = await workingIssue()
    const raised = value(await raise(issueId, { summary: 'Which smb mounts are up?', cmd: REPORT, need: 'place' }))
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])
  })
})

/**
 * One flat battery made five Errands in four days, from three Issues and one agent: their words, the room and the device
 * renamed. No two share a command, a check, a key, a URL or two references.
 */
const BATTERY = [
  'Replace the battery in the Home accessory Lampe (Zimmer): HomeClaw reads 1%',
  'Confirm the battery of the Home accessory Lampe (Zimmer): it still reads 1%',
  'Replace the CR2032 in the smart button "Lampe" (Zimmer)',
  "Change the battery of the Home accessory 'Lampe' (Zimmer, 1 %); make verify of repo home stays red until then",
  'Replace the battery of the HomeKit accessory Lampe (Zimmer): home doctor reports low battery, and make verify of repo home fails on it until then.',
] as const

describe('one matter is one Errand', () => {
  const words = (summary: string, more: Record<string, unknown> = {}) => ({
    summary,
    need: 'hands',
    host: 'iphone',
    tried: 'looked for a way to charge it from here: none',
    ...more,
  })
  const raise = async (issueId: IssueId, raw: Record<string, unknown>) =>
    value(await raiseErrand(deps, { issueId, attempt: 1, raw }))
  const open = async () =>
    (await db.sql`SELECT id FROM factory.errands WHERE done_at IS NULL ORDER BY raised_at, id`).map(
      (row: { id: string }) => row.id,
    )

  /** The five raises: three Issues raise, then an agent and a lead request without raising. */
  const fiveRaises = async (about: (string | null)[]) => {
    const issues = [await workingIssue('home'), await workingIssue('home'), await workingIssue('example')]
    const named = (index: number) => (about[index] === null ? {} : { about: about[index] })
    const answers = []
    for (const [index, issueId] of issues.entries())
      answers.push(await raise(issueId, words(BATTERY[index] ?? '', named(index))))
    const lead = await workingIssue('example')
    for (const [index, source, issue] of [
      [3, 'agent:home', undefined],
      [4, 'lead-4', lead],
    ] as const) {
      const request = { text: BATTERY[index], need: 'hands', where: 'iphone', source, ...named(index) }
      answers.push(value(await requestErrand(deps, { raw: request, ...(issue ? { issue } : {}) })))
    }
    return { issues, answers }
  }

  test('with --about they are one Errand and four joins, whatever the order and case of the words', async () => {
    const { answers } = await fiveRaises([
      'light switch bedroom battery',
      'Battery bedroom light switch',
      'bedroom light-switch battery',
      'LIGHT SWITCH BATTERY BEDROOM',
      'switch light, battery: bedroom',
    ])
    expect(answers.map((a) => a.result)).toEqual(['applied', 'joined', 'joined', 'joined', 'joined'])
    expect(await open()).toEqual([answers[0]?.errand.id ?? ''])
    expect(answers[0]).toMatchObject({ open: [], unnamed: false })
  })

  test('without --about each raise stands, lists the open ones of its need and says what is missing', async () => {
    const { answers } = await fiveRaises([null, null, null, null, null])
    expect(answers.map((a) => a.result)).toEqual(['applied', 'applied', 'applied', 'applied', 'applied'])
    for (const [index, answer] of answers.entries()) {
      expect(answer.unnamed).toBe(true)
      expect(answer.open?.map((e) => e.id)?.toSorted()).toEqual(
        answers
          .slice(0, index)
          .map((a) => a.errand.id)
          .toSorted(),
      )
    }
  })

  test('the same words with two commands stay two', async () => {
    const about = 'bedroom light switch battery'
    const step = (command: string) => words(`Swap it (${command})`, { about, host: 'macbook', cmd: command })
    await raise(await workingIssue(), step('open -a Home'))
    const second = await raise(await workingIssue(), step('open -a Shortcuts'))
    expect(second.result).toBe('applied')
    expect(await open()).toHaveLength(2)
  })

  const LAMP = 'accessory:lampe-zimmer'
  /** two raises from two Issues: what the second came to */
  const second = async (first: Record<string, unknown>, then: Record<string, unknown>) => {
    await raise(await workingIssue(), first)
    return raise(await workingIssue(), then)
  }

  test('the same thing with other words is one Errand, from a raise and from a request', async () => {
    const first = await raise(await workingIssue(), words(BATTERY[0], { thing: LAMP }))
    expect(first.errand.thing).toBe(LAMP)
    const joined = await raise(await workingIssue(), words(BATTERY[2], { thing: 'Accessory:Lampe-Zimmer' }))
    expect(joined).toMatchObject({ result: 'joined', errand: { id: first.errand.id } })
    const raw = { text: BATTERY[3], need: 'hands', where: 'iphone', source: 'agent:home', thing: LAMP }
    expect(value(await requestErrand(deps, { raw }))).toMatchObject({
      result: 'joined',
      errand: { id: first.errand.id },
    })
    expect(await open()).toEqual([first.errand.id])
  })

  test('another thing is another Errand with the same words, and the open list names it', async () => {
    const about = 'light switch battery'
    const then = await second(
      words(BATTERY[0], { thing: LAMP, about }),
      words(BATTERY[0], { thing: 'accessory:lampe-flur', about }),
    )
    expect(then.result).toBe('applied')
    expect(then.open?.map((e) => e.thing)).toEqual([LAMP])
    expect(await open()).toHaveLength(2)
  })

  test('two commands for one thing stay two Errands', async () => {
    const step = (cmd: string) => words(`Swap it (${cmd})`, { host: 'macbook', thing: LAMP, cmd })
    expect((await second(step('open -a Home'), step('open -a Shortcuts'))).result).toBe('applied')
    expect(await open()).toHaveLength(2)
  })

  test('the same check does not join two things, the same command does', async () => {
    const step = (thing: string, more: Record<string, unknown>) =>
      words(`Restart ${thing}`, { host: 'macbook', thing, ...more })
    const check = { check: 'true' }
    const then = await second(
      step('device:a', { cmd: 'open -a Home', ...check }),
      step('device:b', { cmd: 'open -a Shortcuts', ...check }),
    )
    expect(then.result).toBe('applied')
    const run = await raise(await workingIssue(), step('device:c', { cmd: 'open  -a Home;' }))
    expect(run.result).toBe('joined')
  })

  test('one account can need two steps, so there the words still decide', async () => {
    const thing = 'account:example'
    const then = await second(
      words('Accept the new terms of the account', { thing }),
      words('Add a payment method to the account', { thing }),
    )
    expect(then.result).toBe('applied')
    const same = await raise(await workingIssue(), words('accept the new terms of the account', { thing }))
    expect(same.result).toBe('joined')
  })

  test('with a thing on one side only, the words decide', async () => {
    const about = 'light switch battery'
    const first = await raise(await workingIssue(), words(BATTERY[0], { thing: LAMP, about }))
    const same = await raise(await workingIssue(), words(BATTERY[1], { about }))
    expect(same).toMatchObject({ result: 'joined', errand: { id: first.errand.id } })
    expect((await raise(await workingIssue(), words(BATTERY[2]))).result).toBe('applied')
  })

  test('an Errand raised from the Issue of one alert takes its subject as the thing, one of several none', async () => {
    deps.alertSubjects = async () => ok(['Lamp Monitor [zimmer]'])
    const first = await raise(await workingIssue(), words('Look at the lamp'))
    expect(first.errand.thing).toBe('alert:lamp-monitor-zimmer')
    const joined = await raise(await workingIssue(), words('Check why the lamp is dark'))
    expect(joined).toMatchObject({ result: 'joined', errand: { id: first.errand.id } })
    deps.alertSubjects = async () => ok(['one', 'two'])
    expect((await raise(await workingIssue(), words('Reset the bridge'))).errand.thing).toBeNull()
  })

  test("a work repo's Errand is not seen by its thing from an open repo", async () => {
    for (const [name, project] of [
      ['home', {}],
      ['work-repo-1', { work: true }],
    ] as const) {
      await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
        VALUES (${name}, ${`/src/${name}`}, 'file', ${project})`
    }
    await raise(await workingIssue('work-repo-1'), words(BATTERY[0], { thing: LAMP }))
    const own = await raise(await workingIssue('home'), words(BATTERY[2], { thing: LAMP }))
    expect(own).toMatchObject({ result: 'applied', open: [] })
  })

  test('an Errand with another command is neither listed nor joined', async () => {
    const step = (command: string, more = {}) =>
      words(`Swap it (${command})`, { host: 'macbook', cmd: command, ...more })
    const first = await raise(await workingIssue(), step('open -a Home'))
    const issueId = await workingIssue()
    expect((await raise(issueId, step('open -a Shortcuts'))).open).toEqual([])
    const refused = await raiseErrand(deps, {
      issueId,
      attempt: 1,
      raw: step('open -a Shortcuts', { join: first.errand.id }),
    })
    expect(errorOf(refused)).toMatchObject({ kind: 'invalid', detail: expect.stringContaining('another command') })
    expect(await open()).toHaveLength(2)
  })

  test("a request is its open repo's to see: an agent's and a lead's are one with a later raise about it", async () => {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('home', '/src/home', 'file', ${{}})`
    for (const [about, source, issue] of [
      ['hall light battery', 'agent:home', undefined],
      ['cellar sensor battery', 'lead-9', await workingIssue('home')],
    ] as const) {
      const raw = { text: `Swap: ${about}`, need: 'hands', where: 'iphone', source, about }
      const asked = value(await requestErrand(deps, { raw, ...(issue ? { issue } : {}) }))
      const raised = await raise(await workingIssue('home'), words(`The ${about} is flat`, { about }))
      expect(raised).toMatchObject({ result: 'joined', errand: { id: asked.errand.id } })
    }
  })

  test('--join closes the own Errand, moves the wait without waking the lead, and a done tells both', async () => {
    const [first, second] = [await workingIssue(), await workingIssue()]
    const kept = await raise(first, words(BATTERY[0]))
    const own = await raise(second, words(BATTERY[2]))
    const joining = words(BATTERY[2], { join: kept.errand.id })
    const joined = await raise(second, joining)
    expect(joined).toMatchObject({ result: 'joined', errand: { id: kept.errand.id }, issue: { state: 'waiting' } })
    expect(await raise(second, joining)).toMatchObject({ result: 'replayed', errand: { id: kept.errand.id } })
    expect(await open()).toEqual([kept.errand.id])
    expect(value(await raiseErrandRead(own.errand.id))).toMatchObject({ closedKind: 'superseded', closedBy: 'lead' })
    expect(await effectsOf(second, 'note_lead')).toBe(0)
    expect((await eventsOf(second)).slice(-2)).toEqual(['errand_raised', 'errand_raised'])

    value(await screenErrands(deps))
    value(await finishErrand(deps, { errandId: kept.errand.id, note: 'swapped' }))
    expect(await effectsOf(first, 'note_lead')).toBe(1)
    expect(await effectsOf(second, 'note_lead')).toBe(1)
  })

  test('an own Errand that reached the owner stays, and the join is refused', async () => {
    const [first, second] = [await workingIssue(), await workingIssue()]
    const kept = await raise(first, words(BATTERY[0]))
    await raise(second, words(BATTERY[2]))
    value(await screenErrands(deps))
    const refused = await raiseErrand(deps, {
      issueId: second,
      attempt: 1,
      raw: words(BATTERY[2], { join: kept.errand.id }),
    })
    expect(errorOf(refused)).toMatchObject({
      kind: 'invalid',
      detail: expect.stringContaining('has reached the owner'),
    })
    expect(await open()).toHaveLength(2)
  })

  test("a work repo's Errand is in no open repo's list, joins none by --about and is not joinable from there", async () => {
    for (const [name, project] of [
      ['home', {}],
      ['work-repo-1', { work: true }],
    ] as const) {
      await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
        VALUES (${name}, ${`/src/${name}`}, 'file', ${project})`
    }
    const about = 'bedroom light switch battery'
    const hidden = await raise(await workingIssue('work-repo-1'), words(BATTERY[0], { about }))
    const issueId = await workingIssue('home')
    const own = await raise(issueId, words(BATTERY[2], { about }))
    expect(own).toMatchObject({ result: 'applied', open: [] })
    for (const join of [hidden.errand.id, 'errand_none']) {
      const refused = await raiseErrand(deps, { issueId, attempt: 1, raw: words(BATTERY[2], { join }) })
      expect(errorOf(refused)).toMatchObject({ kind: 'not_found', what: 'open Errand' })
    }
  })
})

describe('an unused free reset about to lapse', () => {
  const offer = {
    id: 'free-reset',
    kind: 'reset' as const,
    from: Date.parse('2026-02-01T00:00:00Z'),
    to: Date.parse('2026-03-02T08:00:00Z'),
    accounts: 'all' as const,
    note: 'One full reset.',
    source: 's',
  }
  const row = (id: string, percent: number) => ({ id, enabled: true, limits: [{ kind: 'weekly_all', percent }] })
  let used: string[]
  const pass = (now = '2026-03-01T12:00:00Z') =>
    resetErrandsPass({
      clock: fixedClock(now),
      zone: 'UTC',
      offers: () => [offer],
      accounts: async () =>
        ok({
          accounts: [row('a', 80), row('b', 40), row('c', 90)],
          // a "maybe" is no use: `a` is still asked and its Errand stays open
          offers: [{ id: offer.id, used, maybe_used: ['a'] }],
        } as unknown as AccountsView),
      uses: checkpointUses(deps),
    })
  const errands = async () => value(await checkpointUses(deps).errands({ limit: 50 }))

  test('is one Errand per account over 60 % that has not used it, closed when the ledger shows it', async () => {
    used = ['c']
    // outside his hours, and two days before its end, nothing is asked
    expect(await pass('2026-03-01T23:00:00Z')).toEqual(ok({ raised: 0, closed: 0 }))
    expect(await pass('2026-02-27T12:00:00Z')).toEqual(ok({ raised: 0, closed: 0 }))
    expect(await pass()).toEqual(ok({ raised: 1, closed: 0 }))
    expect(await pass()).toEqual(ok({ raised: 0, closed: 0 }))
    expect((await errands()).map((e) => [e.requestKey, e.doneAt])).toEqual([['account-reset:free-reset:a', null]])
    used = ['a', 'c']
    expect(await pass('2026-03-01T23:00:00Z')).toEqual(ok({ raised: 0, closed: 1 }))
    expect((await errands())[0]).toMatchObject({ closedKind: 'not_needed' })
  })

  test('what he closed is not asked again', async () => {
    used = ['c']
    expect(await pass()).toEqual(ok({ raised: 1, closed: 0 }))
    const [errand] = await errands()
    value(await finishErrand(deps, { errandId: errand?.id as ErrandId, note: null }))
    expect(await pass()).toEqual(ok({ raised: 0, closed: 0 }))
  })
})

describe('a handed-back Errand comes back with what was tried', () => {
  // an approval turned back with no attempt is not returned without one; an attempt quoted on the way still counts
  const BODY = {
    summary: 'Sign in to the registry',
    need: 'hands',
    host: 'portal',
    tried: 'looked for a route: none',
  }
  const raise = async (issueId: IssueId, raw: Record<string, unknown> = BODY) =>
    raiseErrand(deps, { issueId, attempt: 1, raw })
  const handBack = async (errandId: ErrandId, note = 'do it yourself') =>
    value(await turnBackErrand(deps, { errandId, note, by: 'owner' }))
  const lead = (issueId: IssueId) => ({ kind: 'lead' as const, issueId })
  const owner = { kind: 'actor' as const, by: 'owner' as const }

  test('handed back, tried, returned: a new Errand names the old one and the Issue waits on it again', async () => {
    const issueId = await workingIssue()
    const first = value(await raise(issueId)).errand
    await handBack(first.id)
    const returned = value(
      await returnErrand(deps, { errandId: first.id, returner: lead(issueId), tried: 'ran the login: 403' }),
    )
    expect(returned).toMatchObject({ result: 'applied', issue: { state: 'waiting', waitReason: 'errand' } })
    expect(returned.errand).toMatchObject({ returns: first.id, summary: first.summary, doneAt: null, need: 'hands' })
    expect(returned.errand.exchange?.map((line) => [line.who, line.words])).toEqual([
      ['owner', 'do it yourself'],
      [`lead of ${issueId}`, 'I tried: ran the login: 403'],
    ])
    expect(returned.errand.reachedOwnerAt).not.toBeNull()
    // kept on the row, where the six-line exchange cannot trim it
    const [row] = await db.sql`SELECT returned_by FROM factory.errands WHERE id = ${returned.errand.id}`
    expect(row.returned_by).toBe(`lead of ${issueId}`)
    const needs = (await readNeeds(db.sql, clock.now())).items.filter((item) => item.kind === 'errand')
    expect(needs).toMatchObject([{ id: returned.errand.id, tried: 'I tried: ran the login: 403' }])
    // the same call again is a replay, and no rule for a declined need held it back
    const again = value(
      await returnErrand(deps, { errandId: first.id, returner: lead(issueId), tried: 'ran the login: 403' }),
    )
    expect(again).toMatchObject({ result: 'replayed', errand: { id: returned.errand.id } })
  })

  test('returned twice: the chain carries the words of both rounds, at most six', async () => {
    const issueId = await workingIssue()
    let id = value(await raise(issueId)).errand.id
    for (const round of [1, 2, 3, 4]) {
      await handBack(id, `no, round ${round}`)
      id = value(await returnErrand(deps, { errandId: id, returner: lead(issueId), tried: `try ${round}` })).errand.id
    }
    const last = value(await showErrand(deps, id))
    expect(last.exchange?.map((line) => line.words)).toEqual([
      'no, round 2',
      'I tried: try 2',
      'no, round 3',
      'I tried: try 3',
      'no, round 4',
      'I tried: try 4',
    ])
  })

  test('a question of his answered with --say goes back without a wait, and the desk pass keeps it', async () => {
    const issueId = await workingIssue()
    const first = value(await raise(issueId)).errand
    value(await finishErrand(deps, { errandId: first.id, note: 'which registry?', outcome: 'answered' }))
    const returned = value(
      await returnErrand(deps, {
        errandId: first.id,
        returner: { kind: 'actor', by: 'orchestrator' },
        say: 'the npm one',
      }),
    )
    expect(returned.errand.exchange?.map((line) => line.words)).toEqual(['which registry?', 'the npm one'])
    expect(returned.errand.unwaited).toBe(true)
    expect(value(await closeLeftErrand(deps, returned.errand.id))).toBe(false)
  })

  test('another Issue’s lead is refused by name, and an open Errand has nothing to return', async () => {
    const issueId = await workingIssue()
    const first = value(await raise(issueId)).errand
    const open = errorOf(await returnErrand(deps, { errandId: first.id, returner: lead(issueId), tried: 'x' }))
    expect(JSON.stringify(open)).toContain('nothing to return')
    await handBack(first.id)
    const other = await workingIssue()
    const refused = errorOf(await returnErrand(deps, { errandId: first.id, returner: lead(other), tried: 'x' }))
    expect(refused).toMatchObject({ kind: 'not_yours' })
    expect(JSON.stringify(refused)).toContain(other)
    const both = errorOf(await returnErrand(deps, { errandId: first.id, returner: owner, tried: 'x', say: 'y' }))
    expect(JSON.stringify(both)).toContain('exactly one')
  })

  test('a work repo’s Errand comes back the same way', async () => {
    const issueId = await workingIssue('work-repo-1')
    const first = value(await raise(issueId)).errand
    await handBack(first.id)
    const returned = value(await returnErrand(deps, { errandId: first.id, returner: lead(issueId), tried: 'x' }))
    expect(returned.errand).toMatchObject({ returns: first.id, issueId })
  })

  test('he reopens one a check closed, without that check; a lead cannot', async () => {
    const issueId = await workingIssue()
    const first = value(await raise(issueId)).errand
    await db.sql`UPDATE factory.errands SET done_when = 'test -f /tmp/done' WHERE id = ${first.id}`
    value(await resolveErrand(deps, first.id, 'the check passed'))
    const no = errorOf(await returnErrand(deps, { errandId: first.id, returner: lead(issueId), tried: 'x' }))
    expect(no).toMatchObject({ kind: 'invalid' })
    const back = value(await returnErrand(deps, { errandId: first.id, returner: owner, say: 'Still needed' }))
    expect(back.errand).toMatchObject({ returns: first.id, doneWhen: null, doneAt: null, unwaited: true })
  })

  test('the recheck keeps a return that records no wait', async () => {
    const issueId = await workingIssue()
    const first = value(await raise(issueId)).errand
    await handBack(first.id)
    const back = value(await returnErrand(deps, { errandId: first.id, returner: owner, say: 'Still needed' })).errand
    await record(issueId, 'moved-on', { kind: 'noted', payload: { text: 'went on' }, actor: 'owner' })
    clock.set(new Date(clock.now().getTime() + deps.recheckAfterMs + 60_000))
    value(await recheckOpen(deps))
    expect(value(await showErrand(deps, back.id)).doneAt).toBeNull()
  })

  test('a lead’s request returned under its Issue drops the request key', async () => {
    const issueId = await workingIssue()
    const made = value(
      await requestErrand(deps, {
        raw: { source: 'agent:example', text: 'Plug in the drive', need: 'hands', key: 'drive' },
        issue: issueId,
      }),
    ).errand
    await handBack(made.id)
    const back = value(await returnErrand(deps, { errandId: made.id, returner: lead(issueId), tried: 'no hands' }))
    expect(back.errand).toMatchObject({ issueId, requestKey: null })
  })

  test('a mini approval handed back is not returned without the attempt, except by him', async () => {
    const issueId = await workingIssue()
    const made = value(
      await raise(issueId, {
        summary: 'Verify the deploy',
        cmd: "ssh mini 'make verify'",
        need: 'place',
        tried: 'make verify: exit 2, no socket',
      }),
    ).errand
    // one that reached him before the rule carries no attempt
    await db.sql`UPDATE factory.errands SET exchange = NULL WHERE id = ${made.id}`
    await handBack(made.id)
    const no = errorOf(await returnErrand(deps, { errandId: made.id, returner: lead(issueId), tried: 'looked' }))
    expect(JSON.stringify(no)).toContain('run it yourself on the mini')
    value(await returnErrand(deps, { errandId: made.id, returner: owner, say: 'Still needed' }))
  })

  test('a second Issue that shared the Errand joins the return the first one made', async () => {
    const first = await workingIssue()
    const second = await workingIssue()
    const made = value(await raise(first)).errand
    expect(value(await raise(second))).toMatchObject({ result: 'joined' })
    await handBack(made.id)
    const back = value(await returnErrand(deps, { errandId: made.id, returner: lead(first), tried: 'a' }))
    const joined = value(await returnErrand(deps, { errandId: made.id, returner: lead(second), tried: 'b' }))
    expect(joined).toMatchObject({ result: 'joined', errand: { id: back.errand.id }, issue: { state: 'waiting' } })
    expect(joined.errand.exchange?.at(-1)?.words).toBe('I tried: b')
  })

  test('the raiser that returns after somebody else still waits on it', async () => {
    const issueId = await workingIssue()
    const made = value(await raise(issueId)).errand
    await handBack(made.id)
    const theirs = value(await returnErrand(deps, { errandId: made.id, returner: owner, say: 'Still needed' })).errand
    const mine = value(await returnErrand(deps, { errandId: made.id, returner: lead(issueId), tried: 'b' }))
    expect(mine).toMatchObject({ result: 'joined', errand: { id: theirs.id }, issue: { state: 'waiting' } })
    expect(mine.errand.unwaited).toBeUndefined()
    expect(mine.errand.exchange?.at(-1)?.words).toBe('I tried: b')
  })

  test('the attempt quoted at the raise still counts when he asks a question back', async () => {
    const issueId = await workingIssue()
    const made = value(
      await raise(issueId, {
        summary: 'Verify the deploy',
        cmd: "ssh mini 'make verify'",
        need: 'place',
        tried: 'make verify: exit 2, no socket',
      }),
    ).errand
    value(await finishErrand(deps, { errandId: made.id, note: 'which one?', outcome: 'answered' }))
    value(await returnErrand(deps, { errandId: made.id, returner: lead(issueId), say: 'the deploy one' }))
  })

  test('the lead that raises again waits on an open return that records no wait', async () => {
    const issueId = await workingIssue()
    const made = value(await raise(issueId)).errand
    await handBack(made.id)
    const theirs = value(await returnErrand(deps, { errandId: made.id, returner: owner, say: 'Still needed' })).errand
    const again = value(await raiseErrand(deps, { issueId, attempt: 1, raw: BODY, call: 'again' }))
    expect(again).toMatchObject({ result: 'joined', errand: { id: theirs.id }, issue: { state: 'waiting' } })
    expect(again.errand.unwaited).toBeUndefined()
  })

  test('a return with a new command is refused by the rules of a raise', async () => {
    const issueId = await workingIssue()
    const made = value(await raise(issueId)).errand
    await handBack(made.id)
    const no = errorOf(
      await returnErrand(deps, {
        errandId: made.id,
        returner: lead(issueId),
        tried: 'x',
        change: { summary: 'List the containers', command: 'ssh homelab docker ps' },
      }),
    )
    expect(JSON.stringify(no)).toContain('keyless')
  })

  test('an Errand with no command and no stored need takes new words', async () => {
    const issueId = await workingIssue()
    const made = value(await raise(issueId)).errand
    await handBack(made.id)
    await db.sql`UPDATE factory.errands SET need = NULL WHERE id = ${made.id}`
    const back = value(
      await returnErrand(deps, {
        errandId: made.id,
        returner: lead(issueId),
        tried: 'x',
        change: { summary: 'List the containers' },
      }),
    )
    expect(back.errand).toMatchObject({ summary: 'List the containers' })
  })

  test('a request is not returned over a newer one under its key', async () => {
    const ask = async (text: string) =>
      value(await requestErrand(deps, { raw: { source: 'ask-human', text, need: 'hands', key: 'drive' } })).errand
    const old = await ask('Plug in the drive')
    await handBack(old.id)
    const newer = await ask('Unplug the other thing')
    const no = errorOf(
      await returnErrand(deps, { errandId: old.id, returner: { kind: 'asker', key: 'drive' }, tried: 'x' }),
    )
    expect(JSON.stringify(no)).toContain(newer.id)
  })

  test('a command for the mini is run by its agent; with the attempt quoted it reaches him', async () => {
    const issueId = await workingIssue()
    const body = { summary: 'Verify the deploy', cmd: "ssh mini 'make verify'", need: 'place' }
    const refused = errorOf(await raise(issueId, { ...body, tried: 'looked' }))
    expect(JSON.stringify(refused)).toContain("run it yourself on the mini: 'make verify'")
    expect(await rows('errands')).toBe(0)
    expect((await db.sql`SELECT rule FROM factory.errand_refusals`).map((row: { rule: string }) => row.rule)).toEqual([
      'run_it_yourself',
    ])
    const reached = value(await raise(issueId, { ...body, tried: 'make verify: exit 2, no socket' }))
    expect(reached.errand.exchange?.map((line) => line.words)).toEqual(['I tried: make verify: exit 2, no socket'])
  })

  test.each([
    ["ssh mini 'rm -rf /tmp/x'", 'Delete the directory'],
    ["ssh mini 'make -C ~/gate deploy-release SHA=feedbeef'", 'Release the commit'],
    ["ssh mini 'sudo -n true'", 'Restart it'],
    ["ssh mini 'make restart'", 'A planned restart of the mini'],
  ])('%s stays his', async (cmd, summary) => {
    const made = value(await raise(await workingIssue(), { summary, cmd, need: 'place', tried: 'looked' }))
    expect(made.result).toBe('applied')
  })

  test('an open approval of that kind is turned back by the pass, once', async () => {
    const issueId = await workingIssue()
    const made = value(
      await raise(issueId, {
        summary: 'Verify the deploy',
        cmd: "ssh mini 'make verify'",
        need: 'place',
        tried: 'make verify: exit 2, no socket',
      }),
    ).errand
    await db.sql`UPDATE factory.errands SET exchange = NULL, need = 'approval' WHERE id = ${made.id}`
    expect(value(await turnBackRunItself(deps, made.id))).toBe(true)
    expect(value(await turnBackRunItself(deps, made.id))).toBe(false)
    expect(value(await showErrand(deps, made.id)).doneNote).toContain('run it yourself on the mini')
  })

  test('a request he handed back wakes the Queue Manager until somebody returns it', async () => {
    const made = value(
      await requestErrand(deps, {
        raw: { source: 'ask-human', text: 'Plug in the drive', need: 'hands', key: 'drive' },
      }),
    ).errand
    await handBack(made.id)
    const later = new Date(clock.now().getTime() + 31 * 60_000)
    expect(await readHandedBack(db.sql, clock.now())).toEqual([])
    expect(await readHandedBack(db.sql, later)).toEqual([made.id])
    value(await returnErrand(deps, { errandId: made.id, returner: { kind: 'asker', key: 'drive' }, tried: 'no hands' }))
    expect(await readHandedBack(db.sql, later)).toEqual([])
  })
})
