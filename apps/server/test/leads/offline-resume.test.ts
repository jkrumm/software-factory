import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { SpoolLine } from '@software-factory/contract/spool'
import { apiErrorMemory, handleApiErrors, type ApiErrorMemory } from '../../src/app/leads-api-errors.ts'
import { recordHook } from '../../src/app/leads-hooks.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { DEFAULT_RESUME_RULES } from '../../src/domains/leads/apierror.ts'
import { leadKey } from '../../src/domains/leads/names.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { sentenceOf } from '../../src/read/sessions.ts'
import { BASE, startWorld, type World } from './world.ts'

/**
 * 2026-12-16: the home line was down for seven minutes; six leads and an owner's plan session ended a turn on "Can't reach the
 * API server (ENOTFOUND)" and sat there fourteen minutes after it was back, because the `continue`s typed at 1.5 to 6 minutes
 * never started a turn and still counted as resumes. These runs the same pass against real tables, the line a function of the
 * clock, and the terminals as the day showed them.
 */
let w: World
let memory: ApiErrorMemory

beforeAll(async () => {
  w = await startWorld()
})
afterAll(async () => {
  await w.db.stop()
})

const OFFLINE = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
const LEADS = 6
/** the line goes at 0 and is back at 8 minutes; the leads' last turn failed a minute in */
const BACK = 8 * 60
const FAILED = 60
let seq = 0
/** the line as linewatch would say it; null: linewatch itself is not answering */
let line: (seconds: number) => boolean | null

const fact = (
  session: string,
  kind: SpoolLine['kind'],
  seconds: number,
  payload?: Record<string, unknown>,
): SpoolLine => ({
  key: `${session}:${kind}:${seq++}`,
  session,
  kind,
  at: new Date(BASE + seconds * 1000).toISOString(),
  ...(payload ? { payload } : {}),
})
const secondsNow = (): number => (w.clock.now().getTime() - BASE) / 1000

/** What a terminal does with a typed `continue`: `taken` starts a turn (the lead's own hook), and that turn fails again while the line is down. */
let behave: (session: string, seconds: number) => 'taken' | 'lost'
const typedAt = new Map<string, number[]>()
const planTyped: number[] = []
/** whether a plan session's continue starts its turn, which clears its error screen */
let planTakes = true
/** what the plan send answers instead of typing, once; null: it types */
let planFails: ReturnType<typeof portError> | null = null

beforeEach(async () => {
  await w.reset()
  seq = 0
  typedAt.clear()
  planTyped.length = 0
  planTakes = true
  planFails = null
  memory = apiErrorMemory()
  line = (seconds) => seconds >= BACK
  behave = () => 'taken'
  w.terminals.planErrored = []
  w.deps.apiErrors = {
    tails: { apiError: async () => ok(null), lastWrite: async () => ok(null) },
    errands: { raise: async () => ok(undefined), open: async () => ok(new Set<string>()) },
    rules: DEFAULT_RESUME_RULES,
    detectAfterMs: Number.MAX_SAFE_INTEGER,
    probeEveryMs: Number.MAX_SAFE_INTEGER,
    online: async () => line(secondsNow()),
  } as never
  w.terminals.resume = async (input) => {
    const session = [...w.terminals.terminals].find(([, list]) => list.some((t) => t.address === input.terminal))?.[0]
    if (!session) throw new Error('no terminal')
    const seconds = secondsNow()
    typedAt.set(session, [...(typedAt.get(session) ?? []), seconds])
    if (behave(session, seconds) === 'taken') {
      await recordHook(w.deps, fact(session, 'turn_started', seconds + 0.1))
      // the resumed turn meets the same missing line when there is none
      if (line(seconds) === false)
        await recordHook(w.deps, fact(session, 'api_error', seconds + 2, { error: 'server_error', message: OFFLINE }))
    }
    return ok('continued' as const)
  }
  w.terminals.resumePlan = async (input) => {
    planTyped.push(secondsNow())
    expect(input.text).toStartWith('continue')
    if (planFails) return err(planFails)
    if (planTakes) w.terminals.planErrored = []
    return ok('continued' as const)
  }
})

/** The leads running, each in the turn it was in when the line went. */
async function failedLeads(): Promise<string[]> {
  const sessions: string[] = []
  for (let n = 0; n < LEADS; n++) {
    const issue = await w.admitted()
    await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
    const session = leadKey(issue, 1)
    sessions.push(session)
    await recordHook(w.deps, fact(session, 'session_started', 1, { source: 'startup', claudeSessionId: `c${n}` }))
    await recordHook(w.deps, fact(session, 'turn_started', 2))
    // within a few seconds of each other, as the six of that day failed
    await recordHook(w.deps, fact(session, 'api_error', FAILED + n * 3, { error: 'server_error', message: OFFLINE }))
  }
  return sessions
}

/** The tick, every 5 seconds, from `from` to `to`. */
async function run(from: number, to: number): Promise<void> {
  for (let second = from; second <= to; second += 5) {
    w.clock.at_(second)
    await handleApiErrors(w.deps, memory)
  }
}

describe('the line is down eight minutes, then back', () => {
  test('nothing is typed while it is down; every lead and the plan session get a continue within two minutes of its return', async () => {
    const sessions = await failedLeads()
    w.terminals.planErrored = ['plan-rollhook']
    await run(FAILED, BACK - 1)
    expect([...typedAt.keys()]).toEqual([])
    expect(planTyped).toEqual([])

    await run(BACK, BACK + 120)
    for (const session of sessions) {
      const [first] = typedAt.get(session) ?? []
      expect(first, session).toBeDefined()
      expect(first ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(BACK + 120)
      // one continue is enough: it started a turn that ended the incident's waiting
      expect(typedAt.get(session)).toHaveLength(1)
    }
    expect(planTyped).toHaveLength(1)
    expect(planTyped[0] ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(BACK + 120)
  })

  test('a plan send that was refused spends nothing and is tried again; one that may have typed counts', async () => {
    await failedLeads()
    w.terminals.planErrored = ['plan-rollhook']
    planFails = portError('refused', 'the core refused the send')
    await run(FAILED, BACK + 30)
    // refused on every pass: nothing typed, nothing counted, so the pass after it still tries
    const refused = planTyped.length
    expect(refused).toBeGreaterThan(1)
    planFails = portError('timeout', 'uncertain: the send timed out')
    planTakes = false
    await run(BACK + 35, BACK + 400)
    // may have typed: counted, so the cap of two and the minute between hold
    expect(planTyped.length - refused).toBe(2)
  })

  test('two passes at once type one continue into a plan session', async () => {
    await failedLeads()
    w.terminals.planErrored = ['plan-rollhook']
    planTakes = false
    await run(FAILED, BACK - 1)
    const send = w.terminals.resumePlan.bind(w.terminals)
    w.terminals.resumePlan = async (input) => {
      const sent = await send(input)
      await Bun.sleep(150)
      return sent
    }
    w.clock.at_(BACK)
    await Promise.all([handleApiErrors(w.deps, memory), handleApiErrors(w.deps, memory)])
    expect(planTyped).toHaveLength(1)
  })

  test('a plan session still on its error screen is sent one more continue a minute on, and no third', async () => {
    await failedLeads()
    planTakes = false
    w.terminals.planErrored = ['plan-rollhook']
    await run(FAILED, BACK + 600)
    expect(planTyped).toHaveLength(2)
    expect((planTyped[1] ?? 0) - (planTyped[0] ?? 0)).toBeGreaterThanOrEqual(60)
  })

  test('a continue that did not land is typed again within a minute, and it is no resume of the five', async () => {
    const [session] = await failedLeads()
    // two typed continues that never start a turn, then one that does; the other leads' take theirs
    let attempts = 0
    behave = (typedInto) => (typedInto === session && attempts++ < 2 ? 'lost' : 'taken')
    await run(FAILED, BACK + 120)
    const times = typedAt.get(session ?? '') ?? []
    expect(times).toHaveLength(3)
    const [first = 0, second = 0, third = 0] = times
    expect(second - first).toBeLessThanOrEqual(60)
    expect(third - second).toBeLessThanOrEqual(60)
    const rows = await w.db
      .sql`SELECT text FROM factory.lead_deliveries WHERE kind = 'resume' AND key LIKE ${`resume:${session}:%`} ORDER BY claimed_at`
    expect(rows.map((row: { text: string }) => /resume (\d) of 5/.exec(row.text)?.[1])).toEqual(['1', '1', '1'])
  })

  test('a continue the core refused typed nothing: its claim is given back and the next one is still the first', async () => {
    const [session] = await failedLeads()
    let refused = 0
    const send = w.terminals.resume.bind(w.terminals)
    w.terminals.resume = async (input) => {
      if (refused++ < LEADS * 2) return err(portError('refused', 'the core refused; nothing was typed'))
      return send(input)
    }
    await run(FAILED, BACK + 120)
    const rows = await w.db
      .sql`SELECT text FROM factory.lead_deliveries WHERE kind = 'resume' AND key LIKE ${`resume:${session}:%`} ORDER BY claimed_at`
    expect(rows.map((row: { text: string }) => /resume (\d) of 5/.exec(row.text)?.[1])).toEqual(['1'])
    expect(typedAt.get(session ?? '')).toHaveLength(1)
  })

  test('linewatch not answering: the continues go on the clock, spend nothing while the line is down, and one lands soon after it is back', async () => {
    line = () => null
    const sessions = await failedLeads()
    // the line is back at BACK; a continue before that meets no line and fails again
    const failsUntilBack = (seconds: number) => seconds < BACK
    w.terminals.resume = async (input) => {
      const session =
        [...w.terminals.terminals].find(([, list]) => list.some((t) => t.address === input.terminal))?.[0] ?? ''
      const seconds = secondsNow()
      typedAt.set(session, [...(typedAt.get(session) ?? []), seconds])
      await recordHook(w.deps, fact(session, 'turn_started', seconds + 0.1))
      if (failsUntilBack(seconds)) {
        await recordHook(w.deps, fact(session, 'api_error', seconds + 2, { error: 'server_error', message: OFFLINE }))
      }
      return ok('continued' as const)
    }
    await run(FAILED, BACK + 120)
    for (const session of sessions) {
      const times = typedAt.get(session) ?? []
      // none of the ones sent into the dead line used up the backoff: after the return one more is not delayed 10 minutes
      expect(times.at(-1) ?? 0, session).toBeGreaterThanOrEqual(BACK)
      expect(times.at(-1) ?? Number.POSITIVE_INFINITY, session).toBeLessThanOrEqual(BACK + 120)
    }
  })
})

describe('what the card says of a lead stopped on the lost line', () => {
  test('it is not idle with its turn done', async () => {
    const [session] = await failedLeads()
    const facts = await w.db
      .sql`SELECT key, kind, at, seq, payload FROM factory.lead_hook_events WHERE session = ${session} ORDER BY seq`
    const view = deriveSession(
      facts.map((row: { key: string; kind: never; at: Date; seq: number; payload: Record<string, unknown> }) => ({
        key: row.key,
        kind: row.kind,
        at: row.at,
        seq: row.seq,
        payload: row.payload,
      })),
    )
    expect(view.state).toBe('idle')
    const sentence = sentenceOf('idle', view)
    expect(sentence).not.toBe('Idle: its turn is done.')
    expect(sentence).toContain('API error')
    expect(sentence).toContain('once the line is back')
    // a lead that really finished keeps its sentence
    expect(sentenceOf('idle', deriveSession([]))).toBe('Idle: its turn is done.')
  })
})
