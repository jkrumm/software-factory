import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { SpoolLine } from '@software-factory/contract/spool'
import { apiErrorMemory, handleApiErrors, type ApiErrorMemory } from '../../src/app/leads-api-errors.ts'
import { recordHook } from '../../src/app/leads-hooks.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { DEFAULT_RESUME_RULES, kindOfApiError } from '../../src/domains/leads/apierror.ts'
import { leadKey } from '../../src/domains/leads/names.ts'
import { DEFAULT_STEWARD_RULES, CONTEXT_FULL_STALL, decideStall } from '../../src/domains/planning/stall.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { ok, portError } from '../../src/kernel/result.ts'
import { BASE, startWorld, type World } from './world.ts'

/* A lead whose context refills after each compact: one fresh conversation in its worktree, then the Issue waits. */
const THRASHING =
  'Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact, 3 times in a row. If it happens again, start a new session.'

let w: World
let memory: ApiErrorMemory
let seq = 0

beforeAll(async () => {
  w = await startWorld()
})
afterAll(async () => {
  await w.db.stop()
})
beforeEach(async () => {
  await w.reset()
  seq = 0
  memory = apiErrorMemory()
  w.deps.apiErrors = {
    tails: { apiError: async () => ok(null), lastWrite: async () => ok(null) },
    errands: { raise: async () => ok(undefined), open: async () => ok(new Set<string>()) },
    rules: DEFAULT_RESUME_RULES,
    detectAfterMs: Number.MAX_SAFE_INTEGER,
    probeEveryMs: Number.MAX_SAFE_INTEGER,
  } as never
})

const hook = (session: string, kind: SpoolLine['kind'], seconds: number, payload?: Record<string, unknown>) =>
  recordHook(w.deps, {
    key: `${session}:${kind}:${seq++}`,
    session,
    kind,
    at: new Date(BASE + seconds * 1000).toISOString(),
    ...(payload ? { payload } : {}),
  })

/** One conversation of the lead that ends on the error, from `from` on. */
async function thrash(session: string, from: number, claudeSessionId: string): Promise<void> {
  await hook(session, 'session_started', from, { source: 'startup', claudeSessionId })
  await hook(session, 'turn_started', from + 1)
  // it gives up right after a compaction, which Claude Code reports as a start of its own
  await hook(session, 'session_started', from + 50, { source: 'compact', claudeSessionId })
  await hook(session, 'api_error', from + 60, { error: 'invalid_request', message: THRASHING })
}

/** The tick, every 5 seconds. */
async function run(from: number, to: number): Promise<void> {
  for (let second = from; second <= to; second += 5) {
    w.clock.at_(second)
    await handleApiErrors(w.deps, memory)
  }
}

async function thrashing(): Promise<{ issue: IssueId; lead: string }> {
  const issue = await w.admitted()
  await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
  const lead = leadKey(issue, 1)
  await thrash(lead, 1, 'first')
  return { issue, lead }
}

const stateOf = async (issue: IssueId) => {
  const [row] = await w.db.sql`SELECT state, wait_reason, attempt FROM factory.issues WHERE id = ${issue}`
  return [row?.state, row?.wait_reason, row?.attempt]
}

describe('a lead whose context refills after each compact', () => {
  test('the line is its own kind, not one a continue helps', () => {
    expect(kindOfApiError({ error: 'invalid_request', text: THRASHING }).name).toBe('context')
  })

  test('gets a fresh conversation in its worktree within 10 minutes, with no idle notes and no continue before it', async () => {
    const { issue, lead } = await thrashing()
    const first = w.terminals.started[0]
    await run(65, 600)

    expect(w.terminals.started).toHaveLength(2)
    const fresh = w.terminals.started[1]
    expect(fresh?.key).toBe(lead)
    expect(fresh?.cwd).toBe(first?.cwd ?? '')
    expect(fresh?.fresh).toBe(true)
    expect(fresh?.prompt).toContain('new conversation')
    expect(fresh?.prompt).toContain(first?.prompt ?? 'no brief')
    expect(w.terminals.revived).toEqual([])
    expect(w.terminals.typed).toEqual([])
    expect(w.terminals.resumed).toEqual([])
    const notes = await w.db.sql`SELECT 1 FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'noted'`
    expect(notes).toHaveLength(0)
    expect(await stateOf(issue)).toEqual(['working', null, 1])
  })

  test('a second such end leaves the Issue waiting with the reason, and no third start', async () => {
    const { issue, lead } = await thrashing()
    await run(65, 120)
    await thrash(lead, 130, 'second')
    await run(195, 1200)

    expect(w.terminals.started).toHaveLength(2)
    expect(w.terminals.revived).toEqual([])
    expect(await stateOf(issue)).toEqual(['waiting', 'unreported', 1])
    const [row] = await w.db
      .sql`SELECT payload->>'detail' AS detail FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'stalled'`
    expect(row?.detail).toStartWith(CONTEXT_FULL_STALL)
    expect(w.terminals.terminals.get(lead)?.some((terminal) => terminal.live)).toBe(false)

    // the steward wakes an `unreported` stall, which would start a third session: not this one, note or no note
    const facts = {
      cause: 'unreported',
      detail: row?.detail,
      notes: ['a note'],
      stewardWakes: 0,
      stalledAt: new Date(0),
    }
    expect(decideStall(facts as never, w.clock.now(), DEFAULT_STEWARD_RULES).kind).toBe('wait')
  })

  test('a watching Issue whose fresh session ends the same way keeps that session, and the Issue says why', async () => {
    const { issue, lead } = await thrashing()
    await run(65, 120)
    await w.event(issue, `shipped:${issue}`, { kind: 'shipped', payload: { attempt: 1 }, actor: 'lead' })
    await thrash(lead, 130, 'second')
    await run(195, 300)
    expect(await stateOf(issue)).toEqual(['watching', null, 1])
    expect(w.terminals.terminals.get(lead)?.some((terminal) => terminal.live)).toBe(true)
    expect(w.terminals.started).toHaveLength(2)
    const notes = await w.db
      .sql`SELECT payload->>'text' AS text, payload->>'silent' AS silent FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'noted'`
    expect(notes).toHaveLength(1)
    expect(notes[0]?.text).toStartWith(CONTEXT_FULL_STALL)
    expect(notes[0]?.silent).toBe('true')
  })

  test('an end of the second session that fails is tried again before the Issue waits', async () => {
    const { issue, lead } = await thrashing()
    await run(65, 120)
    await thrash(lead, 130, 'second')
    w.terminals.quiesceError = portError('timeout', 'the core did not answer')
    await run(195, 200)
    expect(await stateOf(issue)).toEqual(['working', null, 1])
    w.terminals.quiesceError = null
    await run(205, 210)
    expect(await stateOf(issue)).toEqual(['waiting', 'unreported', 1])
    expect(w.terminals.terminals.get(lead)?.some((terminal) => terminal.live)).toBe(false)
  })

  test('a fresh start that fails is tried again and is still the one fresh conversation', async () => {
    const { issue } = await thrashing()
    w.terminals.startError = portError('timeout', 'the core did not answer')
    await run(65, 65)
    w.terminals.startError = null
    await run(70, 300)
    expect(w.terminals.started).toHaveLength(2)
    expect(await stateOf(issue)).toEqual(['working', null, 1])
  })
})
