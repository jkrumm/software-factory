import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { followLeads } from '../../src/app/leads-follow.ts'
import { recordHook } from '../../src/app/leads-hooks.ts'
import { noteLead } from '../../src/app/leads-note.ts'
import { quiesceLeads } from '../../src/app/leads-quiesce.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { leadPorts } from '../../src/app/leads-tick.ts'
import type { LeadDeps } from '../../src/app/leads.ts'
import { runOutbox } from '../../src/app/outbox.ts'
import { type Effect, type EffectOf, startLead as startEffect } from '../../src/domains/work/effects.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { startWorld, type World } from './world.ts'

/** Up to four passes of the lead tick run at once: each test stops one inside a port call and lets another run past it. */

const LEAD = 'lead-1-1'
let w: World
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
  w.seatAccount = 'me'
})

const hook = (kind: 'session_started' | 'turn_started' | 'turn_ended') =>
  recordHook(w.deps, {
    key: `${LEAD}:${kind}:${seq++}`,
    session: LEAD,
    kind,
    at: w.clock.now().toISOString(),
    ...(kind === 'session_started' ? { payload: { claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' } } : {}),
  })

/** A running lead whose first turn has ended. */
async function running(): Promise<IssueId> {
  const issue = await w.admitted()
  await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
  await hook('session_started')
  await hook('turn_started')
  w.clock.advance(1_000)
  await hook('turn_ended')
  return issue
}

async function note(issue: IssueId): Promise<EffectOf<'note_lead'> & { issueId: IssueId }> {
  const noted = (await w.event(issue, 'note:1', {
    kind: 'noted',
    payload: { text: 'mind the migration' },
    actor: 'owner',
  })) as { effects: Effect[] }
  const effect = noted.effects.find((planned) => planned.kind === 'note_lead')
  if (!effect) throw new Error('no note planned')
  return { ...effect, issueId: issue }
}

const ask = (issue: IssueId) =>
  w.event(issue, 'ask', {
    kind: 'asked',
    payload: { attempt: 1, decision: { id: 'd1', summary: 'which?' } },
    actor: 'lead',
  })

/** The host restarted: the lead's terminal lives, with a shell in it. */
function shellOver(): void {
  const list = w.terminals.terminals.get(LEAD) ?? []
  w.terminals.terminals.set(
    LEAD,
    list.map((terminal) => ({ ...terminal, live: true, agent: false })),
  )
}

const quieting = (over: Partial<NonNullable<LeadDeps['quiesce']>> = {}): LeadDeps => ({
  ...w.deps,
  quiesce: {
    afterMs: 30 * 60_000,
    maxReviveTries: 3,
    slotCwds: async () => ok([]),
    processes: async () => [
      { pid: 1, ppid: 0, comm: 'launchd', session: null },
      { pid: 100, ppid: 1, comm: 'claude', session: LEAD },
    ],
    ...over,
  },
})

/** Stops the next call of a fake port after it did its work, until `release`; `reached` resolves once the call stands there. */
function stopIn(port: object, method: string) {
  const reached = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const methods = port as Record<string, (...args: unknown[]) => Promise<unknown>>
  const real = methods[method]
  if (!real) throw new Error(`no ${method} to stop in`)
  methods[method] = async (...args) => {
    // the class's own method shows again: only this one call is stopped
    delete methods[method]
    const answer = await real.apply(port, args)
    reached.resolve()
    await gate.promise
    return answer
  }
  return { reached: reached.promise, release: () => gate.resolve() }
}

/** Long enough for a pass that nothing holds to run past the one that stands still. */
const settle = () => Bun.sleep(150)

const deliveryOf = async (key: string) =>
  (await w.db.sql`SELECT sent_at, typed_at FROM factory.lead_deliveries WHERE key = ${key}`)[0]
const attemptOf = async (issue: IssueId) =>
  (await w.db.sql`SELECT dormant_at, revive_tries, account FROM factory.lead_attempts WHERE issue_id = ${issue}`)[0]

describe('a note beside a start of the same lead', () => {
  test('a note that arrives while a pass starts the lead over a shell is told to it', async () => {
    const issue = await running()
    const effect = await note(issue)
    shellOver()
    w.clock.advance(60_000)
    const start = stopIn(w.terminals, 'revive')
    const follow = followLeads(w.deps)
    await start.reached
    const told = noteLead(w.deps, effect)
    await settle()
    start.release()
    await follow
    expect((await told).ok).toBe(true)
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.typed.map((typed) => typed.text).join()).toContain('mind the migration')
  })

  test.each([false, true])(
    'a start that finds the agent running tells nothing and spends nothing: the retry tells the note (a turn between: %p)',
    async (turnBetween) => {
      const issue = await running()
      const effect = await note(issue)
      shellOver()
      const revive = w.terminals.revive.bind(w.terminals)
      w.terminals.revive = async (input) => {
        // somebody else's start came first
        await revive({ ...input, prompt: 'another start' })
        return revive(input)
      }
      try {
        expect(await noteLead(w.deps, effect)).toMatchObject({ ok: false, error: { kind: 'refused' } })
      } finally {
        delete (w.terminals as Partial<typeof w.terminals>).revive
      }
      expect(await deliveryOf(effect.key)).toBeUndefined()
      expect((await attemptOf(issue))?.revive_tries).toBe(0)

      w.clock.advance(1_000)
      if (turnBetween) await hook('turn_started')
      expect((await noteLead(w.deps, effect)).ok).toBe(true)
      expect(w.terminals.typed).toHaveLength(1)
      expect(w.terminals.typed[0]?.text).toContain('mind the migration')
    },
  )
})

describe('quiescing beside a note', () => {
  test('a dormant lead a note just woke is not ended before the wake is recorded', async () => {
    const issue = await running()
    const effect = await note(issue)
    await ask(issue)
    await w.db.sql`UPDATE factory.lead_attempts SET dormant_at = ${w.clock.now()} WHERE issue_id = ${issue}`
    w.terminals.lose(LEAD)
    const start = stopIn(w.terminals, 'revive')
    const told = noteLead(w.deps, effect)
    await start.reached
    await hook('session_started')
    await quiesceLeads(quieting())
    start.release()
    expect((await told).ok).toBe(true)
    expect(w.terminals.dormant).toEqual([])
    expect(w.claims.released).toEqual([])
    expect((await attemptOf(issue))?.dormant_at).toBeNull()
  })

  test('a wake that answered a timeout although the session came up is not ended: the retry settles it', async () => {
    const issue = await running()
    const effect = await note(issue)
    await ask(issue)
    await w.db.sql`UPDATE factory.lead_attempts SET dormant_at = ${w.clock.now()} WHERE issue_id = ${issue}`
    w.terminals.lose(LEAD)
    w.clock.advance(1_000)
    const revive = w.terminals.revive.bind(w.terminals)
    w.terminals.revive = async (input) => {
      await revive(input)
      return err(portError('timeout', 'hc terminal.run: timed out without a reply'))
    }
    try {
      expect((await noteLead(w.deps, effect)).ok).toBe(false)
    } finally {
      delete (w.terminals as Partial<typeof w.terminals>).revive
    }
    w.clock.advance(1_000)
    await hook('session_started')
    await hook('turn_started')
    await quiesceLeads(quieting())
    expect(w.terminals.dormant).toEqual([])
    expect(w.claims.released).toEqual([])
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect((await deliveryOf(effect.key))?.typed_at).not.toBeNull()
    expect((await attemptOf(issue))?.dormant_at).toBeNull()
    expect(w.terminals.terminals.get(LEAD)?.some((terminal) => terminal.live)).toBe(true)
  })

  test('a dormant lead whose session never ended, with no note on its way, is ended', async () => {
    const issue = await running()
    await ask(issue)
    await w.db.sql`UPDATE factory.lead_attempts SET dormant_at = ${w.clock.now()} WHERE issue_id = ${issue}`
    await quiesceLeads(quieting())
    expect(w.terminals.dormant).toEqual([LEAD])
  })

  test('a lead moved to another account in a Decision wait keeps the place its note took', async () => {
    const issue = await running()
    const effect = await note(issue)
    await ask(issue)
    w.seatAccount = 'other'
    const end = stopIn(w.terminals, 'quiesce')
    const told = noteLead(w.deps, effect)
    await end.reached
    await quiesceLeads(quieting())
    end.release()
    expect((await told).ok).toBe(true)
    expect(w.claims.resumed).toEqual([{ issue, attempt: 1 }])
    expect(w.claims.released).toEqual([])
    expect(w.terminals.dormant).toEqual([LEAD])
    expect(await attemptOf(issue)).toMatchObject({ dormant_at: null, account: 'other' })
  })

  test('a note typed between the look and the mark leaves the lead running', async () => {
    const issue = await running()
    const effect = await note(issue)
    await ask(issue)
    w.clock.advance(40 * 60_000)
    const deps = quieting()
    const late = quieting({
      processes: async () => {
        expect((await noteLead(w.deps, effect)).ok).toBe(true)
        return (await deps.quiesce?.processes()) ?? null
      },
    })
    expect(await quiesceLeads(late)).toBe(0)
    expect(w.terminals.typed).toHaveLength(1)
    expect(w.terminals.dormant).toEqual([])
    expect((await attemptOf(issue))?.dormant_at).toBeNull()
    // the turn it started has ended and been quiet: the lead sleeps
    await hook('turn_started')
    w.clock.advance(1_000)
    await hook('turn_ended')
    w.clock.advance(40 * 60_000)
    expect(await quiesceLeads(deps)).toBe(1)
  })

  test('a note typed before the look, its turn not reported yet, leaves the lead running', async () => {
    const issue = await running()
    const effect = await note(issue)
    await ask(issue)
    w.clock.advance(40 * 60_000)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(await quiesceLeads(quieting())).toBe(0)
    expect(w.terminals.dormant).toEqual([])
    expect((await attemptOf(issue))?.dormant_at).toBeNull()
  })
})

describe('a close beside a start', () => {
  test('finalize waits for the start it cancelled, and takes away what that made', async () => {
    const issue = await w.admitted()
    const ports = { ...leadPorts(w.deps), start_watch: async () => ok(undefined) }
    const pass = () => runOutbox({ uow: w.deps.uow, clock: w.deps.clock, ports })
    const tree = stopIn(w.worktrees, 'create')
    const starting = pass()
    await tree.reached
    await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'stop' }, actor: 'owner' })
    expect(await pass()).toEqual(ok({ ran: 0, failed: 0 }))
    tree.release()
    expect(await starting).toMatchObject({ ok: true, value: { ran: 1 } })
    expect(await pass()).toEqual(ok({ ran: 1, failed: 0 }))
    expect(w.terminals.terminals.has(LEAD)).toBe(false)
    expect(w.worktrees.removed).toMatchObject([{ branch: 'factory/1-1' }])
    expect(await pass()).toEqual(ok({ ran: 0, failed: 0 }))
  })
})
