import { dayWords } from '@software-factory/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import type { SpoolLine } from '@software-factory/contract/spool'
import { followLeads, NAME_TABS_BUDGET_MS } from '../../src/app/leads-follow.ts'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spoolFileName } from '@software-factory/contract/spool'
import { SpoolReplayer } from '../../src/adapters/leads/spool.ts'
import { recordHook, replayLines, stopCheck } from '../../src/app/leads-hooks.ts'
import { noteLead } from '../../src/app/leads-note.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { type Effect, startLead as startEffect } from '../../src/domains/work/effects.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { BASE, startWorld, type World } from './world.ts'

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

async function running(): Promise<IssueId> {
  const issue = await w.admitted()
  const e = startEffect(issue, 1)
  await startLead(w.deps, { ...e, issueId: issue } as never)
  return issue
}

let n = 0
const line = (
  kind: SpoolLine['kind'],
  secondsAfter = 0,
  payload?: Record<string, unknown>,
  session = 'lead-1-1',
): SpoolLine => ({
  key: `${session}:${kind}:${n++}`,
  session,
  kind,
  at: new Date(BASE + secondsAfter * 1000).toISOString(),
  ...(payload ? { payload } : {}),
})

const issueRow = async (issue: IssueId) => {
  const [row] = await w.db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issue}`
  return row
}

describe('hook events', () => {
  test('a spool with a poison line between two good ones stores both and moves on', async () => {
    await running()
    const dir = mkdtempSync('/tmp/factory-poison-')
    try {
      const file = join(dir, spoolFileName('lead-1-1'))
      const put = (l: SpoolLine) => appendFileSync(file, `${JSON.stringify(l)}\n`)
      put(line('session_started', 1))
      put(line('api_error', 2, { message: 'bad\0nul' }))
      put(line('turn_started', 3, { message: 'bad\uD83D' }))
      put(line('turn_ended', 4))
      const replayer = new SpoolReplayer({
        dir,
        now: () => new Date(),
        sink: async (lines) => {
          await replayLines(w.deps, lines)
        },
      })
      expect(await replayer.replay()).toMatchObject({ lines: 2, rejected: 2 })
      const [count] = await w.db.sql`SELECT count(*)::int AS n FROM factory.lead_hook_events`
      expect(count?.n).toBe(2)
      expect(await replayer.replay()).toMatchObject({ lines: 0, rejected: 0 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a line is stored once; the same key again, or a session that is no lead, stores nothing', async () => {
    await running()
    const first = line('session_started', 1)
    expect(await recordHook(w.deps, first)).toEqual({ ok: true, value: { recorded: true, reacted: null } })
    expect(await recordHook(w.deps, first)).toEqual({ ok: true, value: { recorded: false, reacted: null } })
    expect(await recordHook(w.deps, line('turn_started', 1, undefined, 'rd-agent'))).toEqual({
      ok: true,
      value: { recorded: false, reacted: null },
    })
    const [count] = await w.db.sql`SELECT count(*)::int AS n FROM factory.lead_hook_events`
    expect(count?.n).toBe(1)
  })

  test('a stored row of a removed kind stays and is left out when the session is read', async () => {
    await running()
    await recordHook(w.deps, line('session_started', 1))
    await recordHook(w.deps, line('turn_started', 2))
    await w.db.sql`UPDATE factory.lead_hook_events SET kind = 'prompt_idle' WHERE kind = 'turn_started'`
    const facts = await w.deps.uow.run(async ({ leads }) => ok(await leads.hookFacts('lead-1-1')))
    expect(facts.ok && facts.value.map((fact) => fact.kind)).toEqual(['session_started'])
    const [count] = await w.db.sql`SELECT count(*)::int AS n FROM factory.lead_hook_events`
    expect(count?.n).toBe(2)
  })

  test("the factory's own findings are never a session's to report", async () => {
    await running()
    expect((await recordHook(w.deps, line('pane_gone', 1))).ok).toBe(true)
    const [count] = await w.db.sql`SELECT count(*)::int AS n FROM factory.lead_hook_events`
    expect(count?.n).toBe(0)
  })

  test('a spool line of a kind the server does not know is skipped, not stored', async () => {
    await running()
    const odd = { ...line('turn_started', 1), kind: 'something_new' } as unknown as SpoolLine
    expect(await recordHook(w.deps, odd)).toEqual({ ok: true, value: { recorded: false, reacted: null } })
    const [count] = await w.db.sql`SELECT count(*)::int AS n FROM factory.lead_hook_events`
    expect(count?.n).toBe(0)
  })

  test('a limit stop of a working lead is a wall stall, once, with the window capacity knows', async () => {
    const issue = await running()
    w.windowReset = new Date('2026-11-07T15:00:00Z')
    const stop = line('limit_stop', 1)
    expect(await recordHook(w.deps, stop)).toEqual({ ok: true, value: { recorded: true, reacted: 'stalled' } })
    expect(await recordHook(w.deps, stop)).toEqual({ ok: true, value: { recorded: false, reacted: null } })
    expect(await issueRow(issue)).toEqual({ state: 'waiting', wait_reason: 'wall' })
    const [event] = await w.db
      .sql`SELECT payload->>'detail' AS detail FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'stalled'`
    expect(event?.detail).toContain(`${dayWords('2026-11-07')}, 15:00`)
  })

  test('a limit stop marks its account limit-hit, and the stall waits for that reset', async () => {
    const issue = await running()
    w.hitUntil = new Date('2026-11-08T16:00:00Z')
    expect(await recordHook(w.deps, line('limit_stop', 1))).toEqual({
      ok: true,
      value: { recorded: true, reacted: 'stalled' },
    })
    expect(w.hits).toHaveLength(1)
    const [event] = await w.db
      .sql`SELECT payload->>'detail' AS detail FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'stalled'`
    expect(event?.detail).toContain(`${dayWords('2026-11-08')}, 16:00`)
  })

  test('a turn that starts ends a wall or an unreported stall; one replayed from before the stall does not', async () => {
    const issue = await running()
    w.clock.at_(5)
    await recordHook(w.deps, line('limit_stop', 5))
    // a line from before the stall, delivered late by the spool replay
    w.clock.at_(60)
    const old = line('turn_started', -30)
    expect(await recordHook(w.deps, old)).toEqual({ ok: true, value: { recorded: true, reacted: null } })
    expect(await issueRow(issue)).toEqual({ state: 'waiting', wait_reason: 'wall' })

    expect(await recordHook(w.deps, line('turn_started', 120))).toEqual({
      ok: true,
      value: { recorded: true, reacted: 'woken' },
    })
    expect(await issueRow(issue)).toEqual({ state: 'working', wait_reason: null })
  })

  test('a turn while the Issue works, or waits for a person, moves nothing', async () => {
    const issue = await running()
    expect(await recordHook(w.deps, line('turn_started', 1))).toEqual({
      ok: true,
      value: { recorded: true, reacted: null },
    })
    await w.event(issue, 'ask', {
      kind: 'asked',
      payload: { attempt: 1, decision: { id: 'd1', summary: 'which database?' } },
      actor: 'lead',
    })
    await recordHook(w.deps, line('turn_started', 2))
    expect(await issueRow(issue)).toEqual({ state: 'waiting', wait_reason: 'decision' })
  })
})

describe('starting over shells', () => {
  /** `count` leads over shells, and a start that waits until the test lets its round go. */
  async function shells(count: number, fails: number[] = []) {
    for (let i = 0; i < count; i++) await running()
    for (const [name, terminals] of w.terminals.terminals) {
      w.terminals.terminals.set(
        name,
        terminals.map((t) => ({ ...t, agent: false })),
      )
      await recordHook(w.deps, line('session_started', 1, { claudeSessionId: `c-${name}` }, name))
    }
    w.clock.advance(60_000)
    const parked: (() => void)[] = []
    const started: string[] = []
    const rounds: number[] = []
    let open = 0
    let most = 0
    const revive = w.terminals.revive.bind(w.terminals)
    const deps = {
      ...w.deps,
      terminals: Object.assign(Object.create(w.terminals) as World['terminals'], {
        revive: async (input: Parameters<typeof revive>[0]) => {
          const nth = started.push(input.key)
          most = Math.max(most, ++open)
          await new Promise<void>((go) => parked.push(go))
          open--
          return fails.includes(nth) ? err(portError('timeout', 'no proof')) : revive(input)
        },
      }),
    }
    /** lets one round go after another until the passes are done; `between` runs while a round is parked */
    const drain = async (passes: Promise<unknown>[], between = () => {}) => {
      const state = { done: false }
      const all = Promise.all(passes).finally(() => {
        state.done = true
      })
      // awaited below: a pass that rejects is no unhandled rejection meanwhile
      all.catch(() => {})
      while (!state.done) {
        // A round is full at three, or is what is left once no further start arrives.
        for (let waited = 0; parked.length < 3 && waited < 100 && !state.done; waited++) await Bun.sleep(5)
        if (parked.length === 0) continue
        rounds.push(parked.length)
        between()
        for (const go of parked.splice(0)) go()
      }
      await all
    }
    return { deps, drain, started, rounds, most: () => most }
  }

  test('seven leads start in three rounds of at most three, and none twice with two passes running', async () => {
    const t = await shells(7)
    await t.drain([followLeads(t.deps), followLeads(t.deps)])
    expect(t.rounds).toEqual([3, 3, 1])
    expect(t.most()).toBe(3)
    expect(t.started).toHaveLength(7)
    expect(new Set(t.started).size).toBe(7)
  })

  test('a start that fails leaves the others started and counts for its own lead only', async () => {
    const t = await shells(4, [2])
    await t.drain([followLeads(t.deps)])
    expect(w.terminals.revived).toHaveLength(3)
    const rows = await w.db.sql`SELECT revive_tries FROM factory.lead_attempts ORDER BY revive_tries`
    expect(rows.map((row: { revive_tries: number }) => row.revive_tries)).toEqual([0, 0, 0, 1])
  })

  test('a start that throws ends the pass only after every other lead had its turn', async () => {
    const t = await shells(4)
    const inner = t.deps.terminals.revive
    let nth = 0
    t.deps.terminals.revive = async (input) => {
      if (++nth === 1) throw new Error('boom')
      return inner(input)
    }
    const pass = followLeads(t.deps)
    pass.catch(() => {})
    await expect(t.drain([pass])).rejects.toThrow('boom')
    expect(w.terminals.revived).toHaveLength(3)
  })

  test('once the pass has no time left, a freed place starts nothing', async () => {
    const t = await shells(5)
    await t.drain([followLeads(t.deps)], () => w.clock.advance(60_000))
    expect(t.started).toHaveLength(3)
  })

  test('an aborted pass starts nothing more', async () => {
    const t = await shells(5)
    const stop = new AbortController()
    await t.drain([followLeads(t.deps, stop.signal)], () => stop.abort())
    expect(t.started).toHaveLength(3)
  })

  test('a lead whose agent is back by the time its place is free is left alone', async () => {
    const t = await shells(4)
    await t.drain([followLeads(t.deps)], () => {
      const last = [...w.terminals.terminals.keys()].at(-1) ?? ''
      w.terminals.terminals.set(
        last,
        (w.terminals.terminals.get(last) ?? []).map((terminal) => ({ ...terminal, agent: true })),
      )
    })
    expect(t.started).toHaveLength(3)
  })
})

describe('stop-check', () => {
  const stop = (stopHookActive = false, backgroundTasks = false) =>
    stopCheck(w.deps, 'lead-1-1', { stopHookActive, backgroundTasks })

  test("a note typed into the lead makes the turn it starts the factory's: sent back when nothing is reported", async () => {
    const issue = await running()
    await recordHook(w.deps, line('session_started', 0))
    await recordHook(w.deps, line('turn_started', 1))
    // turn 1 ends reported: a deferral
    w.clock.at_(2)
    await w.event(issue, 'defer', {
      kind: 'deferred',
      payload: { attempt: 1, until: new Date(BASE + 3_600_000).toISOString() },
      actor: 'lead',
    })
    expect(await stop()).toEqual({ ok: true, value: { sendBack: false, message: null } })
    w.clock.at_(3)
    await w.event(issue, 'woken', { kind: 'woken', payload: { since: 5, detail: 'timer' }, actor: 'factory' })

    // a second turn the owner started by typing: let through
    await recordHook(w.deps, line('turn_started', 10))
    expect(await stop()).toEqual({ ok: true, value: { sendBack: false, message: null } })

    // a third turn that follows a note the factory typed: the factory's, so sent back
    await w.db.sql`
      INSERT INTO factory.lead_deliveries (key, issue_id, attempt, kind, text, claimed_at, typed_at)
      VALUES ('note_lead:x', ${issue}, 1, 'note', 'n', ${new Date(BASE + 15_000)}, ${new Date(BASE + 15_000)})`
    w.clock.at_(16)
    await recordHook(w.deps, line('turn_started', 16))
    const sent = await stop()
    expect(sent.ok && sent.value.sendBack).toBe(true)
    expect(sent.ok && sent.value.message).toContain('you stopped with nothing reported')
  })

  test('no lead, no session of the Issue, or background work: nothing is said', async () => {
    await running()
    expect(await stopCheck(w.deps, 'rd-agent', { stopHookActive: false, backgroundTasks: false })).toEqual({
      ok: true,
      value: { sendBack: false, message: null },
    })
    await recordHook(w.deps, line('turn_started', 1))
    expect(await stop(false, true)).toEqual({ ok: true, value: { sendBack: false, message: null } })
  })
})

describe('following the leads', () => {
  test('a lead whose terminal runs is left alone; one lost past the grace is gone, once', async () => {
    const issue = await running()
    expect(await followLeads(w.deps)).toBe(0)

    w.terminals.lose('lead-1-1')
    expect(await followLeads(w.deps)).toBe(1)
    expect(await followLeads(w.deps)).toBe(0)
    expect(await issueRow(issue)).toEqual({ state: 'queued', wait_reason: null })
    const [fact] = await w.db.sql`SELECT kind FROM factory.lead_hook_events WHERE session = 'lead-1-1'`
    expect(fact?.kind).toBe('pane_gone')
  })

  test('a lead lost while its Issue waited is replaced once the wait has ended', async () => {
    const issue = await running()
    // the loss a waiting Issue ignores: the attempt is gone, the Issue's events do not say so
    await w.db.sql`UPDATE factory.lead_attempts SET gone_at = ${w.clock.now()} WHERE issue_id = ${issue}`

    expect(await followLeads(w.deps)).toBe(1)
    expect(await followLeads(w.deps)).toBe(0)
    expect(await issueRow(issue)).toEqual({ state: 'queued', wait_reason: null })
  })

  test('a shell over a lead on a spent account starts the session again on the open one, told why', async () => {
    w.seatAccount = 'me'
    await running()
    await recordHook(w.deps, line('session_started', 1, { claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' }))
    const found = await w.terminals.find('lead-1-1')
    const terminal = found.ok ? found.value[0] : undefined
    if (!terminal) throw new Error('the lead has no terminal')
    w.terminals.terminals.set('lead-1-1', [{ ...terminal, agent: false }])
    w.spentMovesTo = 'other'
    w.clock.advance(60_000)
    expect(await followLeads(w.deps)).toBe(0)
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]).toMatchObject({ account: 'other', session: 'c-1' })
    expect(w.terminals.revived[0]?.prompt).toContain(
      'account me is out until its window resets: the lead continues on account other',
    )
  })

  /** A lead on account `me` whose terminal runs a shell, its account spent and `other` open. */
  async function shellOnSpentAccount() {
    w.seatAccount = 'me'
    const issue = await running()
    await recordHook(w.deps, line('session_started', 1, { claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' }))
    const found = await w.terminals.find('lead-1-1')
    const terminal = found.ok ? found.value[0] : undefined
    if (!terminal) throw new Error('the lead has no terminal')
    w.terminals.terminals.set('lead-1-1', [{ ...terminal, agent: false }])
    w.spentMovesTo = 'other'
    w.windowSpent = true
    w.clock.advance(60_000)
    return { issue, terminal }
  }

  const accountOnRow = async (issue: string) =>
    (await w.db.sql`SELECT account FROM factory.lead_attempts WHERE issue_id = ${issue}`)[0]?.account

  test('a shell restart on a moved seat that timed out yet brought the session up is on the new account', async () => {
    const { issue, terminal } = await shellOnSpentAccount()
    const revive = spyOn(w.terminals, 'revive').mockImplementationOnce(async () => {
      w.terminals.terminals.set('lead-1-1', [{ ...terminal, agent: true }])
      return err(portError('timeout', 'hc timed out'))
    })
    await followLeads(w.deps)
    revive.mockRestore()
    expect(await accountOnRow(issue)).toBe('other')
  })

  test('a shell restart on a moved seat that timed out says the lead moved when it is tried again', async () => {
    const { issue } = await shellOnSpentAccount()
    w.terminals.reviveError = portError('timeout', 'hc timed out')
    await followLeads(w.deps)
    w.terminals.reviveError = null
    await followLeads(w.deps)
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]).toMatchObject({ account: 'other' })
    expect(w.terminals.revived[0]?.prompt).toContain(
      'account me is out until its window resets: the lead continues on account other',
    )
    expect(await accountOnRow(issue)).toBe('other')
  })

  test('a note after a shell restart on a moved seat timed out still says the lead moved', async () => {
    const { issue } = await shellOnSpentAccount()
    w.terminals.reviveError = portError('timeout', 'hc timed out')
    await followLeads(w.deps)
    w.terminals.reviveError = null
    const noted = (await w.event(issue, 'note:1', {
      kind: 'noted',
      payload: { text: 'and the index' },
      actor: 'owner',
    })) as { effects: Effect[] }
    const note = noted.effects.find((e) => e.kind === 'note_lead')
    if (!note) throw new Error('no effect planned')
    expect((await noteLead(w.deps, { ...note, issueId: issue })).ok).toBe(true)
    expect(w.terminals.revived.at(-1)?.prompt).toContain('continues on account other')
    expect(await accountOnRow(issue)).toBe('other')
  })

  test('a shell over a lead a quiet window holds is left as it is', async () => {
    await running()
    await recordHook(w.deps, line('session_started', 1, { claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' }))
    const found = await w.terminals.find('lead-1-1')
    const terminal = found.ok ? found.value[0] : undefined
    if (!terminal) throw new Error('the lead has no terminal')
    w.terminals.terminals.set('lead-1-1', [{ ...terminal, agent: false }])
    w.clock.advance(60_000)
    w.claims.quiet = async () => true
    expect(await followLeads(w.deps)).toBe(0)
    delete w.claims.quiet
    expect(w.terminals.revived).toHaveLength(0)
  })

  test('a lead that started on a row naming a program resumes on that program, whatever the table says later', async () => {
    w.seatAccount = 'me'
    const issue = await w.admitted([], { tier: 'open', effort: 'high', role: 'stub' })
    await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
    await recordHook(w.deps, line('session_started', 1, { claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' }))
    const found = await w.terminals.find('lead-1-1')
    const terminal = found.ok ? found.value[0] : undefined
    if (!terminal) throw new Error('the lead has no terminal')
    w.terminals.terminals.set('lead-1-1', [{ ...terminal, agent: false }])
    w.spentMovesTo = 'other'
    // the table lost the row after the start
    w.stubGone = true
    w.clock.advance(60_000)
    await followLeads(w.deps)
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]).toMatchObject({ tier: 'open', program: 'stub', session: 'c-1' })
  })

  test('within the grace a missing terminal is not yet gone; a core that does not answer says nothing', async () => {
    const issue = await running()
    const graced = { ...w.deps, graceMs: 120_000 }
    w.terminals.lose('lead-1-1')
    expect(await followLeads(graced)).toBe(0)
    w.clock.advance(121_000)
    expect(await followLeads(graced)).toBe(1)
    expect(await issueRow(issue)).toMatchObject({ state: 'queued' })

    const other = await w.admitted()
    await startLead(w.deps, { ...startEffect(other, 1), issueId: other } as never)
    const silent = {
      ...w.deps,
      terminals: {
        findMany: async () => ({ ok: false as const, error: { kind: 'timeout' as const, detail: 'x' } }),
      },
    }
    expect(await followLeads(silent as never)).toBe(0)
  })

  test('the tab of a lead whose Issue waits is named too; a lost terminal is not called gone then', async () => {
    const issue = await running()
    w.clock.at_(2)
    await w.event(issue, 'defer', {
      kind: 'deferred',
      payload: { attempt: 1, until: new Date(BASE + 3_600_000).toISOString() },
      actor: 'lead',
    })
    expect(await issueRow(issue)).toMatchObject({ state: 'waiting' })
    await followLeads(w.deps)
    expect(w.terminals.named).toHaveLength(1)

    w.terminals.lose('lead-1-1')
    expect(await followLeads(w.deps)).toBe(0)
  })

  test('the tab of a lead that runs is named on a pass; a terminal without a tab name is never touched', async () => {
    await running()
    const [started] = w.terminals.started
    await followLeads(w.deps)
    expect(w.terminals.named).toEqual([{ tab: 'tb-1', name: started?.tabName ?? '' }])
    expect(started?.tabName).toMatch(/^Lead/)

    // a lead started before the label carried the name: the key is in it, the name still comes from the title
    w.terminals.named = []
    w.terminals.terminals.set(
      'lead-1-1',
      (w.terminals.terminals.get('lead-1-1') ?? []).map((t) => ({ ...t, tabName: 'lead-1-1' })),
    )
    await followLeads(w.deps)
    expect(w.terminals.named).toEqual([{ tab: 'tb-1', name: started?.tabName ?? '' }])

    w.terminals.named = []
    w.terminals.terminals.set(
      'lead-1-1',
      (w.terminals.terminals.get('lead-1-1') ?? []).map((t) => ({ ...t, tabName: null })),
    )
    await followLeads(w.deps)
    expect(w.terminals.named).toEqual([])
  })

  test('the pass looks every running lead up in one call, not one per lead', async () => {
    for (let i = 0; i < 5; i++) await running()
    const looks = { find: 0, findMany: [] as number[] }
    const counted = {
      ...w.deps,
      terminals: {
        find: (k: string) => {
          looks.find++
          return w.terminals.find(k)
        },
        findMany: (keys: readonly string[]) => {
          looks.findMany.push(keys.length)
          return w.terminals.findMany(keys)
        },
        nameTab: (input: { tab: string; name: string }) => w.terminals.nameTab(input),
      },
    }
    await followLeads(counted as never)
    expect(looks).toEqual({ find: 0, findMany: [5] })
  })

  test('past the naming budget the tabs wait for the next pass; a lost lead is still found gone', async () => {
    await running()
    await running()
    const lost = [...w.terminals.terminals.keys()][1] ?? ''
    w.terminals.lose(lost)
    const third = await running()
    const slow = {
      ...w.deps,
      terminals: {
        findMany: (keys: readonly string[]) => w.terminals.findMany(keys),
        nameTab: async (input: { tab: string; name: string }) => {
          w.clock.advance(NAME_TABS_BUDGET_MS + 1)
          return w.terminals.nameTab(input)
        },
      },
    }
    expect(await followLeads(slow as never)).toBe(1)
    expect(w.terminals.named).toHaveLength(1)
    expect(await issueRow(third)).toMatchObject({ state: 'working' })
  })
})
