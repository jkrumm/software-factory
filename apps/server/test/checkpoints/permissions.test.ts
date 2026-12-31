import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { KpiModel, NeedsModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { fileBlobStore } from '../../src/adapters/blobs/filesystem.ts'
import {
  answerDecision,
  askDecision,
  type CheckpointDeps,
  finishErrand,
  raiseErrand,
  requestErrand,
  turnBackErrand,
} from '../../src/app/checkpoints.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { listPermissions, restorePermission, withdrawPermission } from '../../src/app/permissions.ts'
import { composeUow } from '../../src/compose-store.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { readKpis } from '../../src/read/kpis.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'
import { fakeAgw } from '../support/agw.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

/**
 * Standing words: what he answered "from now on" is offered to the next ask of its project and class, and "do it
 * yourself" to the next raise or request of its need and matter.
 */
let db: TestCluster
let blobDir: string
const clock: FixedClock = fixedClock('2026-12-23T10:00:00Z')
let deps: CheckpointDeps

beforeAll(async () => {
  db = await startMigratedCluster()
  blobDir = await mkdtemp('/tmp/factory-blobs-')
})
afterAll(async () => {
  await db.stop()
  await rm(blobDir, { recursive: true, force: true })
})

beforeEach(async () => {
  await resetMigrated(db.sql)
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('app', '/src/app', 'file', '{}'::jsonb), ('other', '/src/other', 'file', '{}'::jsonb)`
  clock.set(new Date('2026-12-23T10:00:00Z'))
  deps = {
    uow: composeUow(db.sql),
    clock,
    ids: sequentialIds(),
    blobs: fileBlobStore(blobDir),
    consoleUrl: 'https://console.example.test',
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    agw: fakeAgw({}),
    alertSubjects: async () => ok([]),
    queuedAsks: async () => [],
    commands: { run: async () => err(portError('unreadable', 'x')) },
  } as unknown as CheckpointDeps
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}
const refusal = <T, E>(result: Result<T, E>): string => {
  if (result.ok) throw new Error(`expected a refusal, got ${JSON.stringify(result.value)}`)
  return JSON.stringify(result.error)
}
const record = async (issueId: IssueId, name: string, event: AnyIssueEvent) =>
  value(await recordIssueEvent(deps, { issueId, key: key('test', issueId, name), event }))

async function workingIssue(repo = 'app'): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: { kind: 'filed', payload: { repo, title: 'a change', kind: 'feature', origin: 'you' }, actor: 'factory' },
    }),
  )
  const id = filed.issue.id
  await record(id, 'settled', { kind: 'settled', payload: {}, actor: 'factory' })
  await record(id, 'admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
  await record(id, 'lead_started', { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' })
  return id
}

const form = (patch: Record<string, unknown> = {}) => ({
  class: 'direction',
  whyYours: 'What the server logs is what its users can ask about.',
  question: 'Which logging library should the server use?',
  recommendation: 'pino',
  checked: 'Read the package sizes.',
  options: [
    { label: 'pino', leadsTo: 'JSON lines', reversible: true, cost: 'one dependency' },
    { label: 'winston', leadsTo: 'files', reversible: true, cost: 'heavier' },
  ],
  noAnswer: { consequence: 'The lead logs with console.' },
  ...patch,
})

const ask = async (issueId: IssueId, patch: Record<string, unknown> = {}) =>
  // held: a direction question that can be taken back is otherwise answered at once, with nothing left to answer
  askDecision(deps, { issueId, attempt: 1, form: form(patch), hold: 'this test answers it' })

/** A Decision of `repo`, answered "from now on": the word it stored, or the notice. */
async function answered(repo = 'app', patch: Record<string, unknown> = {}) {
  const asked = value(await ask(await workingIssue(repo), patch))
  if (asked.decision === null) throw new Error('expected a Decision')
  return value(
    await answerDecision(deps, {
      decisionId: asked.decision.id,
      answer: 'pino',
      note: 'Always pino.',
      fromNowOn: true,
    }),
  )
}

const stateOf = async (issueId: IssueId): Promise<string> =>
  ((await db.sql`SELECT state FROM factory.issues WHERE id = ${issueId}`) as { state: string }[])[0]?.state ?? ''

const offeredOf = async (issueId: IssueId, patch: Record<string, unknown> = {}): Promise<string[]> => {
  const asked = value(await ask(issueId, patch))
  return asked.decision === null && 'permissions' in asked ? asked.permissions.map((p) => p.id) : []
}

describe('an answer given from now on', () => {
  test('is offered to the same project and class, both of two, and to no other', async () => {
    const first = await answered()
    const second = await answered('app', { question: 'Which logger should the worker use?', under: 'none' })
    expect([String(first.permission), String(second.permission)]).toEqual(['permission_1', 'permission_2'])

    const issue = await workingIssue()
    expect(await offeredOf(issue)).toEqual(['permission_2', 'permission_1'])
    // the same ask twice stores nothing
    expect(await offeredOf(issue)).toEqual(['permission_2', 'permission_1'])
    expect(await stateOf(issue)).toBe('working')
    expect(await offeredOf(await workingIssue(), { class: 'spend' })).toEqual([])
    expect(await offeredOf(await workingIssue('other'))).toEqual([])
    expect(refusal(await ask(await workingIssue('other'), { under: 'permission_1' }))).toContain(
      'project app, not other',
    )
    expect(refusal(await ask(await workingIssue(), { class: 'spend', under: 'permission_1' }))).toContain(
      'covers the class direction',
    )
  })

  test('under it the Decision is settled at once: no wait, no page, no act of his', async () => {
    await answered()
    const window = { now: new Date('2026-12-24T00:00:00Z'), days: 7 }
    const ownerActs = async () =>
      KpiModel.parse(await readKpis(db.sql, window)).kpis.find((k) => k.key === 'owner_acts')
    const issue = await workingIssue()
    // read with the Issue filed already, so only the ask can move the figure
    const before = await ownerActs()
    const asked = value(await ask(issue, { under: 'permission_1' }))
    if (asked.decision === null) throw new Error('expected a Decision')
    expect(asked.decision).toMatchObject({ answer: 'pino', settledBy: 'permission' })
    expect(asked.decision.source).toBe('permission_1 of 2026-12-23: pino\nAlways pino.')
    expect(await stateOf(issue)).toBe('working')
    expect((await db.sql`SELECT 1 FROM factory.checkpoint_pages`) as unknown[]).toHaveLength(0)
    expect(value(await ask(issue, { under: 'permission_1' }))).toMatchObject({ result: 'replayed' })
    expect(await ownerActs()).toEqual(before)
  })

  test('with none the Decision goes its usual way and names the one that did not fit', async () => {
    await answered()
    const issue = await workingIssue()
    const asked = value(await ask(issue, { under: 'none' }))
    expect(asked).toMatchObject({ result: 'applied', say: expect.stringContaining('permission_1') })
    expect(await stateOf(issue)).toBe('waiting')
  })

  test('taken back between the two calls, it is refused by name', async () => {
    await answered()
    const issue = await workingIssue()
    expect(await offeredOf(issue)).toEqual(['permission_1'])
    value(await withdrawPermission(deps, { id: 'permission_1', by: 'owner' }))
    expect(refusal(await ask(issue, { under: 'permission_1' }))).toContain('permission_1 was taken back')
    expect(await offeredOf(await workingIssue())).toEqual([])
    expect(value(await listPermissions(deps, 'app'))).toHaveLength(1)
  })

  test('a work project takes none: the answer alone is taken', async () => {
    const result = await answered('work-repo-1')
    expect(result.decision.answer).toBe('pino')
    expect(result.permission).toBeUndefined()
    expect(result.notice).toContain('work project work-repo-1 takes no standing word')
    expect(value(await listPermissions(deps))).toEqual([])
  })
})

const HANDS = {
  summary: 'Change the battery of the bedroom switch',
  tried: 'home doctor says it is unreachable',
  need: 'hands',
  host: 'iphone',
  about: 'bedroom switch battery',
  thing: 'accessory:bedroom-switch',
}

const raise = (issueId: IssueId, patch: Record<string, unknown> = {}) =>
  raiseErrand(deps, { issueId, attempt: 1, raw: { ...HANDS, ...patch } })

/** An Errand raised from `app` and turned back with "do it yourself". */
async function doItYourself(patch: Record<string, unknown> = {}) {
  const raised = value(await raise(await workingIssue(), patch))
  return value(
    await turnBackErrand(deps, {
      errandId: raised.errand.id,
      note: 'You have the Home app too.',
      by: 'owner',
      self: true,
    }),
  )
}

describe('do it yourself', () => {
  test('its entry names the matter and his note, and no command, also once its Issue is closed', async () => {
    const issue = await workingIssue()
    const raised = value(await raise(issue))
    value(await turnBackErrand(deps, { errandId: raised.errand.id, note: 'Skip it.', by: 'owner', self: true }))
    await record(issue, 'cancelled', { kind: 'cancelled', payload: { reason: 'done with' }, actor: 'owner' })
    expect(await stateOf(issue)).toBe('closed')

    const needs = NeedsModel.parse(needsModel(await readNeeds(db.sql, clock.now()), { redact: false }))
    expect(needs.setByYou).toMatchObject([
      { title: 'Not asked again: Change the battery of the bedroom switch', summary: 'Your note in app: Skip it.' },
    ])
    expect(needs.setByYou.map((s) => [s.doThis.command, s.doThis.steps.join(' ').includes('factory ')])).toEqual([
      [null, false],
    ])
  })

  test('the title keeps what stands after a comma or a colon', async () => {
    const summary = 'On your MacBook, run: a speed test. Then close the lid.'
    const raised = value(await raise(await workingIssue(), { summary }))
    value(await turnBackErrand(deps, { errandId: raised.errand.id, note: 'Skip it.', by: 'owner', self: true }))
    const needs = NeedsModel.parse(needsModel(await readNeeds(db.sql, clock.now()), { redact: false }))
    expect(needs.setByYou.map((s) => s.title)).toEqual(['Not asked again: On your MacBook, run: a speed test'])
  })

  test('a word taken back is opened again within ten minutes, not later', async () => {
    await doItYourself()
    value(await withdrawPermission(deps, { id: 'permission_1', by: 'owner' }))
    expect(value(await restorePermission(deps, 'permission_1')).withdrawnAt).toBeNull()

    value(await withdrawPermission(deps, { id: 'permission_1', by: 'owner' }))
    clock.set(new Date('2026-12-23T11:00:00Z'))
    expect(refusal(await restorePermission(deps, 'permission_1'))).toContain('too long ago')
  })

  test('a second repo is answered with his word, and with a try the ask reaches him', async () => {
    const turned = await doItYourself()
    expect(turned.notice).toContain('permission_1')
    const issue = await workingIssue('other')
    const answer = refusal(await raise(issue))
    expect(answer).toContain('He said on 23 December: do it yourself.')
    expect(answer).toContain('--under permission_1')
    expect(await stateOf(issue)).toBe('working')

    const again = value(await raise(issue, { under: 'permission_1', tried: 'Ran home, the switch gives no answer.' }))
    expect(again.errand.reachedOwnerAt).not.toBeNull()
    expect(again.errand.exchange?.map((line) => line.words)).toEqual([
      'You have the Home app too.',
      'I tried: Ran home, the switch gives no answer.',
    ])
  })

  test('each ask it answers is counted as a use of the word', async () => {
    await doItYourself()
    refusal(await raise(await workingIssue('other')))
    const uses: unknown[] = await db.sql`SELECT permission_id FROM factory.errand_refusals WHERE rule = 'standing_word'`
    expect(uses).toEqual([{ permission_id: 'permission_1' }])
  })

  test('the next Errand of the matter turned back the same way leaves no second word', async () => {
    await doItYourself()
    const again = value(await raise(await workingIssue(), { under: 'permission_1', tried: 'Ran home.' }))
    const turned = value(
      await turnBackErrand(deps, {
        errandId: again.errand.id,
        note: 'You have the Home app too.',
        by: 'owner',
        self: true,
      }),
    )
    // it joined the older word: named in the notice, and nothing for an Undo to take back
    expect(turned.permission).toBeUndefined()
    expect(turned.notice).toContain('permission_1')
    expect(value(await listPermissions(deps))).toHaveLength(1)

    // taken back, the hold of the folded Errand ends with the word
    value(await withdrawPermission(deps, { id: 'permission_1', by: 'owner' }))
    value(await raise(await workingIssue('third')))
  })

  test('another thing in the same words passes', async () => {
    await doItYourself()
    value(await raise(await workingIssue('other'), { thing: 'accessory:kitchen-switch' }))
  })

  test('while the word stands, the hold of the turn-back still covers what the word does not match', async () => {
    await doItYourself()
    // the same words with no thing: not the word's matter, and still the need he turned back
    expect(refusal(await raise(await workingIssue(), { thing: undefined, about: undefined }))).toContain(
      'turned this same need back',
    )
  })

  test('--self on an Errand turned back already stores the word, once', async () => {
    const raised = value(await raise(await workingIssue()))
    const turn = (self: boolean) =>
      turnBackErrand(deps, { errandId: raised.errand.id, note: 'Do it.', by: 'owner', self })
    value(await turn(false))
    expect(value(await turn(true)).notice).toContain('stands from now on')
    expect(value(await turn(true)).notice).toContain('already')
    expect(value(await listPermissions(deps))).toHaveLength(1)
  })

  test('when he then does it himself the word ends, and the next ask reaches him', async () => {
    await doItYourself()
    const tried = value(await raise(await workingIssue(), { under: 'permission_1' }))
    value(await finishErrand(deps, { errandId: tried.errand.id, note: null }))
    expect(value(await listPermissions(deps))[0]?.withdrawnFiler).toBe('owner')
    // past the 48 hours a done need is not raised again, inside the 3 days of the turn-back
    clock.set(new Date('2026-12-25T11:00:00Z'))
    expect(value(await raise(await workingIssue())).result).toBe('applied')
  })

  test('a word taken back holds nothing, and one under it is refused', async () => {
    await doItYourself()
    value(await withdrawPermission(deps, { id: 'permission_1', by: 'owner' }))
    expect(refusal(await raise(await workingIssue(), { under: 'permission_1' }))).toContain('no standing word')
    expect(value(await raise(await workingIssue())).result).toBe('applied')
  })

  test('a secret takes no word', async () => {
    const turned = await doItYourself({
      need: 'secret',
      summary: 'Unlock the work 1Password with Touch ID',
      thing: 'credential:work-vault',
    })
    expect(turned.notice).toContain('takes no standing word')
    expect(value(await listPermissions(deps))).toEqual([])
  })

  test('a request of the same matter is answered with it, and with a try it is taken', async () => {
    await doItYourself()
    const request = (patch: Record<string, unknown> = {}) =>
      requestErrand(deps, {
        raw: {
          text: 'Change the battery of the bedroom switch',
          source: 'agent:other',
          need: 'hands',
          where: 'iphone',
          thing: 'accessory:bedroom-switch',
          ...patch,
        },
      })
    expect(refusal(await request())).toContain('--under permission_1')
    expect(refusal(await request({ under: 'permission_1' }))).toContain('say what you ran')
    expect(value(await request({ under: 'permission_1', tried: 'Ran home.' })).result).toBe('applied')
  })
})
