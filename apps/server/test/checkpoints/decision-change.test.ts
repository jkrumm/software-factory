import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { YoursModel } from '@software-factory/contract'
import { fileBlobStore } from '../../src/adapters/blobs/filesystem.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { answerDecision, askDecision, showDecision, type Raised } from '../../src/app/checkpoints.ts'
import { changeDecision, fileDecisionChanges } from '../../src/app/checkpoints-change.ts'
import type { CheckpointLoopDeps } from '../../src/app/checkpoints-loop.ts'
import { checkpointUses } from '../../src/app/checkpoints-uses.ts'
import type { PageDeps } from '../../src/app/checkpoints-pages.ts'
import { fileNewIssue, type NewIssueDeps, type NewIssueInput } from '../../src/app/issue-new.ts'
import { recordIssueEvent } from '../../src/app/issues.ts'
import type { DecisionId } from '../../src/domains/checkpoints/decision.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { issueDetail } from '../../src/read/issues.ts'
import { tookRecommendation } from '../../src/read/kpis.ts'
import { readNeeds } from '../../src/read/needs.ts'
import { readYours } from '../../src/read/yours.ts'
import { fakeAgw } from '../support/agw.ts'
import { startWorld, type World } from '../planning/support.ts'

/** A Decision that can be taken back does not hold the work, and the owner can change any answer taken for him. */
let world: World
let blobDir: string
let deps: CheckpointLoopDeps & PageDeps
/** set to make the filing fail once, as a crash between the change and the filing would */
let filingFails = false

beforeAll(async () => {
  world = await startWorld()
  blobDir = await mkdtemp('/tmp/factory-blobs-')
})
afterAll(async () => {
  await world.stop()
  await rm(blobDir, { recursive: true, force: true })
})

beforeEach(async () => {
  await world.reset()
  filingFails = false
  const filing = {
    ...world.deps,
    locate: async (repo: string) => ok(`/src/${repo}`),
    blobs: undefined,
    consoleUrl: 'http://console.test',
  } as unknown as NewIssueDeps
  deps = {
    uow: postgresUnitOfWork(world.db.sql, (tx) => ({
      work: postgresWorkStore(tx),
      checkpoints: postgresCheckpointStore(tx),
      errands: postgresErrandStore(tx),
      later: postgresLaterStore(tx),
    })),
    clock: world.clock,
    ids: world.deps.ids,
    blobs: fileBlobStore(blobDir),
    consoleUrl: 'http://console.test',
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    agw: fakeAgw({}),
    recheckAfterMs: 0,
    notifier: { send: async () => ok(undefined) },
    fileChange: async (input: NewIssueInput) =>
      filingFails ? err(portError('gone', 'the database is gone')) : fileNewIssue(filing, input),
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

async function workingIssue(repo = 'example'): Promise<IssueId> {
  const filed = value(
    await fileNewIssue(
      {
        ...world.deps,
        locate: async () => ok(`/src/${repo}`),
        blobs: undefined,
        consoleUrl: 'http://console.test',
      } as unknown as NewIssueDeps,
      { repo, title: 'the probe fails', source: 'request', after: [], alone: true, actor: 'owner' },
    ),
  )
  const id = filed.issue.id
  await record(id, 'settled', { kind: 'settled', payload: {}, actor: 'factory' })
  await record(id, 'admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
  await record(id, 'lead_started', { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' })
  return id
}

const option = (label: string, reversible: boolean) => ({
  label,
  leadsTo: `The server logs with ${label}.`,
  cost: 'A day to swap.',
  reversible,
})
const FORM = {
  class: 'direction',
  whyYours: 'What the server logs is what its users can ask support about.',
  question: 'Which logging library should the server use?',
  recommendation: 'pino',
  checked: 'Read the package sizes.',
  options: [option('pino', true), option('winston', true)],
  noAnswer: { consequence: 'The server keeps console logging.' },
}

const ask = async (issueId: IssueId, patch: Record<string, unknown> = {}, hold?: string): Promise<Raised> => {
  const asked = value(
    await askDecision(deps, { issueId, attempt: 1, form: { ...FORM, ...patch }, ...(hold ? { hold } : {}) }),
  )
  if (asked.decision === null) throw new Error('nothing raised')
  return asked
}

const stateOf = async (issueId: IssueId) => {
  const [row] = await world.db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issueId}`
  return row as { state: string; wait_reason: string | null }
}
const eventsOf = async (issueId: IssueId): Promise<string[]> =>
  (
    await world.db
      .sql`SELECT kind FROM factory.issue_events WHERE issue_id = ${issueId} AND result = 'applied' ORDER BY version`
  ).map((row: { kind: string }) => row.kind)
const notesOf = async (issueId: IssueId): Promise<string[]> =>
  (
    await world.db
      .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'noted' AND actor = 'owner' AND result = 'applied' AND payload->>'text' LIKE 'He changes%' ORDER BY version`
  ).map((row: { text: string }) => row.text)
const filedUndos = async () =>
  (await world.db.sql`SELECT issue_id, payload->>'title' AS title, payload->>'repo' AS repo FROM factory.issue_events
    WHERE kind = 'filed' AND payload->>'title' LIKE '%, not %' ORDER BY id`) as {
    issue_id: string
    title: string
    repo: string
  }[]
const close = (issueId: IssueId) =>
  record(issueId, 'cancel', { kind: 'cancelled', payload: { reason: 'done with it' }, actor: 'owner' })
const change = (id: DecisionId, to: string, note?: string) =>
  changeDecision(deps, { decisionId: id, option: to, ...(note ? { note } : {}) })

describe('the ask that need not wait', () => {
  for (const cls of ['direction', 'irreversible'] as const) {
    test(`class ${cls} with a recommendation that can be taken back is answered at once`, async () => {
      const issueId = await workingIssue()
      const asked = await ask(issueId, { class: cls })
      expect(asked.decision).toMatchObject({
        answer: 'pino',
        settledBy: 'default',
        source: 'at once: it can be taken back',
      })
      expect(asked.say).toContain('Go on with pino. He sees it and can change it; you hear if he does.')
      expect(asked.say).toContain('Never write that he did.')
      expect(await stateOf(issueId)).toEqual({ state: 'working', wait_reason: null })
      expect(await eventsOf(issueId)).not.toContain('asked')
    })

    test(`class ${cls} with a recommendation that cannot be taken back waits`, async () => {
      const issueId = await workingIssue()
      const asked = await ask(issueId, { class: cls, options: [option('pino', false), option('winston', true)] })
      expect(asked.decision.answer).toBeNull()
      expect((await stateOf(issueId)).wait_reason).toBe('decision')
    })
  }

  for (const cls of ['spend', 'people', 'security']) {
    test(`class ${cls} waits whatever can be taken back`, async () => {
      const issueId = await workingIssue()
      expect((await ask(issueId, { class: cls })).decision.answer).toBeNull()
      expect((await stateOf(issueId)).wait_reason).toBe('decision')
    })
  }

  test('--hold keeps the wait, and says why', async () => {
    const issueId = await workingIssue()
    const asked = await ask(issueId, {}, 'the whole build turns on it')
    expect(asked.decision).toMatchObject({ answer: null, hold: 'the whole build turns on it' })
    expect((await stateOf(issueId)).wait_reason).toBe('decision')
  })

  test('the same ask twice is one Decision, and says go on again', async () => {
    const issueId = await workingIssue()
    const first = await ask(issueId)
    const again = await ask(issueId)
    expect(again.result).toBe('replayed')
    expect(again.decision.id).toBe(first.decision.id)
    expect(again.say).toContain('Go on with pino')
  })

  test('the same question with another case is a new Decision, and only it stands in Yours', async () => {
    const issueId = await workingIssue()
    const first = await ask(issueId)
    world.clock.set(new Date(world.clock.now().getTime() + 1000))
    const second = await ask(issueId, { recommendation: 'winston' })
    expect(second.decision.id).not.toBe(first.decision.id)
    expect(second.decision.answer).toBe('winston')
    expect((await yours()).matters.map((matter) => matter.id)).toEqual([second.decision.id])
  })

  test('a question that waited before and after an at-once answer still raises a wait', async () => {
    const issueId = await workingIssue()
    const open = await ask(issueId, { class: 'spend' })
    await ask(issueId, { checked: 'Read them once more.' })
    const held = await ask(issueId, { checked: 'Read them a third time.' }, 'it matters')
    expect(held.decision.id).not.toBe(open.decision.id)
    expect((await stateOf(issueId)).wait_reason).toBe('decision')
  })

  test('a question he decided otherwise takes no default on a timer either', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    value(await change(decision.id, 'winston'))
    const again = await ask(
      issueId,
      {
        checked: 'Read them once more.',
        noAnswer: { consequence: 'The lead logs with pino.', default: 'pino', waitMinutes: 30 },
      },
      'it matters',
    )
    expect(again.decision.form.noAnswer).toMatchObject({ default: null, waitMinutes: null })
    expect(again.decision.hold).toBe('he answered this question otherwise before')
  })

  test('a held question amended without a hold keeps waiting', async () => {
    const issueId = await workingIssue()
    await ask(issueId, {}, 'it matters')
    const amended = await ask(issueId, { checked: 'Read them twice.' })
    expect(amended.decision).toMatchObject({ answer: null, hold: 'it matters' })
    expect((await stateOf(issueId)).wait_reason).toBe('decision')
  })

  test('asked again after he chose, the reply no longer says he has not', async () => {
    const issueId = await workingIssue()
    const patch = { noAnswer: { consequence: 'The lead logs with pino.', default: 'pino', waitMinutes: 30 } }
    const { decision } = await ask(issueId, patch)
    value(await change(decision.id, 'winston'))
    const again = await ask(issueId, patch)
    expect(again.decision.id).toBe(decision.id)
    expect(again.say).toBe('Go on with winston: he chose it.')
  })

  test('a question he changed is not answered at once again, in this attempt or a later one', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    value(await change(decision.id, 'winston'))
    const again = await ask(issueId, { checked: 'Read them once more.' })
    expect(again.decision).toMatchObject({ answer: null, hold: 'he answered this question otherwise before' })
    expect((await stateOf(issueId)).wait_reason).toBe('decision')
  })

  test('an open Decision amended into one that can be taken back is answered then', async () => {
    const issueId = await workingIssue()
    const held = await ask(issueId, { class: 'spend' })
    const amended = await ask(issueId, { checked: 'Read them twice.' })
    expect(amended.result).toBe('amended')
    expect(amended.decision).toMatchObject({ id: held.decision.id, answer: 'pino', settledBy: 'default', hold: null })
    expect((await stateOf(issueId)).state).toBe('working')
    const notes = await world.db
      .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'noted'`
    expect(notes.map((row: { text: string }) => row.text).join(' ')).toContain('Never write that he did.')
  })
})

const yours = async () =>
  YoursModel.parse(await readYours(world.db.sql, await readNeeds(world.db.sql, world.clock.now()), undefined))

describe('a direction question stays his', () => {
  test('it stands in Yours holding nothing, one minute, until he confirms it', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    const [matter] = (await yours()).matters
    expect(matter).toMatchObject({
      id: decision.id,
      minutes: 1,
      ifYouLeave: 'It goes on with pino. Change it if you want.',
      holds: { issues: [], rows: 0 },
      endsAt: null,
    })
    const [item] = (await readNeeds(world.db.sql, world.clock.now())).items
    expect(item?.doThis.command).toBe(`factory decision change ${decision.id} 'pino'`)

    const confirmed = value(await change(decision.id, 'pino'))
    expect(confirmed.say).toContain('nobody is told')
    expect(confirmed.decision).toMatchObject({ changedTo: 'pino', changes: 0, answer: 'pino' })
    expect(await notesOf(issueId)).toEqual([])
    expect((await yours()).matters).toEqual([])
  })

  test('pressing an option as an answer changes it', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    const answered = value(await checkpointUses(deps).answer({ decisionId: decision.id, answer: 'winston' }))
    expect(answered.decision).toMatchObject({ answer: 'pino', changedTo: 'winston' })
    expect(await notesOf(issueId)).toHaveLength(1)
    expect((await yours()).matters).toEqual([])
  })

  test('it leaves after seven days, or when its Issue closes', async () => {
    const issueId = await workingIssue()
    await ask(issueId)
    const at = world.clock.now().getTime()
    world.clock.set(new Date(at + 7 * 24 * 3_600_000 - 60_000))
    expect((await yours()).matters).toHaveLength(1)
    world.clock.set(new Date(at + 7 * 24 * 3_600_000 + 60_000))
    expect((await yours()).matters).toEqual([])
    world.clock.set(new Date(at))
    expect((await yours()).matters).toHaveLength(1)
    await close(issueId)
    expect((await yours()).matters).toEqual([])
  })

  test('an irreversible question with a step that can be undone is not in Yours', async () => {
    const issueId = await workingIssue()
    await ask(issueId, { class: 'irreversible' })
    expect((await yours()).matters).toEqual([])
  })
})

describe('he changes an answer', () => {
  test('the standing word an earlier answer gave ends with the change', async () => {
    const issueId = await workingIssue()
    // a repo the factory does not know counts as work, which takes no standing word
    await world.db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      SELECT repo, repo, 'file', '{}'::jsonb FROM factory.issues WHERE id = ${issueId}
      ON CONFLICT (name) DO UPDATE SET repo = EXCLUDED.repo, source = 'file', project = '{}'::jsonb`
    const { decision } = await ask(issueId, { class: 'spend' })
    value(await answerDecision(deps, { decisionId: decision.id, answer: 'pino', fromNowOn: true, by: 'owner' }))
    const openWords = async () =>
      (await world.db.sql`SELECT count(*)::int AS n FROM factory.permissions WHERE withdrawn_at IS NULL`)[0]
    expect(await openWords()).toEqual({ n: 1 })
    expect(value(await change(decision.id, 'winston')).say).toContain('The standing word it gave is taken back.')
    expect(await openWords()).toEqual({ n: 0 })
  })

  test('a note beside the change is no rubber stamp, and every read takes the answer that holds', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    value(await change(decision.id, 'winston'))
    value(await change(decision.id, 'pino', 'Agreed on reflection.'))
    const [row] = await world.db.sql`SELECT holding_answer FROM factory.decisions WHERE id = ${decision.id}`
    expect(row).toEqual({ holding_answer: 'pino' })
    const [stamped] = await world.db
      .sql`SELECT count(*)::int AS n FROM factory.decisions d WHERE d.id = ${decision.id} AND ${tookRecommendation(world.db.sql)}`
    expect(stamped).toEqual({ n: 0 })
  })

  test('a running lead hears it as his word, in one note', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    const changed = value(await change(decision.id, 'winston', 'Keep it readable.'))
    expect(changed.decision).toMatchObject({ answer: 'pino', changedTo: 'winston', changedBy: 'owner', changes: 1 })
    const detail = await issueDetail(
      { sql: world.db.sql, clock: world.clock, deriveSession },
      { id: issueId, quota: new Map() },
    )
    expect(detail?.asks.map((line) => line.answer)).toEqual(['winston'])
    expect(await notesOf(issueId)).toEqual([
      'He changes the answer to "Which logging library should the server use?": winston, not pino. Keep it readable. Undo what followed from pino and go on.',
    ])
  })

  test('a waiting lead carries it in what ends its wait', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    await ask(issueId, { class: 'spend', question: 'Which plan should we pay for?' })
    value(await change(decision.id, 'winston'))
    expect((await stateOf(issueId)).wait_reason).toBe('decision')
    expect(await notesOf(issueId)).toHaveLength(1)
  })

  test('changed twice and changed back: the last change holds, each is told', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    value(await change(decision.id, 'winston'))
    value(await change(decision.id, 'winston'))
    const back = value(await change(decision.id, 'pino'))
    expect(back.decision).toMatchObject({ answer: 'pino', changedTo: 'pino', changes: 2 })
    expect((await notesOf(issueId)).map((note) => note.split(': ')[1]?.split('.')[0])).toEqual([
      'winston, not pino',
      'pino, not winston',
    ])
  })

  test('his own answer can be changed too, and what cannot be taken back is said', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId, {
      class: 'spend',
      options: [option('pino', false), option('winston', true)],
    })
    value(await checkpointUses(deps).answer({ decisionId: decision.id, answer: 'pino' }))
    const changed = value(await change(decision.id, 'winston'))
    expect(changed.say).toContain('"pino" cannot be taken back')
  })

  test('a change during the watch is filed once the Issue closes, not told to a lead that shipped', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    await record(issueId, 'ship', { kind: 'shipped', payload: { attempt: 1, decided: [] }, actor: 'lead' })
    expect((await stateOf(issueId)).state).toBe('watching')
    const changed = value(await change(decision.id, 'winston'))
    expect(changed.say).toContain('has shipped')
    expect(await notesOf(issueId)).toEqual([])
    expect(await fileDecisionChanges(deps)).toEqual([])
    expect(value(await change(decision.id, 'pino')).say).toContain('nothing is filed')
    value(await change(decision.id, 'winston'))
    await close(issueId)
    expect(await fileDecisionChanges(deps)).toHaveLength(1)
  })

  test('a watch the steward deferred is still a shipped Issue', async () => {
    const issueId = await workingIssue()
    const blocker = await workingIssue()
    const { decision } = await ask(issueId)
    await record(issueId, 'ship', { kind: 'shipped', payload: { attempt: 1, decided: [] }, actor: 'lead' })
    await record(issueId, 'defer', { kind: 'deferred', payload: { attempt: 1, after: [blocker] }, actor: 'steward' })
    expect((await stateOf(issueId)).wait_reason).toBe('dependency')
    expect(value(await change(decision.id, 'winston')).say).toContain('has shipped')
    expect(await notesOf(issueId)).toEqual([])
  })

  test('an answer typed in another case than its option is owed nothing once changed back', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    await world.db.sql`UPDATE factory.decisions SET answer = 'PINO' WHERE id = ${decision.id}`
    await record(issueId, 'ship', { kind: 'shipped', payload: { attempt: 1, decided: [] }, actor: 'lead' })
    value(await change(decision.id, 'winston'))
    value(await change(decision.id, 'pino'))
    await close(issueId)
    expect(await fileDecisionChanges(deps)).toEqual([])
  })

  test('a closed Issue gets one Issue filed, and a repeat files none', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    await record(issueId, 'ship', {
      kind: 'shipped',
      payload: { attempt: 1, decided: ['Log with pino. Revert: swap the logger back'] },
      actor: 'lead',
    })
    await close(issueId)

    const changed = value(await change(decision.id, 'winston', 'Keep it readable.'))
    expect(changed.issue).toBeNull()
    const [filed] = await filedUndos()
    expect(filed).toMatchObject({ title: 'winston, not pino', repo: 'example' })
    expect(changed.say).toContain(`Filed as ${filed?.issue_id}`)
    expect(changed.decision.changeIssue).toBe(filed?.issue_id as IssueId)
    const [note] = await world.db
      .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${filed?.issue_id ?? ''} AND kind = 'noted'`
    expect(note.text).toContain('swap the logger back')
    expect(note.text).toContain('Keep it readable.')

    value(await change(decision.id, 'winston'))
    expect(await fileDecisionChanges(deps)).toEqual([])
    expect(await filedUndos()).toHaveLength(1)
  })

  test('a filing that did not happen is made by the next pass, once', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    await close(issueId)
    filingFails = true
    const changed = value(await change(decision.id, 'winston'))
    expect(changed.say).toContain('The next pass files it.')
    expect(await filedUndos()).toHaveLength(0)
    filingFails = false
    expect(await fileDecisionChanges(deps)).toHaveLength(1)
    expect(await fileDecisionChanges(deps)).toEqual([])
    expect((await filedUndos()).map((filed) => filed.title)).toEqual(['winston, not pino'])
    expect(value(await showDecision(deps, decision.id)).changeTold).toBe('winston')
  })

  test('a change back before the filing happened owes nothing', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    await close(issueId)
    filingFails = true
    value(await change(decision.id, 'winston'))
    filingFails = false
    value(await change(decision.id, 'pino'))
    expect(await fileDecisionChanges(deps)).toEqual([])
    expect(await filedUndos()).toHaveLength(0)
  })

  test('a work repo gets its Issue too', async () => {
    const issueId = await workingIssue('work-repo-1')
    const { decision } = await ask(issueId)
    await close(issueId)
    value(await change(decision.id, 'winston'))
    expect((await filedUndos()).map((filed) => filed.repo)).toEqual(['work-repo-1'])
  })

  test('refused: an option that is none, an open Decision, a withdrawn one, an unknown one', async () => {
    const issueId = await workingIssue()
    const { decision } = await ask(issueId)
    expect(errorOf(await change(decision.id, 'bunyan'))).toMatchObject({
      kind: 'invalid',
      detail: expect.stringContaining('pino | winston'),
    })
    const open = await ask(issueId, { class: 'spend', question: 'Which plan should we pay for?' })
    expect(errorOf(await change(open.decision.id, 'pino'))).toMatchObject({
      kind: 'invalid',
      detail: expect.stringContaining('decision answer'),
    })
    await close(issueId)
    await checkpointUses(deps).look()
    expect(errorOf(await change(open.decision.id, 'pino'))).toMatchObject({
      kind: 'invalid',
      detail: expect.stringContaining('withdrawn'),
    })
    expect(errorOf(await change('decision_none' as DecisionId, 'pino'))).toMatchObject({ kind: 'not_found' })
  })
})
