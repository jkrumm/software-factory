import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { fakeAgw } from '../support/agw.ts'
import { loadIris, irisPort } from '../../src/adapters/iris/iris.ts'
import { fileBlobStore } from '../../src/adapters/blobs/filesystem.ts'
import { composeUow } from '../../src/compose-store.ts'
import { answerDecision, askDecision, giveVerdict, submitArtifact } from '../../src/app/checkpoints.ts'
import { asksPass, NO_ASKS, readAnswers } from '../../src/app/checkpoints-asks.ts'
import { type PageDeps, sendDuePages } from '../../src/app/checkpoints-pages.ts'
import { type CheckpointLoopDeps, tryAnswerOpen } from '../../src/app/checkpoints-loop.ts'
import { checkpointUses } from '../../src/app/checkpoints-uses.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { type Question } from '../../src/domains/checkpoints/ask.ts'
import type { IrisAsk, Notifier, QuestionPort } from '../../src/domains/checkpoints/ports.ts'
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

interface FakeAsk {
  id: string
  question: Question
  state: IrisAsk['state']
  answer: IrisAsk['answer']
  outcome: { text: string; tone: string } | null
}

/** Iris as a fake: asks held by key, an answer given from the test, an outage or a refusal switched on. */
function fakeIris(inTransaction: () => boolean) {
  const asks = new Map<string, FakeAsk>()
  const state = { mode: 'up' as 'up' | 'refuse' | 'down' }
  const uploads: string[] = []
  const refused = new Set<string>()
  const port: QuestionPort = {
    place: async (question) => {
      expect(inTransaction()).toBe(false)
      if (state.mode === 'down') return err(portError('gone', 'iris is down'))
      if (state.mode === 'refuse') return err(portError('refused', 'iris answered 400'))
      const held = [...asks.values()].find((ask) => ask.question.key === question.key)
      if (held) return ok({ id: held.id })
      const id = `ask_${asks.size + 1}`
      asks.set(id, { id, question, state: 'open', answer: null, outcome: null })
      return ok({ id })
    },
    read: async (id) => {
      expect(inTransaction()).toBe(false)
      const ask = asks.get(id)
      return ask ? ok({ state: ask.state, answer: ask.answer }) : ok({ state: 'withdrawn', answer: null })
    },
    withdraw: async (id) => {
      const ask = asks.get(id)
      if (ask?.state === 'open') ask.state = 'withdrawn'
      return ok({ answered: ask?.state === 'answered' })
    },
    upload: async (link) => {
      expect(inTransaction()).toBe(false)
      uploads.push(link)
      if (refused.has(link)) return err(portError('refused', 'picture is not a PNG, JPEG or WebP'))
      return ok({ ref: `ref_${link.split('/').pop()?.replace('.png', '')}` })
    },
    report: async (id, outcome) => {
      const ask = asks.get(id)
      if (ask) ask.outcome = outcome
      return ok(undefined)
    },
  }
  return {
    port,
    asks,
    state,
    uploads,
    refused,
    only: (): FakeAsk => {
      expect(asks.size).toBe(1)
      return [...asks.values()][0] as FakeAsk
    },
    answer: (id: string, option: string | null, text: string | null = null) => {
      const ask = asks.get(id) as FakeAsk
      ask.state = 'answered'
      ask.answer = { option, text }
    },
  }
}

const clock: FixedClock = fixedClock('2026-03-01T12:00:00Z')
let deps: CheckpointLoopDeps & PageDeps
let iris: ReturnType<typeof fakeIris>
let sent: string[]
let cleared: string[]
let fullUow: ReturnType<typeof composeUow>

const notifier: Notifier = {
  clear: (sequence) => {
    cleared.push(sequence)
    return Promise.resolve(ok(undefined))
  },
  send: (page) => {
    expect(deps.uow.inTransaction()).toBe(false)
    sent.push(page.key)
    return Promise.resolve(ok(undefined))
  },
}

const withIris = (): CheckpointLoopDeps & PageDeps & { asks: NonNullable<PageDeps['asks']> } => {
  const asks = { iris: iris.port, planning: { uow: fullUow, clock, ids: deps.ids } }
  deps = { ...deps, asks }
  return { ...deps, asks }
}

beforeEach(async () => {
  await resetMigrated(db.sql)
  clock.set(new Date('2026-03-01T12:00:00Z'))
  sent = []
  cleared = []
  const uow = composeUow(db.sql)
  fullUow = uow
  iris = fakeIris(() => uow.inTransaction())
  deps = {
    uow,
    clock,
    ids: sequentialIds(),
    blobs: fileBlobStore(blobDir),
    consoleUrl: 'https://console.example.test',
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    agw: fakeAgw({}),
    recheckAfterMs: 0,
    notifier,
  }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

const record = async (issueId: IssueId, name: string, event: AnyIssueEvent) =>
  value(await recordIssueEvent(deps, { issueId, key: key('test', issueId, name), event }))

async function workingIssue(extra: { checkpoint?: 'spec' | 'gate'; kind?: 'incident' } = {}): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: {
        kind: 'filed',
        payload: { repo: 'example', title: 'the probe fails', kind: 'bug', origin: 'you', ...extra },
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

/** A Spec that shows one picture per option of the Decision, each at the link `linkOf` gives it. */
const linkOf = (option: string): string => `https://img.example.com/${option.replaceAll(' ', '-')}.png`
const pictureSpec = (): string =>
  `## Build\n\n${['pino', 'winston', 'wipe the table'].map((option) => `![${option}](${linkOf(option)})`).join('\n')}\n\n## Decided\n\nIt: why.\n`
const pictureExhibit = (options: string[]) => ({
  kind: 'pictures',
  pictures: options.map((option) => ({ option, image: linkOf(option) })),
})
const submit = async (issueId: IssueId, title: string, content: string): Promise<string> =>
  value(await submitArtifact(deps, { issueId, attempt: 1, raw: { kind: 'spec', title, content } })).artifact.id

const askDecisionOf = async (issueId: IssueId, patch: Record<string, unknown> = {}) => {
  const asked = value(await askDecision(deps, { issueId, attempt: 1, hold: 'held', form: { ...FORM, ...patch } }))
  if (asked.decision === null) throw new Error(`expected a Decision, got: ${asked.say}`)
  return asked.decision
}

/** The Decision reaches the owner (its page is planned) and the page goes out. */
async function reachOwner(): Promise<void> {
  value(await tryAnswerOpen(deps))
  value(await sendDuePages(deps))
}

const decisionRow = async (id: string) => {
  const [row] =
    await db.sql`SELECT answer, settled_by, answered_at, withdrawn_at FROM factory.decisions WHERE id = ${id}`
  return row as {
    answer: string | null
    settled_by: string | null
    answered_at: Date | null
    withdrawn_at: Date | null
  }
}
const asksTable = async () =>
  (await db.sql`SELECT key, state, applied_at, reported_at FROM factory.checkpoint_asks ORDER BY placed_at, key`) as {
    key: string
    state: string
    applied_at: Date | null
    reported_at: Date | null
  }[]

describe('a Decision on the phone', () => {
  test('goes to Iris as one question with its options, and no ntfy page goes', async () => {
    withIris()
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()

    expect(sent).toEqual([])
    const ask = iris.only()
    expect(ask.question).toMatchObject({
      kind: 'decision',
      checkpoint: decision.id,
      text: 'optional',
      url: `https://console.example.test/yours?item=${decision.id}`,
    })
    expect(ask.question.question).toBe('Which logging library should the server use?')
    expect(ask.question.question.length).toBeLessThanOrEqual(160)
    expect(ask.question.options.map((option) => option.label)).toEqual(['pino', 'winston', 'wipe the table'])
    expect(ask.question.options[0]).toMatchObject({ recommended: true, detail: 'JSON lines on stdout' })
    expect(ask.question.options[2]).toMatchObject({ destructive: true })
    expect(ask.question.options[1]?.destructive).toBeUndefined()
    expect(ask.question.context).toMatch(/Issue \d+ \(example\) waits for your answer\.$/)
    const [page] = await db.sql`SELECT sent_at FROM factory.checkpoint_pages`
    expect(page.sent_at).not.toBeNull()
    // Iris took it, so there is nothing on the ntfy line to clear
    value(await answerDecision(deps, { decisionId: decision.id, answer: 'pino' }))
    value(await sendDuePages(deps))
    expect(cleared).toEqual([])
  })

  test('its pictures go to Iris as uploads and sit in the context under their options, in option order', async () => {
    withIris()
    const issueId = await workingIssue()
    const spec = await submit(issueId, 'Logging', pictureSpec())
    await askDecisionOf(issueId, { artifact: spec, exhibit: pictureExhibit(['wipe the table', 'winston', 'pino']) })
    await reachOwner()

    const ask = iris.only()
    expect(iris.uploads).toEqual(['pino', 'winston', 'wipe the table'].map(linkOf))
    const { context } = ask.question
    expect(context).toContain('![pino](ref_pino)')
    expect(context.indexOf('![pino]')).toBeLessThan(context.indexOf('![winston]'))
    expect(context.indexOf('![winston]')).toBeLessThan(context.indexOf('![wipe the table]'))
    expect(context).toMatch(/Issue \d+ \(example\) waits for your answer\.$/)
  })

  test('a picture Iris will not take is named on the Console page, and the ask still goes', async () => {
    withIris()
    const issueId = await workingIssue()
    const spec = await submit(issueId, 'Logging', pictureSpec())
    iris.refused.add(linkOf('winston'))
    await askDecisionOf(issueId, { artifact: spec, exhibit: pictureExhibit(['pino', 'winston', 'wipe the table']) })
    await reachOwner()

    const { context } = iris.only().question
    expect(context).toContain('The picture of "winston" is on the Console page.')
    expect(context).not.toContain('![winston]')
    expect(context).toContain('![pino](ref_pino)')
    expect(sent).toEqual([])
  })

  test('a sentence he types with his tap goes to the Issue as a note', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    await askDecisionOf(issueId)
    await reachOwner()
    iris.answer(iris.only().id, 'o1', 'use JSON only')

    expect(value(await asksPass(full))).toMatchObject({ answered: 1, applied: 1 })
    const notes =
      (await db.sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'noted'`) as {
        text: string
      }[]
    expect(notes.map((note) => note.text)).toEqual(['use JSON only'])
  })

  test('four options are four options on the phone', async () => {
    withIris()
    const issueId = await workingIssue()
    await askDecisionOf(issueId, {
      options: [...FORM.options, { label: 'both', leadsTo: 'two loggers', reversible: true, cost: 'noise' }],
    })
    await reachOwner()
    expect(iris.only().question.options).toHaveLength(4)
  })

  test("his answer is recorded as the owner's, the form checked, and the outcome reported once", async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    const ask = iris.only()
    iris.answer(ask.id, 'o2')

    const first = value(await asksPass(full))
    expect(first).toMatchObject({ answered: 1, applied: 1, reported: 1 })
    expect(await decisionRow(decision.id)).toMatchObject({ answer: 'winston', settled_by: 'owner' })
    expect(ask.outcome).toMatchObject({ tone: 'success' })
    expect(ask.outcome?.text).toContain('Recorded: winston')
    expect(ask.outcome?.text).toMatch(/Issue \d+ goes on/)
    expect((await asksTable()).map((row) => [row.state, row.applied_at !== null, row.reported_at !== null])).toEqual([
      ['answered', true, true],
    ])

    // a second pass finds nothing to record or report
    expect(value(await asksPass(full))).toMatchObject({ answered: 0, applied: 0, reported: 0 })
  })

  test('an amended Decision takes its ask back and is asked again in its new form', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    const old = iris.only()

    const amended = await askDecisionOf(issueId, { question: 'Which logger, now that metrics matter?' })
    expect(amended.id).toBe(decision.id)
    expect(value(await asksPass(full))).toMatchObject({ withdrawn: 1, placed: 1 })

    expect(old.state).toBe('withdrawn')
    const fresh = [...iris.asks.values()].find((ask) => ask.id !== old.id) as FakeAsk
    expect(fresh.question.question).toContain('Which logger, now that metrics matter?')
    expect(fresh.question.key).not.toBe(old.question.key)
    expect((await asksTable()).map((row) => row.state)).toEqual(['withdrawn', 'open'])

    // an answer to the old ask can no longer land: it was taken back
    iris.answer(old.id, 'o1')
    value(await asksPass(full))
    expect(await decisionRow(decision.id)).toMatchObject({ answer: null })
  })

  test('an amended Decision held by the quiet hours is asked again once they end', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    await askDecisionOf(issueId)
    await reachOwner()
    await askDecisionOf(issueId, { question: 'Which logger, now that metrics matter?' })
    clock.set(new Date(2026, 2, 1, 23, 30))
    expect(value(await asksPass(full))).toMatchObject({ withdrawn: 1, placed: 0 })
    expect((await asksTable()).map((row) => row.state)).toEqual(['withdrawn'])
    clock.set(new Date(2026, 2, 2, 8, 0))
    expect(value(await asksPass(full))).toMatchObject({ withdrawn: 0, placed: 1 })
    expect((await asksTable()).map((row) => row.state)).toEqual(['withdrawn', 'open'])
  })

  test('an amended Decision Iris will not take is said, not silent', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    await askDecisionOf(issueId)
    await reachOwner()
    await askDecisionOf(issueId, { question: 'Which logger, now that metrics matter?' })
    iris.state.mode = 'refuse'
    const passed = value(await asksPass(full))
    expect(passed.problems).toEqual(['iris refused the amended question of decision_1'])
    // and it stays named on the passes after, though no page stands behind it
    expect(value(await asksPass(full)).problems).toEqual(['iris refused the question of decision_1'])
  })

  test('answered in the Console first, its ask is taken back and his later tap changes nothing', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    const ask = iris.only()
    value(await answerDecision(deps, { decisionId: decision.id, answer: 'pino', by: 'owner' }))

    expect(value(await asksPass(full))).toMatchObject({ withdrawn: 1 })
    expect(ask.state).toBe('withdrawn')
    expect(await decisionRow(decision.id)).toMatchObject({ answer: 'pino' })
  })

  test('a tap that lands after the Console took the answer says so and records nothing twice', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    const ask = iris.only()
    // he taps in Iris in the same moment the Console took the answer: Iris has it, the factory finds it answered
    iris.answer(ask.id, 'o2')
    value(await answerDecision(deps, { decisionId: decision.id, answer: 'pino', by: 'owner' }))

    value(await readAnswers(full))
    expect(await decisionRow(decision.id)).toMatchObject({ answer: 'pino' })
    expect(ask.outcome).toMatchObject({ tone: 'warning' })
    expect(ask.outcome?.text).toContain('answered in the Console first')
  })

  test('an answer stored before a restart is recorded once after it, and one recorded before it is only reported', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    const ask = iris.only()
    iris.answer(ask.id, 'o1')
    // the first pass stored his answer and died before it was recorded
    await deps.uow.run(async ({ checkpoints }) =>
      ok(
        await checkpoints.updateAsk(ask.question.key, {
          from: 'open',
          state: 'answered',
          closedAt: clock.now(),
          answer: { option: 'o1', text: null },
        }),
      ),
    )
    expect(await decisionRow(decision.id)).toMatchObject({ answer: null })

    expect(value(await readAnswers(full))).toMatchObject({ applied: 1, reported: 1 })
    expect(await decisionRow(decision.id)).toMatchObject({ answer: 'pino', settled_by: 'owner' })

    // a restart between the record and the report: the answer stands, the sentence is sent again, nothing else
    await db.sql`UPDATE factory.checkpoint_asks SET reported_at = NULL`
    ask.outcome = null
    expect(value(await readAnswers(full))).toMatchObject({ applied: 0, reported: 1 })
    expect(iris.only().outcome?.text).toContain('Recorded: pino')
  })

  test('the quiet hours hold the question as they hold the page', async () => {
    withIris()
    const issueId = await workingIssue()
    await askDecisionOf(issueId)
    clock.set(new Date(2026, 2, 1, 23, 30))
    await reachOwner()
    expect(iris.asks.size).toBe(0)
    expect(sent).toEqual([])
  })
})

describe('Iris is down or will not take it', () => {
  test('a refused question goes by ntfy at once', async () => {
    withIris()
    iris.state.mode = 'refuse'
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    expect(sent).toEqual([key('page', 'decision', decision.id)])
    expect((await asksTable()).map((row) => row.state)).toEqual(['refused'])
  })

  test('a refused Decision is named in the asks pass every pass while it stands', async () => {
    const full = withIris()
    iris.state.mode = 'refuse'
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    const named = [`iris refused the question of ${decision.id}`]
    expect(value(await asksPass(full)).problems).toEqual(named)
    expect(value(await asksPass(full)).problems).toEqual(named)
  })

  test('a refused Decision or gate is named once in its Issue timeline, with the reason Iris gave; an accepted one is not', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const timeline = async () =>
      (await db.sql`SELECT payload, actor FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'ask_refused'`) as {
        payload: unknown
        actor: string
      }[]
    await askDecisionOf(issueId)
    await reachOwner()
    expect(await timeline()).toHaveLength(0)
    expect(iris.asks.size).toBe(1)

    iris.state.mode = 'refuse'
    await db.sql`
      INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
      VALUES (${issueId}, 'owner', 'Which name should the verb have', 'row', ${clock.now()})`
    value(await asksPass(full))
    value(await asksPass(full))
    const rows = await timeline()
    expect(rows.map((row) => row.payload)).toEqual([
      { checkpoint: 'gate_1', kind: 'gate', reason: 'iris answered 400' },
    ])
    expect(rows[0]?.actor).toBe('factory')
  })

  test('a refused Decision is recorded on its Issue as the ask is stored', async () => {
    withIris()
    iris.state.mode = 'refuse'
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    await reachOwner()
    const rows =
      (await db.sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'ask_refused'`) as {
        payload: unknown
      }[]
    expect(rows.map((row) => row.payload)).toEqual([
      { checkpoint: decision.id, kind: 'decision', reason: 'iris answered 400' },
    ])
  })

  test('a Decision with a default pages no one: no ask, nothing said', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    await askDecisionOf(issueId, { noAnswer: { default: 'pino', waitMinutes: 240, consequence: 'pino is taken.' } })
    await reachOwner()
    expect(iris.asks.size).toBe(0)
    expect(sent).toEqual([])
    expect(value(await asksPass(full)).problems).toEqual([])
  })

  test('a silent Iris is waited for two minutes, then ntfy sends the page as before', async () => {
    withIris()
    iris.state.mode = 'down'
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    value(await tryAnswerOpen(deps))
    const first = value(await sendDuePages(deps))
    expect(first.sent).toEqual([])
    expect(first.failed[0]?.error).toContain('iris')
    expect(sent).toEqual([])

    // each retry waits its backoff; within the two minutes the line stays Iris's
    clock.set(new Date(clock.now().getTime() + 60_000))
    expect(value(await sendDuePages(deps)).sent).toEqual([])
    expect(sent).toEqual([])

    clock.set(new Date(clock.now().getTime() + 90_000))
    expect(value(await sendDuePages(deps)).sent).toEqual([key('page', 'decision', decision.id)])
    expect(sent).toEqual([key('page', 'decision', decision.id)])
  })

  test('an Iris that comes back takes the question before the two minutes are up, and ntfy sends nothing', async () => {
    withIris()
    iris.state.mode = 'down'
    const issueId = await workingIssue()
    await askDecisionOf(issueId)
    value(await tryAnswerOpen(deps))
    value(await sendDuePages(deps))
    iris.state.mode = 'up'
    clock.set(new Date(clock.now().getTime() + 40_000))
    value(await sendDuePages(deps))
    expect(sent).toEqual([])
    expect(iris.asks.size).toBe(1)
  })
})

describe('a review and an owner gate on the phone', () => {
  test("a Concept waiting for a verdict is one question, and his tap is the owner's verdict", async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const concept = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: { kind: 'concept', title: 'The queue concept', content: '# C' },
      }),
    )
    value(await sendDuePages(deps))
    expect(sent).toEqual([])
    const ask = iris.only()
    expect(ask.question).toMatchObject({ kind: 'review', checkpoint: concept.artifact.id, text: 'optional' })
    expect(ask.question.options.map((option) => option.id)).toEqual(['good', 'changes'])

    iris.answer(ask.id, 'changes', 'The second section is missing the failure case.')
    expect(value(await asksPass(full))).toMatchObject({ applied: 1 })
    const [verdict] =
      await db.sql`SELECT verdict, note, by FROM factory.verdicts WHERE artifact_id = ${concept.artifact.id}`
    expect(verdict).toMatchObject({ verdict: 'changes', by: 'owner' })
    expect(verdict.note).toContain('failure case')
    expect(ask.outcome).toMatchObject({ tone: 'success' })
  })

  test('a verdict given in the Console takes the question back', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const concept = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: { kind: 'concept', title: 'The queue concept', content: '# C' },
      }),
    )
    value(await sendDuePages(deps))
    const ask = iris.only()
    value(
      await giveVerdict(deps, { artifactId: concept.artifact.id, verdict: 'looks_good', note: null, revision: null }),
    )
    value(await asksPass(full))
    expect(ask.state).toBe('withdrawn')
  })

  test('an owner gate gets a question with its answers and the default, and his tap answers the gate', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const due = new Date(clock.now().getTime() + 6 * 3_600_000)
    await db.sql`
      INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at, default_answer, due, answers)
      VALUES (${issueId}, 'owner', 'Ship the cache rewrite behind a flag', 'row', ${clock.now()}, 'flag it', ${due},
              ${[
                { answer: 'flag it', does: 'ships dark behind a flag' },
                { answer: 'ship it', does: 'ships for everyone' },
              ]}::jsonb)`

    expect(value(await asksPass(full))).toMatchObject({ placed: 1 })
    const ask = iris.only()
    expect(ask.question).toMatchObject({ kind: 'gate', text: 'none' })
    expect(ask.question.options.map((option) => option.label)).toEqual(['flag it', 'ship it'])
    expect(ask.question.fallback).toMatchObject({ option: 'o1' })
    // placing again changes nothing
    expect(value(await asksPass(full))).toMatchObject({ placed: 0 })
    expect(iris.asks.size).toBe(1)

    iris.answer(ask.id, 'o2')
    value(await asksPass(full))
    const [gate] = await db.sql`SELECT outcome, answered_by FROM factory.planning_gates WHERE issue_id = ${issueId}`
    expect(gate).toMatchObject({ outcome: 'ship it', answered_by: 'owner' })
    expect(ask.outcome).toMatchObject({ tone: 'success' })
  })

  test('a gate with no listed answers takes his typed answer', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    await db.sql`
      INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
      VALUES (${issueId}, 'owner', 'Which name should the verb have', 'row', ${clock.now()})`
    value(await asksPass(full))
    const ask = iris.only()
    expect(ask.question).toMatchObject({ options: [], text: 'required' })
    iris.answer(ask.id, null, 'factory plan')
    value(await asksPass(full))
    const [gate] = await db.sql`SELECT outcome FROM factory.planning_gates WHERE issue_id = ${issueId}`
    expect(gate.outcome).toBe('factory plan')
  })
})

describe('the answer after a crash and the token not yet taken', () => {
  test("his own answer recorded before the crash is reported as recorded, not as the Console's", async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    const ask = iris.only()
    iris.answer(ask.id, 'o1')
    // the answer reached the Decision, and the process died before the row said so
    value(await answerDecision(deps, { decisionId: decision.id, answer: 'pino', by: 'owner' }))
    value(await readAnswers(full))
    expect(iris.only().outcome?.text).toContain('Recorded: pino')
  })

  test('an answer the database did not take is recorded on the next pass, never reported as refused', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    await db.sql`
      INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
      VALUES (${issueId}, 'owner', 'Which name should the verb have', 'row', ${clock.now()})`
    value(await asksPass(full))
    iris.answer(iris.only().id, null, 'factory plan')
    let timeouts = 1
    const run: typeof fullUow.run = (work) =>
      timeouts-- > 0 ? Promise.resolve(err(portError('timeout', 'the database did not answer'))) : fullUow.run(work)
    const slow = { ...full, asks: { ...full.asks, planning: { ...full.asks.planning, uow: { ...fullUow, run } } } }

    const first = value(await readAnswers(slow))
    expect(first).toMatchObject({ answered: 1, applied: 0, reported: 0 })
    expect(first.problems).toEqual(['the answer to gate_1 is not recorded yet: timeout: the database did not answer'])
    expect(value(await readAnswers(slow))).toMatchObject({ applied: 1, reported: 1, problems: [] })
    expect(iris.only().outcome?.text).toContain('Recorded: factory plan')
  })

  test('an ask the database will not read is a problem of the pass: the answers still come in', async () => {
    const full = withIris()
    await askDecisionOf(await workingIssue())
    await askDecisionOf(await workingIssue())
    await reachOwner()
    for (const ask of iris.asks.values()) iris.answer(ask.id, 'o1')
    // the pass lists the open asks, then reads each one's checkpoint: the first of these reads fails
    let calls = 0
    const run: typeof fullUow.run = (work) =>
      ++calls === 2 ? Promise.resolve(err(portError('timeout', 'the database did not answer'))) : fullUow.run(work)

    const passed = value(await asksPass({ ...full, uow: { ...fullUow, run } }))
    expect(passed).toMatchObject({ answered: 2, applied: 2 })
    expect(passed.problems).toEqual([expect.stringMatching(/^the ask of decision_\d could not be read: timeout$/)])
  })

  test('a gate question the app does not take is a problem of the pass', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    await db.sql`
      INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
      VALUES (${issueId}, 'owner', 'Which name should the verb have', 'row', ${clock.now()})`
    iris.state.mode = 'down'
    expect(value(await asksPass(full)).problems).toContain('iris did not take the question of gate_1: iris is down')
  })

  test('a refused question of a gate is said, and a wrong token is retried, never stored as refused', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    await db.sql`
      INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
      VALUES (${issueId}, 'owner', 'Which name should the verb have', 'row', ${clock.now()})`
    iris.state.mode = 'refuse'
    expect(value(await asksPass(full)).problems).toEqual(['iris refused the question of gate_1'])
    expect((await asksTable()).map((row) => row.state)).toEqual(['refused'])
    // a second pass still names it: the line is never silent about a question the owner never got on his phone
    expect(value(await asksPass(full)).problems).toEqual(['iris refused the question of gate_1'])
  })
})

describe('an answer given on the phone while the question changed', () => {
  const askedGate = async (due = new Date(clock.now().getTime() + 6 * 3_600_000)) => {
    const full = withIris()
    const issueId = await workingIssue()
    await db.sql`
      INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at, default_answer, due, answers)
      VALUES (${issueId}, 'owner', 'Ship the cache rewrite behind a flag', 'row', ${clock.now()}, 'flag it', ${due},
              ${[
                { answer: 'flag it', does: 'ships dark behind a flag' },
                { answer: 'ship it', does: 'ships for everyone' },
              ]}::jsonb)`
    value(await asksPass(full))
    return { full, issueId, ask: iris.only() }
  }
  const gateRow = async (issueId: IssueId) =>
    (await db.sql`SELECT outcome, answered_by FROM factory.planning_gates WHERE issue_id = ${issueId}`)[0]

  test('a default taken before the next pass is replaced by his answer, and the phone gets the outcome', async () => {
    const { full, issueId, ask } = await askedGate()
    iris.answer(ask.id, 'o2')
    await db.sql`
      UPDATE factory.planning_gates SET outcome = default_answer, answered_by = 'factory', answered_at = ${clock.now()},
        passed_at = ${clock.now()}, defaulted_at = ${clock.now()} WHERE issue_id = ${issueId}`

    expect(value(await asksPass(full))).toMatchObject({ withdrawn: 0, answered: 1, applied: 1, reported: 1 })
    expect(await gateRow(issueId)).toMatchObject({ outcome: 'ship it', answered_by: 'owner' })
    expect(ask.outcome).toMatchObject({ tone: 'success' })
  })

  test('an answer to options the gate no longer offers is refused on the phone', async () => {
    const { full, issueId, ask } = await askedGate()
    iris.answer(ask.id, 'o2')
    await db.sql`
      UPDATE factory.planning_gates SET answers = ${[
        { answer: 'drop it', does: 'nothing ships' },
        { answer: 'flag it', does: 'ships dark behind a flag' },
      ]}::jsonb WHERE issue_id = ${issueId}`

    value(await asksPass(full))
    expect(await gateRow(issueId)).toMatchObject({ outcome: null })
    expect(ask.outcome?.text).toContain('Not recorded: the question was asked again since')
  })

  test("a Concept he answered after the factory's verdict is not reported as recorded", async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const concept = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: { kind: 'concept', title: 'The queue concept', content: '# C' },
      }),
    )
    value(await sendDuePages(deps))
    const ask = iris.only()
    iris.answer(ask.id, 'changes')
    value(
      await giveVerdict(deps, {
        artifactId: concept.artifact.id,
        verdict: 'looks_good',
        note: null,
        revision: null,
        by: 'factory',
      }),
    )

    value(await asksPass(full))
    expect(ask.outcome).toMatchObject({ tone: 'warning' })
    expect(ask.outcome?.text).toContain('Not recorded')
    expect(ask.outcome?.text).toContain('looks good')
  })

  /** The first event written finds its version taken, as when another event of the Issue commits in between. */
  const conflictOnce = (): typeof fullUow => {
    let conflicts = 1
    const run: typeof fullUow.run = (work) =>
      fullUow.run((stores) =>
        work({
          ...stores,
          work: {
            ...stores.work,
            updateIssue: (issue, version) =>
              conflicts-- > 0 ? Promise.resolve(false) : stores.work.updateIssue(issue, version),
          },
        }),
      )
    return { ...fullUow, run }
  }

  test('a version conflict on a Decision is recorded on the next pass', async () => {
    const full = withIris()
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    iris.answer(iris.only().id, 'o2')
    const busy = { ...full, uow: conflictOnce() }

    expect(value(await readAnswers(busy))).toMatchObject({ applied: 0, reported: 0 })
    expect(value(await readAnswers(busy))).toMatchObject({ applied: 1, reported: 1 })
    expect(await decisionRow(decision.id)).toMatchObject({ answer: 'winston', settled_by: 'owner' })
    expect(iris.only().outcome).toMatchObject({ tone: 'success' })
  })

  test('a version conflict on a gate is recorded on the next pass', async () => {
    const { full, issueId, ask } = await askedGate()
    iris.answer(ask.id, 'o2')
    const busy = { ...full, asks: { ...full.asks, planning: { ...full.asks.planning, uow: conflictOnce() } } }

    expect(value(await readAnswers(busy))).toMatchObject({ applied: 0, reported: 0 })
    expect(value(await readAnswers(busy))).toMatchObject({ applied: 1, reported: 1 })
    expect(await gateRow(issueId)).toMatchObject({ outcome: 'ship it', answered_by: 'owner' })
    expect(ask.outcome).toMatchObject({ tone: 'success' })
  })
})

describe('Iris unset', () => {
  test('changes nothing: the page goes by ntfy and the asks pass has nothing to do', async () => {
    const issueId = await workingIssue()
    const decision = await askDecisionOf(issueId)
    await reachOwner()
    expect(sent).toEqual([key('page', 'decision', decision.id)])
    expect(value(await checkpointUses(deps).asks())).toEqual(NO_ASKS)
    expect(await asksTable()).toEqual([])
  })

  test('is read from FACTORY_IRIS_URL and IRIS_TOKEN together, or not at all', () => {
    expect(loadIris({})).toBeNull()
    expect(loadIris({ FACTORY_IRIS_URL: 'https://iris.example.test/', IRIS_TOKEN: 't' })).toEqual({
      url: 'https://iris.example.test',
      token: 't',
    })
    // a half-set pair is off, never a failed boot
    expect(loadIris({ FACTORY_IRIS_URL: 'https://iris.example.test' })).toBeNull()
    expect(loadIris({ IRIS_TOKEN: 't' })).toBeNull()
  })
})

describe('the Iris adapter', () => {
  test('puts an ask with its key and reads, withdraws and reports it, each failure told by its kind', async () => {
    const seen: { method: string; path: string; auth: string | null; body: unknown }[] = []
    let status = 201
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url)
        const text = await request.text()
        seen.push({
          method: request.method,
          path: url.pathname + url.search,
          auth: request.headers.get('authorization'),
          body: text === '' ? null : JSON.parse(text),
        })
        if (request.method === 'GET') {
          return Response.json({ state: 'answered', answer: { option: 'o1', text: null, device: 'd', at: 'x' } })
        }
        if (url.pathname.endsWith('/outcome')) return Response.json({ ok: true })
        return status === 201
          ? Response.json({ id: 'ask_9' }, { status })
          : Response.json({ message: 'no' }, { status })
      },
    })
    try {
      const port = irisPort({ url: server.url.href.replace(/\/$/, ''), token: 'secret-token' })
      const question: Question = {
        key: 'page:decision:decision_1:abc',
        kind: 'decision',
        checkpoint: 'decision_1',
        form: 'abc',
        issueId: 'issue_1',
        question: 'Which one?',
        context: 'It waits.',
        pictures: [],
        tail: '',
        options: [
          { id: 'o1', label: 'a' },
          { id: 'o2', label: 'b', destructive: true },
        ],
        text: 'none',
        fallback: { option: 'o1', at: new Date('2026-03-02T00:00:00Z') },
        url: 'https://console.example.test/yours?item=decision_1',
        readings: { o1: 'a', o2: 'b' },
      }
      expect(value(await port.place(question))).toEqual({ id: 'ask_9' })
      expect(seen[0]).toMatchObject({
        method: 'POST',
        path: '/v1/asks',
        auth: 'Bearer secret-token',
        body: {
          key: question.key,
          from: 'factory',
          text: 'none',
          fallback: { option: 'o1', at: '2026-03-02T00:00:00.000Z' },
        },
      })
      expect(value(await port.read('ask_9', 20))).toEqual({
        state: 'answered',
        answer: { option: 'o1', text: null },
      })
      expect(seen[1]?.path).toBe('/v1/asks/ask_9?wait=20')
      expect(value(await port.report('ask_9', { text: 'Recorded.', tone: 'success' }))).toBeUndefined()

      status = 400
      expect((await port.place(question)).ok).toBe(false)
      const refused = await port.place(question)
      expect(!refused.ok && refused.error.kind).toBe('refused')
      status = 503
      const down = await port.place(question)
      expect(!down.ok && down.error.kind).toBe('gone')
      // a wrong token or a rate limit is no refusal of the question
      status = 401
      const token = await port.place(question)
      expect(!token.ok && token.error.kind).toBe('gone')
    } finally {
      await server.stop(true)
    }
    const stopped = await irisPort({ url: 'http://127.0.0.1:1', token: 'secret-token' }).withdraw('ask_9')
    expect(!stopped.ok && stopped.error.kind).toBe('gone')
    expect(!stopped.ok && stopped.error.detail).not.toContain('secret-token')
  })
})

describe('the Iris line uploads a picture', () => {
  test('its bytes go up as the picture type, and a link that is not a picture is refused', async () => {
    const seen: string[] = []
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (request) => {
        const url = new URL(request.url)
        if (url.pathname === '/pic.png') {
          return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } })
        }
        if (url.pathname === '/page.html')
          return new Response('<p>no</p>', { headers: { 'content-type': 'text/html' } })
        seen.push(`${request.method} ${url.pathname} ${request.headers.get('content-type')}`)
        return Response.json({ ref: 'ref_pic', width: 1, height: 1 })
      },
    })
    try {
      const origin = server.url.href.replace(/\/$/, '')
      const port = irisPort({ url: origin, token: 'secret-token' })
      expect(value(await port.upload(`${origin}/pic.png`))).toEqual({ ref: 'ref_pic' })
      expect(seen).toEqual(['POST /v1/uploads image/png'])
      const refused = await port.upload(`${origin}/page.html`)
      expect(refused.ok).toBe(false)
      expect(seen).toHaveLength(1)
    } finally {
      void server.stop(true)
    }
  })
})
