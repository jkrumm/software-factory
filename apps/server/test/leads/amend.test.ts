import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { amendIssue, amendStewardKey } from '../../src/app/issue-amend.ts'
import { fileIn, recordIn } from '../../src/app/issues.ts'
import { noteLead } from '../../src/app/leads-note.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { createApp } from '../../src/api/app.ts'
import type { IssueApi } from '../../src/api/issues.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import { readChain } from '../../src/read/chain.ts'
import { loadNotes } from '../../src/read/issue-history.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { startWorld, type World } from './world.ts'

let w: World

beforeAll(async () => {
  w = await startWorld()
})
afterAll(async () => {
  await w.db.stop()
})
beforeEach(async () => {
  await w.reset()
})

const FILED =
  'why: the old reason\nwhat: apps/old.ts\nTests: a line of the value above, not a fact\ndecided: nothing yet'

/**
 * An Issue as `issue new` filed it before notes carried their sheet: the facts are the text of the note under the filing
 * note's key. A session's note follows, which no amend replaces.
 */
async function filedWithFacts(): Promise<IssueId> {
  const request = key('request', 'fixture')
  const filed = await w.deps.uow.run(({ work }) =>
    fileIn(work, w.deps, {
      key: request,
      event: {
        kind: 'filed',
        payload: { repo: 'example', title: 'export times out', kind: 'feature', origin: 'you' },
        actor: 'owner',
      },
    }),
  )
  if (!filed.ok) throw new Error(JSON.stringify(filed.error))
  const issue = filed.value.issue.id
  await recordNote(issue, key('request', request, 'note'), FILED)
  await recordNote(issue, key('noted', issue, 'session'), 'a session note that stays')
  await w.event(issue, 'settled', { kind: 'settled', payload: {}, actor: 'factory' })
  return issue
}

async function recordNote(issue: IssueId, noteKey: ReturnType<typeof key>, text: string) {
  const noted = await w.deps.uow.run(({ work }) =>
    recordIn(work, w.deps, {
      issueId: issue,
      key: noteKey,
      event: { kind: 'noted', payload: { text }, actor: 'owner' },
    }),
  )
  if (!noted.ok) throw new Error(JSON.stringify(noted.error))
}

const admit = (issue: IssueId) => w.event(issue, 'admitted:1', { kind: 'admitted', payload: {}, actor: 'factory' })

const start = (issue: IssueId) => {
  const effect = startEffect(issue, 1)
  if (effect.kind !== 'start_lead') throw new Error('not a start_lead')
  return startLead(w.deps, { ...effect, issueId: issue })
}

const amend = async (issue: IssueId, change: { facts?: Record<string, unknown>; set?: string[]; text?: string }) => {
  const amended = await amendIssue(w.deps, { issueId: issue, ...change, reason: 'the owner said more', actor: 'owner' })
  if (!amended.ok) throw new Error(JSON.stringify(amended.error))
  return amended.value
}

const brief = () => w.terminals.started[0]?.prompt ?? ''
/** the brief from "## This Issue" on: the standing orders name "As filed" too */
const ownPart = () => brief().slice(brief().indexOf('# This Issue'))

describe('an amend before the lead starts', () => {
  test('the brief quotes the latest facts only, dated, and keeps the other notes', async () => {
    const issue = await filedWithFacts()
    await amend(issue, { set: ['decided=take pages of 500', 'why=', 'not=the UI'] })
    await admit(issue)
    expect((await start(issue)).ok).toBe(true)

    expect(ownPart()).toContain(`## As filed, amended ${w.clock.now().toISOString()}`)
    expect(ownPart()).toContain(
      'what: apps/old.ts\nTests: a line of the value above, not a fact\ndecided: take pages of 500\nnot: the UI',
    )
    expect(ownPart()).not.toContain('the old reason')
    expect(ownPart()).not.toContain('nothing yet')
    expect(ownPart()).toContain('a session note that stays')
    expect(ownPart()).not.toContain('## From the plan steward')
  })

  test('a whole new facts object replaces every fact, and the next single key builds on it', async () => {
    const issue = await filedWithFacts()
    await amend(issue, { facts: { why: 'a new reason', acceptance: ['it works'] } })
    await amend(issue, { set: ['why=the newest reason'] })
    await admit(issue)
    await start(issue)

    expect(ownPart()).toContain('why: the newest reason\nacceptance: ["it works"]')
    expect(ownPart()).not.toContain('apps/old.ts')
    expect(ownPart()).not.toContain('a new reason')
  })

  test('an amend recorded after the admission, before the lead started, is in the brief', async () => {
    const issue = await filedWithFacts()
    await admit(issue)
    await amend(issue, { set: ['why=said while the start ran'] })
    await start(issue)

    expect(ownPart()).toContain('why: said while the start ran')
    expect(ownPart()).not.toContain('the old reason')
  })

  test('the chain reads the paths of the amended facts', async () => {
    const issue = await filedWithFacts()
    await amend(issue, { set: ['what=apps/new.ts'] })
    const chain = await readChain(w.db.sql, w.deps.clock.now(), { paths: true })
    expect(chain.nodes.find((node) => node.id === issue)?.paths).toEqual(['apps/new.ts'])
  })

  test('an amend that changes nothing is ignored; the version stays', async () => {
    const issue = await filedWithFacts()
    const before = await amend(issue, { set: ['why=changed once'] })
    const again = await amend(issue, { set: ['why=changed once'] })
    expect(again.result).toBe('ignored')
    expect(again.issue.version).toBe(before.issue.version)
  })
})

describe('two writes at once', () => {
  test('a write between the read and the record is a version conflict, so the amend loses nothing', async () => {
    const issue = await filedWithFacts()
    let raced = false
    const uow: typeof w.deps.uow = {
      ...w.deps.uow,
      run: (work) =>
        w.deps.uow.run((stores) =>
          work({
            ...stores,
            work: {
              ...stores.work,
              history: async (id) => {
                const read = await stores.work.history(id)
                if (!raced) {
                  raced = true
                  await amend(issue, { set: ['decided=said in between'] })
                }
                return read
              },
            },
          }),
        ),
    }
    const input = { issueId: issue, set: ['why=the other change'], reason: 'r', actor: 'owner' as const }
    expect(await amendIssue({ ...w.deps, uow }, input)).toMatchObject({
      ok: false,
      error: { kind: 'version_conflict' },
    })
    await amend(issue, { set: ['why=the other change'] })
    await admit(issue)
    await start(issue)
    expect(ownPart()).toContain('why: the other change')
    expect(ownPart()).toContain('decided: said in between')
  })

  test('a repeated call is one amend, whatever was amended since', async () => {
    const issue = await filedWithFacts()
    const first = { issueId: issue, set: ['why=once'], reason: 'r', actor: 'owner' as const, call: 'c1' }
    await amendIssue(w.deps, first)
    await amend(issue, { set: ['why=later'] })
    const again = await amendIssue(w.deps, first)
    expect(again.ok && again.value.result).toBe('replayed')
    await admit(issue)
    await start(issue)
    expect(ownPart()).toContain('why: later')
  })
})

describe('an amend after the lead started', () => {
  test('the lead hears the reason and each changed key in full', async () => {
    const issue = await filedWithFacts()
    await admit(issue)
    await start(issue)
    const long = `page ${'x'.repeat(6_000)} end`
    const amended = await amend(issue, { set: [`decided=${long}`, 'why='] })

    const [effect] = amended.effects
    if (effect?.kind !== 'note_lead') throw new Error('no note planned')
    expect((await noteLead(w.deps, { ...effect, issueId: issue })).ok).toBe(true)
    const typed = w.terminals.typed[0]?.text ?? ''
    expect(typed).toContain('the facts were amended: "the owner said more"')
    expect(typed).toContain(`"decided" is now "${long}"`)
    expect(typed).toContain('"why" was removed')
    expect(typed).not.toContain('apps/old.ts')
  })

  test('issue show lists it among the notes with the facts as they stand', async () => {
    const issue = await filedWithFacts()
    await amend(issue, { set: ['why=a better one'] })
    const notes = await loadNotes(w.db.sql, issue)
    expect(notes.at(-1)?.text).toStartWith('The facts were amended: the owner said more\nwhy: a better one')
  })
})

describe('the plan steward', () => {
  test("a steward fact a filing carried is the filer's: no heading says the steward wrote it", async () => {
    const issue = await filedWithFacts()
    await recordNote(
      issue,
      key('plan', 'p', 'r', 'facts', 'abc123'),
      'Plan row r changed.\nsteward: the filer wrote this',
    )
    await amend(issue, { set: ['why=new'] })
    await admit(issue)
    await start(issue)
    expect(ownPart()).toContain('steward: the filer wrote this')
    expect(ownPart()).not.toContain('## From the plan steward')
  })

  test("a later facts note that names the key makes its value the filer's again", async () => {
    const issue = await filedWithFacts()
    await amendStewardKey(w.deps, { issueId: issue, value: 'a hint', reason: 'seen' })
    await recordNote(issue, key('plan', 'p', 'r', 'facts', 'abc123'), 'Plan row r changed.\nsteward: the row says so')
    await admit(issue)
    await start(issue)
    expect(ownPart()).toContain('steward: the row says so')
    expect(ownPart()).not.toContain('## From the plan steward')
  })

  test('writes its own key only: every other key stays as filed and it shows under its own heading', async () => {
    const issue = await filedWithFacts()
    const added = await amendStewardKey(w.deps, { issueId: issue, value: 'also touches apps/b.ts', reason: 'seen' })
    expect(added.ok && added.value.event.actor).toBe('steward')
    await admit(issue)
    await start(issue)

    expect(ownPart()).toContain('## As filed\n')
    expect(ownPart()).toContain(FILED)
    expect(ownPart()).toContain('## From the plan steward')
    expect(ownPart()).toContain('also touches apps/b.ts')
    expect(ownPart()).not.toContain('steward: also touches')
  })

  test('a filer may remove its key and never write it; a whole new facts object leaves it', async () => {
    const issue = await filedWithFacts()
    await amendStewardKey(w.deps, { issueId: issue, value: 'a hint', reason: 'seen' })
    for (const change of [{ set: ['steward=mine now'] }, { facts: { steward: 'mine now' } }]) {
      const refused = await amendIssue(w.deps, { issueId: issue, ...change, reason: 'no', actor: 'owner' })
      expect(refused).toMatchObject({ ok: false, error: { kind: 'amend_refused' } })
    }
    const kept = await amend(issue, { facts: { why: 'new' } })
    expect(kept.event.payload).toMatchObject({
      changed: expect.not.arrayContaining([expect.objectContaining({ name: 'steward' })]),
    })
    const undone = await amend(issue, { set: ['steward='] })
    expect(undone.event.payload).toMatchObject({ changed: [{ name: 'steward', value: null }] })
  })
})

describe('over HTTP', () => {
  const owner = 'owner-token-0123456789'
  const agent = 'agent-token-0123456789'
  const post = (issue: IssueId, token: string, body: unknown) =>
    createApp({
      tokens: { owner, agent },
      health: { read: () => Promise.reject(new Error('unused')) },
      issues: { amend: (input: Parameters<IssueApi['amend']>[0]) => amendIssue(w.deps, input) } as IssueApi,
      log: () => {},
    }).handle(
      new Request(`http://localhost/v1/issues/${issue}/amend`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )

  test('the owner amends; a lead is refused with 403; a request that names nothing to change is 422', async () => {
    const issue = await filedWithFacts()
    const done = await post(issue, owner, { set: ['why=over http'], reason: 'r' })
    expect(done.status).toBe(200)
    expect(await done.json()).toMatchObject({ result: 'applied' })
    expect((await post(issue, agent, { set: ['why=mine'], reason: 'r' })).status).toBe(403)
    expect((await post(issue, owner, { reason: 'r' })).status).toBe(422)
    expect((await post(issue, owner, { set: ['no equals'], reason: 'r' })).status).toBe(422)
  })

  test('a closed Issue answers 409 and names the ways', async () => {
    const issue = await filedWithFacts()
    await w.event(issue, 'cancelled', { kind: 'cancelled', payload: { reason: 'dropped' }, actor: 'owner' })
    const refused = await post(issue, owner, { set: ['why=too late'], reason: 'r' })
    expect(refused.status).toBe(409)
    const { error } = (await refused.json()) as { error: string }
    expect(error).toContain(`factory issue reopen ${issue}`)
    expect(error).toContain('file a new Issue')
  })
})
