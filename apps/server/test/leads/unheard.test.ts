import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { noteLead } from '../../src/app/leads-note.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { resendUnheard, UNHEARD_AFTER_MS } from '../../src/app/leads-unheard.ts'
import { type EffectOf, startLead as startEffect } from '../../src/domains/work/effects.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, type World } from './world.ts'

/* The delivery to the terminal is lost: the core answers `typed`, and no turn begins. */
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

async function hook(issue: IssueId, kind: string) {
  w.clock.advance(1_000)
  await w.db.sql`
    INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES (${crypto.randomUUID()}, 'lead-1-1', ${issue}, 1, ${kind}, ${w.clock.now()}, ${w.clock.now()})`
}

/** An idle lead on a working Issue whose wake was typed and never arrived. */
async function lostWake() {
  const issue = await w.admitted()
  await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
  for (const kind of ['session_started', 'turn_started', 'turn_ended']) await hook(issue, kind)
  w.clock.advance(60_000)
  await w.event(issue, 'deferred', {
    kind: 'deferred',
    payload: { attempt: 1, until: new Date(w.clock.now().getTime() + 60_000).toISOString() },
    actor: 'lead',
  })
  const [waiting] = await w.db.sql`SELECT version FROM factory.issues WHERE id = ${issue}`
  const woken = (await w.event(issue, 'woken', {
    kind: 'woken',
    payload: { since: Number(waiting?.version), detail: 'the time came' },
    actor: 'factory',
  })) as { effects: EffectOf<'note_lead'>[] }
  const effect = woken.effects.find((e) => e.kind === 'note_lead')
  if (!effect) throw new Error('no note planned')
  expect((await noteLead(w.deps, { ...effect, issueId: issue })).ok).toBe(true)
  return issue
}

const pass = async () => {
  w.clock.advance(UNHEARD_AFTER_MS)
  await resendUnheard(w.deps)
}
const state = async (issue: IssueId) => {
  const [row] = await w.db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issue}`
  return [row?.state, row?.wait_reason]
}

test('a lost wake is typed again, and the turn it brings ends the resending', async () => {
  const issue = await lostWake()
  await resendUnheard(w.deps)
  expect(w.terminals.typed).toHaveLength(1)
  await pass()
  expect(w.terminals.typed).toHaveLength(2)
  expect(w.terminals.typed[1]?.text).toContain('the time came')
  await hook(issue, 'turn_started')
  await hook(issue, 'turn_ended')
  await pass()
  expect(w.terminals.typed).toHaveLength(2)
  expect(await state(issue)).toEqual(['working', null])
})

test('a wake that never brings a turn stalls the Issue and ends the session for a new start', async () => {
  const issue = await lostWake()
  await pass()
  await pass()
  expect(w.terminals.typed).toHaveLength(3)
  expect(await state(issue)).toEqual(['working', null])
  await pass()
  expect(await state(issue)).toEqual(['waiting', 'unreported'])
  expect(w.terminals.dormant).toEqual(['lead-1-1'])
  expect(w.terminals.typed).toHaveLength(3)
})

test('a resend the terminal refuses as busy is tried again and not counted', async () => {
  const issue = await lostWake()
  w.terminals.typeAnswers = [ok('busy'), ok('busy'), ok('busy')]
  await pass()
  await pass()
  await pass()
  expect(await state(issue)).toEqual(['working', null])
  await pass()
  await pass()
  await pass()
  expect(await state(issue)).toEqual(['waiting', 'unreported'])
})

test('a note typed into a turn that then ended was taken', async () => {
  const issue = await lostWake()
  await hook(issue, 'turn_ended')
  await pass()
  expect(w.terminals.typed).toHaveLength(1)
})

test('a session started since is not typed the old news again', async () => {
  const issue = await lostWake()
  await hook(issue, 'session_started')
  await pass()
  expect(w.terminals.typed).toHaveLength(1)
})
