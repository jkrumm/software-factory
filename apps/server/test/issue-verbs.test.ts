import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { answerIssue } from '../src/app/issue-answer.ts'
import { requestSheet } from '../src/app/issue-new.ts'
import { pauseAndStop } from '../src/app/issue-owner.ts'
import { noteLead } from '../src/app/leads-note.ts'
import { startLead } from '../src/app/leads-start.ts'
import { createApp } from '../src/api/app.ts'
import { apiForward } from '../src/api/console.ts'
import type { IssueApi } from '../src/api/issues.ts'
import { type Effect, startLead as startEffect } from '../src/domains/work/effects.ts'
import { err, ok, portError } from '../src/kernel/result.ts'
import { PROXIED } from '../../../tests/tailnet-proxy.ts'
import { startWorld, type World } from './leads/world.ts'
import { sheetText } from '../src/kernel/sheet.ts'
import { issueRef } from '../src/api/issue-ref.ts'
import type { DecisionRecord } from '../src/domains/checkpoints/ports.ts'
import { issueId } from '../src/kernel/ids.ts'

const open = (id: string) => ({ id }) as unknown as DecisionRecord

type Uses = Parameters<typeof answerIssue>[0]

function uses(ids: string[]): Uses & { answered: string[] } {
  const answered: string[] = []
  return {
    answered,
    decisions: async () => ok(ids.map(open)),
    answer: async (input: { decisionId: string; answer: unknown }) => {
      answered.push(`${input.decisionId}=${String(input.answer)}`)
      return ok({ decision: open(input.decisionId), issue: null })
    },
  }
}

describe('issueRef', () => {
  test('takes issue_12 and the bare 12, nothing else', () => {
    expect(issueRef('issue_12')).toBe(issueId(12))
    expect(issueRef('12')).toBe(issueId(12))
    expect(issueRef('0')).toBeNull()
    expect(issueRef('twelve')).toBeNull()
    expect(issueRef('decision_12')).toBeNull()
  })
})

describe('issue answer', () => {
  const issue = issueId(7)

  test('one open Decision is the one answered', async () => {
    const u = uses(['decision_a'])
    expect((await answerIssue(u, { issueId: issue, answer: 'yes' })).ok).toBe(true)
    expect(u.answered).toEqual(['decision_a=yes'])
  })

  test('several open and none named is ambiguous, with their ids; naming one answers it', async () => {
    const u = uses(['decision_a', 'decision_b'])
    const refused = await answerIssue(u, { issueId: issue, answer: 'yes' })
    expect(refused).toMatchObject({ ok: false, error: { kind: 'ambiguous', decisions: ['decision_a', 'decision_b'] } })
    expect(u.answered).toEqual([])
    expect((await answerIssue(u, { issueId: issue, answer: 'no', decision: 'decision_b' })).ok).toBe(true)
    expect(u.answered).toEqual(['decision_b=no'])
  })

  test('none open, and a named one that is not open, are refused', async () => {
    expect(await answerIssue(uses([]), { issueId: issue, answer: 'x' })).toMatchObject({
      ok: false,
      error: { kind: 'no_open_decision' },
    })
    expect(
      await answerIssue(uses(['decision_a']), { issueId: issue, answer: 'x', decision: 'decision_z' }),
    ).toMatchObject({
      ok: false,
      error: { kind: 'not_found' },
    })
  })
})

describe('the note an Issue filed by hand starts with', () => {
  test('the text, then the facts as name: value lines; nothing when there is neither', () => {
    expect(sheetText(requestSheet({ text: 'It loops', facts: { url: '/login', count: 3, deep: { a: 1 } } }))).toBe(
      'It loops\nurl: /login\ncount: 3\ndeep: {"a":1}',
    )
    expect(sheetText(requestSheet({}))).toBe('')
  })
})

describe('pause with now (the Stop of an agent page)', () => {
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

  async function working() {
    const issue = await w.admitted()
    await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
    return issue
  }
  const stateOf = async (issue: string) => {
    const [row] = await w.db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issue}`
    return row as { state: string; wait_reason: string | null }
  }
  const stop = (
    issue: Awaited<ReturnType<typeof working>>,
    terminals = w.terminals as Pick<World['terminals'], 'find' | 'interrupt'>,
  ) =>
    pauseAndStop({ ...w.deps, terminals }, { issueId: issue, reason: 'stopped on the page', actor: 'owner', now: true })

  test('presses the stop key once, after the pause is stored', async () => {
    const issue = await working()
    const pressed: { state: string; wait_reason: string | null }[] = []
    const answer = await stop(issue, {
      find: (key) => w.terminals.find(key),
      interrupt: async (terminal) => {
        pressed.push(await stateOf(issue))
        return w.terminals.interrupt(terminal)
      },
    })
    expect(answer).toMatchObject({ ok: true, value: { result: 'applied', stop: 'stopped' } })
    expect(pressed).toEqual([{ state: 'waiting', wait_reason: 'paused' }])
  })

  test('a terminal that goes on, or a port that fails, leaves the pause standing', async () => {
    const issue = await working()
    for (const terminal of [...w.terminals.terminals.values()].flat()) w.terminals.ignoresStop.add(terminal.address)
    expect(await stop(issue)).toMatchObject({ ok: true, value: { stop: 'still_working' } })
    const failed = await stop(issue, {
      find: (key) => w.terminals.find(key),
      interrupt: async () => err(portError('timeout', 'hc did not answer')),
    })
    expect(failed).toMatchObject({ ok: true, value: { stop: 'still_working' } })
    expect(await stateOf(issue)).toMatchObject({ state: 'waiting', wait_reason: 'paused' })
  })

  test('no terminal is said, and the pause holds', async () => {
    const issue = await working()
    w.terminals.terminals.clear()
    expect(await stop(issue)).toMatchObject({ ok: true, value: { stop: 'no_terminal' } })
    expect(await stateOf(issue)).toMatchObject({ state: 'waiting' })
  })

  test('a shipped Issue answers its reason and no key is pressed', async () => {
    const issue = await working()
    await w.event(issue, 'ship', { kind: 'shipped', payload: { attempt: 1, decided: [] }, actor: 'lead' })
    let pressed = 0
    const answer = await stop(issue, {
      find: (key) => w.terminals.find(key),
      interrupt: async (terminal) => {
        pressed++
        return w.terminals.interrupt(terminal)
      },
    })
    expect(answer).toMatchObject({ ok: true, value: { result: 'refused' } })
    expect(answer.ok && answer.value.event.detail).toContain('it shipped')
    expect(pressed).toBe(0)
  })

  test('a note he wrote before the stop is typed only when the pause ends', async () => {
    const issue = await working()
    const noted = (await w.event(issue, 'note:1', {
      kind: 'noted',
      payload: { text: 'mind it' },
      actor: 'owner',
    })) as { effects: Effect[] }
    const effect = noted.effects[0]
    if (effect?.kind !== 'note_lead') throw new Error('no note planned')
    await stop(issue)
    expect(await noteLead(w.deps, { ...effect, issueId: issue })).toMatchObject({
      ok: false,
      error: { kind: 'refused' },
    })
    expect(w.terminals.typed).toHaveLength(0)
  })
})

describe('a note from a tailnet address', () => {
  test('is the owner’s, as a message and as Go on', async () => {
    const actors: string[] = []
    const noted = async (input: { actor: string }) => {
      actors.push(input.actor)
      return err(portError('gone', 'recorded'))
    }
    const app = createApp({
      tokens: { owner: 'owner-token-0123456789', console: 'console-token-0123456789' },
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      issues: { note: noted, sessionNote: noted } as unknown as IssueApi,
    })
    const forward = apiForward({
      handle: (request) => Promise.resolve(app.handle(request)),
      origin: 'http://localhost',
      consoleToken: 'console-token-0123456789',
      ownAddresses: () => [],
    })
    const headers = { 'content-type': 'application/json', ...PROXIED }
    for (const path of ['/v1/sessions/lead-1-1/note', '/issues/1/note']) {
      await forward(new Request(`http://console.test${path}`, { method: 'POST', headers, body: '{"text":"Go on."}' }))
    }
    expect(actors).toEqual(['owner', 'owner'])
  })
})
