import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { apiErrorMemory } from '../../src/app/leads-api-errors.ts'
import { noteSession } from '../../src/app/issue-owner.ts'
import { finalizeLead } from '../../src/app/leads-finalize.ts'
import { HOST_RESTARTED, noteLead } from '../../src/app/leads-note.ts'
import { quiesceLeads } from '../../src/app/leads-quiesce.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { gitWorktrees } from '../../src/adapters/git/worktrees.ts'
import type { CommitsEvidence } from '../../src/domains/quality/evidence.ts'
import { archiveTidyMemory, sweepKeptWorktrees } from '../../src/app/leads-sweep.ts'
import { leadPorts, leadTick } from '../../src/app/leads-tick.ts'
import { loadIdle } from '../../src/app/loops/steward.ts'
import {
  type Effect,
  type EffectKind,
  type EffectOf,
  finalize,
  finalizeClosed,
  startLead as startEffect,
} from '../../src/domains/work/effects.ts'
import { type IssueId, issueNumber } from '../../src/kernel/ids.ts'
import type { Key } from '../../src/kernel/keys.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { planningLoopReads } from '../../src/read/planning-loop-reads.ts'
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

function asEffect<K extends EffectKind>(effect: Effect, kind: K, issueId: IssueId): EffectOf<K> & { issueId: IssueId } {
  if (effect.kind !== kind) throw new Error(`not a ${kind}`)
  return { ...effect, issueId } as EffectOf<K> & { issueId: IssueId }
}

/** An Issue with a running lead and one recorded note, and the note_lead that carries it. */
async function withNote() {
  const issue = await w.admitted()
  const started = startEffect(issue, 1)
  await startLead(w.deps, asEffect(started, 'start_lead', issue))
  const noted = (await w.event(issue, 'note:1', {
    kind: 'noted',
    payload: { text: 'mind the migration' },
    actor: 'owner',
  })) as { effects: Effect[] }
  const effect = noted.effects[0]
  if (!effect) throw new Error('no effect planned')
  return { issue, effect: asEffect(effect, 'note_lead', issue) }
}

describe('note_lead', () => {
  test('types the news once; the same effect again types nothing', async () => {
    const { effect } = await withNote()
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(1)
    expect(w.terminals.typed[0]).toMatchObject({ terminal: 't1', force: true })
    expect(w.terminals.typed[0]?.text).toContain('mind the migration')
  })

  /** One more note on the Issue; the effects it planned. */
  const note = async (issue: IssueId, name: string, payload: Record<string, unknown>, actor = 'factory') =>
    (await w.event(issue, name, {
      kind: 'noted',
      payload: { text: name, ...payload },
      actor: actor as 'factory',
    })) as { effects: Effect[]; event: { version: number } }

  test('a silent note and an alert reading up again plan no typing for a working lead, and stay on the Issue', async () => {
    const { issue } = await withNote()
    for (const [name, payload] of [
      ['red', { silent: true }],
      ['up', { recovered: true }],
    ] as const) {
      expect((await note(issue, name, payload)).effects).toEqual([])
    }
    const kept = await w.db
      .sql`SELECT 1 FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'noted' AND payload->>'text' IN ('red', 'up')`
    expect(kept).toHaveLength(2)
  })

  test("a lead's own note is typed to nobody, by its key or its Claude session", async () => {
    const { issue } = await withNote()
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, payload, at, received_at)
      VALUES ('own:s', ${`lead-${issueNumber(issue)}-1`}, ${issue}, 1, 'session_started',
        ${JSON.stringify({ claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' })}::text::jsonb, now(), now())`
    for (const [name, session] of [
      ['by-key', `lead-${issueNumber(issue)}-1`],
      ['by-claude', 'c-1'],
    ] as const) {
      const [effect] = (await note(issue, name, { filer: { session } })).effects
      if (!effect) throw new Error('no effect planned')
      expect((await noteLead(w.deps, asEffect(effect, 'note_lead', issue))).ok).toBe(true)
    }
    expect(w.terminals.typed).toHaveLength(0)
  })

  test('a session note is typed also when the lead it names sent it, once for one call id', async () => {
    const { issue } = await withNote()
    const session = `lead-${issueNumber(issue)}-1`
    const send = () =>
      noteSession(w.deps, {
        session,
        text: 'your request was approved',
        actor: 'factory',
        call: 'a',
        filer: { session },
      })
    const first = await send()
    expect(first.ok && (await send()).ok).toBe(true)
    if (!first.ok) throw new Error(first.error.kind)
    const [effect] = first.value.noted.effects
    if (!effect) throw new Error('no effect planned')
    expect((await noteLead(w.deps, asEffect(effect, 'note_lead', issue))).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(1)
    expect(w.terminals.typed[0]?.text).toContain('your request was approved')
  })

  test("of its own note and the owner's in one range only the owner's is typed", async () => {
    const { issue } = await withNote()
    const mine = await note(issue, 'mine', { filer: { session: `lead-${issueNumber(issue)}-1` } })
    const his = await note(issue, 'his', {}, 'owner')
    const [effect] = his.effects
    if (!effect) throw new Error('no effect planned')
    const both = asEffect(effect, 'note_lead', issue)
    const range = { ...both, payload: { ...both.payload, from: mine.event.version } }
    expect((await noteLead(w.deps, range)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(1)
    expect(w.terminals.typed[0]?.text).toContain('his')
    expect(w.terminals.typed[0]?.text).not.toContain('mine')
  })

  test('a quiet window holds the note: nothing typed until it ends', async () => {
    const { effect } = await withNote()
    w.claims.quiet = async () => true
    const held = await noteLead(w.deps, effect)
    delete w.claims.quiet
    expect(held).toMatchObject({ ok: false, error: { kind: 'refused' } })
    expect(w.terminals.typed).toHaveLength(0)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(1)
  })

  const coreReads = (status: 'working' | 'blocked') => {
    const terminal = w.terminals.terminals.get('lead-1-1')?.[0]
    if (!terminal) throw new Error('no lead terminal')
    terminal.status = status
  }
  const typedAt = async (key: string) => {
    const [row] = await w.db.sql`SELECT typed_at, forced FROM factory.lead_deliveries WHERE key = ${key}`
    return row
  }
  const retryOf = async (effect: Parameters<typeof noteLead>[1]) => {
    const result = await noteLead(w.deps, effect)
    if (result.ok) throw new Error('the note was typed')
    return result.error.retryAfterMs
  }

  test('a note to a working lead is typed into its turn on the first try', async () => {
    const { effect } = await withNote()
    coreReads('working')
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed.map((t) => t.force)).toEqual([true])
    expect((await typedAt(effect.key))?.forced).toBe(true)
  })

  test('a note to a lead waiting on a Decision is held 30 s, then typed into its turn', async () => {
    const { effect } = await withNoteToWaitingLead(false)
    coreReads('working')
    expect(await retryOf(effect)).toBe(30_000)
    w.clock.advance(30_000)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed.map((t) => t.force)).toEqual([false, true])
  })

  test('a dead terminal keeps the claim, and the note is typed once after it is back', async () => {
    const { effect } = await withNote()
    w.terminals.typeAnswers = [{ ok: false, error: portError('gone', 't1 has finished; nothing was typed') }]
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    const claimed = await w.db.sql`SELECT typed_at FROM factory.lead_deliveries WHERE key = ${effect.key}`
    expect(claimed).toHaveLength(1)
    expect(claimed[0]?.typed_at).toBeNull()
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(2)
    expect((await typedAt(effect.key))?.typed_at).not.toBeNull()
  })

  test('a lead at a dialog gets nothing typed, and the growing waits apply from the first try', async () => {
    const { effect } = await withNote()
    coreReads('blocked')
    expect(await retryOf(effect)).toBeUndefined()
    expect(await retryOf(effect)).toBeUndefined()
    expect((await typedAt(effect.key))?.typed_at).toBeNull()
  })

  test('an idle lead whose core says busy waits five minutes for the screen rule', async () => {
    const { issue, effect } = await withNote()
    let n = 0
    for (const kind of ['session_started', 'turn_started', 'turn_ended']) {
      w.clock.advance(1_000)
      await w.db.sql`
        INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
        VALUES (${`lead-1-1:${kind}:${n++}`}, 'lead-1-1', ${issue}, 1, ${kind}, ${w.clock.now()}, ${w.clock.now()})`
    }
    coreReads('blocked')
    await noteLead(w.deps, effect)
    w.clock.advance(5 * 60_000 - 1)
    await noteLead(w.deps, effect)
    w.clock.advance(1)
    await noteLead(w.deps, effect)
    expect(w.terminals.typed.map((t) => t.idle)).toEqual([false, false, true])
  })

  test('a lead whose hooks say its turn ended is typed with idle once it has been quiet for the screen wait', async () => {
    const { issue, effect } = await withNote()
    const hookEvent = (kind: string, n: number) =>
      w.db.sql`
        INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
        VALUES (${`lead-1-1:${kind}:${n}`}, 'lead-1-1', ${issue}, 1, ${kind}, ${w.clock.now()}, ${w.clock.now()})`
    await hookEvent('session_started', 0)
    w.clock.advance(1_000)
    await hookEvent('turn_started', 1)
    w.clock.advance(1_000)
    // the turn is running: the core's status is the only word
    w.terminals.typeAnswers = [ok('busy'), ok('busy'), ok('typed')]
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    expect(w.terminals.typed.map((t) => t.idle)).toEqual([false])

    await hookEvent('turn_ended', 1)
    w.clock.advance(60_000)
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    expect(w.terminals.typed.map((t) => t.idle)).toEqual([false, false])

    // quiet for the screen wait by the hooks: the adapter may believe the screen over the core's status
    w.clock.advance(5 * 60_000)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed.map((t) => t.idle)).toEqual([false, false, true])
  })

  test("a note answered busy is not delivered by another's turn", async () => {
    const { issue, effect } = await withNote()
    w.terminals.typeAnswers = [ok('busy'), ok('busy'), ok('typed')]
    expect((await noteLead(w.deps, effect)).ok).toBe(false)

    // The owner typed into the terminal: a turn the note had no part in.
    w.clock.advance(1_000)
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
      VALUES ('lead-1-1:turn_started:1', 'lead-1-1', ${issue}, 1, 'turn_started', ${w.clock.now()}, ${w.clock.now()})`
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    const [row] = await w.db.sql`SELECT typed_at FROM factory.lead_deliveries WHERE key = ${effect.key}`
    expect(row?.typed_at).toBeNull()

    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(3)
  })

  const turnBegins = async (issue: IssueId) => {
    w.clock.advance(1_000)
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
      VALUES ('lead-1-1:turn_started:9', 'lead-1-1', ${issue}, 1, 'turn_started', ${w.clock.now()}, ${w.clock.now()})`
  }

  test("a refusal that typed nothing is not delivered by another's turn", async () => {
    const { issue, effect } = await withNote()
    w.terminals.typeAnswers = [{ ok: false, error: portError('gone', 't1 has finished; nothing was typed') }]
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    await turnBegins(issue)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(2)
  })

  test("a busy answer after an uncertain typing keeps that typing's proof", async () => {
    const { issue, effect } = await withNote()
    w.terminals.typeAnswers = [{ ok: false, error: portError('timeout', 'uncertain: hc timed out') }, ok('busy')]
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    const between = new Date(w.clock.now().getTime() + 1_000)
    w.clock.advance(10_000)
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    // The turn the uncertain typing started, its hook recorded only now: it began before the busy try.
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
      VALUES ('lead-1-1:turn_started:1', 'lead-1-1', ${issue}, 1, 'turn_started', ${between}, ${w.clock.now()})`
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(2)
  })

  test('typing that may have happened (the core did not say) is confirmed by the turn that began after it, never typed twice', async () => {
    const { issue, effect } = await withNote()
    w.terminals.typeAnswers = [{ ok: false, error: portError('timeout', 'uncertain: hc timed out') }]
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    expect(w.terminals.typed).toHaveLength(1)

    // The lead's next turn began: it took the text.
    w.clock.advance(1_000)
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
      VALUES ('lead-1-1:turn_started:1', 'lead-1-1', ${issue}, 1, 'turn_started', ${w.clock.now()}, ${w.clock.now()})`
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(1)
    const [row] = await w.db.sql`SELECT typed_at FROM factory.lead_deliveries WHERE key = ${effect.key}`
    expect(row?.typed_at).not.toBeNull()
  })

  test('with no turn since, an unconfirmed typing is typed again', async () => {
    const { effect } = await withNote()
    w.terminals.typeAnswers = [{ ok: false, error: portError('timeout', 'uncertain: hc timed out') }]
    await noteLead(w.deps, effect)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(2)
  })

  test.each([
    ['odd', 0, undefined],
    ['even', 1, 200_000],
  ])('a resumed %s lead keeps its side of the compaction trial', async (_side, before, limit) => {
    w.seatAccount = 'me'
    for (let i = 0; i < before; i++) await w.admitted()
    const { issue, effect } = await withNote()
    const name = `lead-${issueNumber(issue)}-1`
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES (${`${name}:session_started:0`}, ${name}, ${issue}, 1, 'session_started', ${w.clock.now()}, ${w.clock.now()},
        ${JSON.stringify({ claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' })}::text::jsonb)`
    w.seatAccount = 'other'
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]?.compactWindow).toBe(limit)
  })

  test('a lead whose attempt was given another account is started again there, same session, with the note as its first message', async () => {
    w.seatAccount = 'me'
    const { issue, effect } = await withNote()
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES ('lead-1-1:session_started:0', 'lead-1-1', ${issue}, 1, 'session_started', ${w.clock.now()}, ${w.clock.now()},
        ${JSON.stringify({ claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' })}::text::jsonb)`
    w.seatAccount = 'other'
    w.projectEnv = { ORB_FORMAT: 'json' }
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.dormant).toEqual(['lead-1-1'])
    expect(w.terminals.typed).toHaveLength(0)
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]).toMatchObject({
      key: 'lead-1-1',
      account: 'other',
      session: 'c-1',
      env: { ORB_FORMAT: 'json' },
    })
    expect(w.terminals.revived[0]?.prompt).toContain('mind the migration')
    const [row] = await w.db.sql`SELECT account, dormant_at FROM factory.lead_attempts WHERE issue_id = ${issue}`
    expect(row).toMatchObject({ account: 'other', dormant_at: null })
    // the same effect again starts nothing twice
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.revived).toHaveLength(1)
  })

  test('a move whose end fails with the terminal still live keeps the old account; the retry ends the session and starts it on the new one', async () => {
    w.seatAccount = 'me'
    const { issue, effect } = await withNote()
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES ('lead-1-1:session_started:0', 'lead-1-1', ${issue}, 1, 'session_started', ${w.clock.now()}, ${w.clock.now()},
        ${JSON.stringify({ claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' })}::text::jsonb)`
    w.seatAccount = 'other'
    w.terminals.quiesceError = portError('timeout', 'hc timed out')
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    const [held] = await w.db.sql`SELECT account FROM factory.lead_attempts WHERE issue_id = ${issue}`
    expect(held).toMatchObject({ account: 'me' })
    expect(w.terminals.typed).toHaveLength(0)
    w.terminals.quiesceError = null
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(0)
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]).toMatchObject({ account: 'other', session: 'c-1' })
    expect(w.terminals.revived[0]?.prompt).toContain('mind the migration')
    const [row] = await w.db.sql`SELECT account, dormant_at FROM factory.lead_attempts WHERE issue_id = ${issue}`
    expect(row).toMatchObject({ account: 'other', dormant_at: null })
  })

  test('a moved lead whose worktree was removed meanwhile gets it back before its session resumes, and is told so', async () => {
    w.seatAccount = 'me'
    const { issue, effect } = await withNote()
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES ('lead-1-1:session_started:0', 'lead-1-1', ${issue}, 1, 'session_started', ${w.clock.now()}, ${w.clock.now()},
        ${JSON.stringify({ claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' })}::text::jsonb)`
    w.seatAccount = 'other'
    const [row] = await w.db.sql`SELECT worktree_path FROM factory.lead_attempts WHERE issue_id = ${issue}`
    w.worktrees.gone.add(String(row?.worktree_path))
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.worktrees.restored).toEqual([
      { repo: expect.any(String), branch: 'factory/1-1', path: row?.worktree_path },
    ])
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]?.prompt).toContain('made again at the same path')
    expect(w.terminals.revived[0]?.prompt).toContain('mind the migration')
  })

  test('a worktree that cannot be made again fails the revive like any failed start: counted, tried again, nothing resumed', async () => {
    w.seatAccount = 'me'
    const { issue, effect } = await withNote()
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES ('lead-1-1:session_started:0', 'lead-1-1', ${issue}, 1, 'session_started', ${w.clock.now()}, ${w.clock.now()},
        ${JSON.stringify({ claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' })}::text::jsonb)`
    w.seatAccount = 'other'
    w.worktrees.restoreError = portError('gone', 'git worktree add failed (exit 128)')
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    expect(w.terminals.revived).toEqual([])
  })

  test('a lead with no session id on file is not ended for a move: the note is typed to it where it runs', async () => {
    w.seatAccount = 'me'
    const { effect } = await withNote()
    w.seatAccount = 'other'
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.dormant).toEqual([])
    expect(w.terminals.revived).toEqual([])
    expect(w.terminals.typed).toHaveLength(1)
  })

  /** A lead that deferred, was put to sleep and is woken by its timer, on account `me`. */
  async function wokenByTimer() {
    w.seatAccount = 'me'
    const issue = await w.admitted()
    await startLead(w.deps, asEffect(startEffect(issue, 1), 'start_lead', issue))
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES ('lead-1-1:session_started:0', 'lead-1-1', ${issue}, 1, 'session_started', ${w.clock.now()}, ${w.clock.now()},
        ${JSON.stringify({ claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' })}::text::jsonb)`
    await w.event(issue, 'defer', {
      kind: 'deferred',
      payload: { attempt: 1, until: new Date(w.clock.now().getTime() + 3_600_000).toISOString() },
      actor: 'lead',
    })
    await w.db.sql`UPDATE factory.lead_attempts SET dormant_at = ${w.clock.now()} WHERE issue_id = ${issue}`
    w.terminals.lose('lead-1-1')
    const woken = (await w.event(issue, 'woken', {
      kind: 'woken',
      payload: { since: 5, detail: 'the timer ran out' },
      actor: 'factory',
    })) as { effects: Effect[] }
    const note = woken.effects.find((e) => e.kind === 'note_lead')
    if (!note) throw new Error('the wake planned no note')
    return { issue, effect: asEffect(note, 'note_lead', issue) }
  }

  test('a lead woken on a spent account starts on the open one, told why, with no wall stall', async () => {
    const { issue, effect } = await wokenByTimer()
    w.spentMovesTo = 'other'
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(0)
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]).toMatchObject({ account: 'other', session: 'c-1' })
    expect(w.terminals.revived[0]?.prompt).toContain(
      'account me is out until its window resets: the lead continues on account other',
    )
    const stalls = await w.db.sql`SELECT 1 FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'stalled'`
    expect(stalls).toHaveLength(0)
  })

  test('a lead woken on an account that is not spent resumes there', async () => {
    const { effect } = await wokenByTimer()
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]).toMatchObject({ account: 'me', session: 'c-1' })
    expect(w.terminals.revived[0]?.prompt).not.toContain('is out until')
  })

  /** The wake answers an error, yet the session came up in terminal `t9` and began a turn; the retry settles the note. */
  /** The wake answers a timeout and the session comes up in another terminal all the same. */
  async function wakeTimesOutButComesUp(effect: Parameters<typeof noteLead>[1]) {
    w.terminals.reviveError = portError('timeout', 'hc timed out')
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    const [before] = w.terminals.terminals.get('lead-1-1') ?? []
    if (!before) throw new Error('the lead had no terminal')
    w.terminals.terminals.set('lead-1-1', [{ ...before, address: 't9', tab: 'tab-9', space: 'space-9', live: true }])
    w.terminals.reviveError = null
  }

  async function settleTimedOutWake(issue: IssueId, effect: Parameters<typeof noteLead>[1], beforeRetry?: () => void) {
    await wakeTimesOutButComesUp(effect)
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
      VALUES ('lead-1-1:turn_started:9', 'lead-1-1', ${issue}, 1, 'turn_started',
        ${new Date(w.clock.now().getTime() + 1_000)}, ${w.clock.now()})`
    beforeRetry?.()
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
  }

  const leadRow = async (issue: IssueId) => {
    const [row] = await w.db.sql`
      SELECT terminal, tab, space, account, dormant_at FROM factory.lead_attempts WHERE issue_id = ${issue}`
    return row
  }

  test("a wake that timed out and is settled by the lead's turn stores the terminal it runs in", async () => {
    const { issue, effect } = await wokenByTimer()
    await settleTimedOutWake(issue, effect)
    expect(await leadRow(issue)).toMatchObject({
      terminal: 't9',
      tab: 'tab-9',
      space: 'space-9',
      account: 'me',
      dormant_at: null,
    })
    expect(w.terminals.typed).toHaveLength(0)
  })

  test('a timed-out wake retried before any turn stores the new terminal and types there', async () => {
    const { issue, effect } = await wokenByTimer()
    await wakeTimesOutButComesUp(effect)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(await leadRow(issue)).toMatchObject({ terminal: 't9', tab: 'tab-9', space: 'space-9', dormant_at: null })
    expect(w.terminals.typed).toMatchObject([{ terminal: 't9' }])
  })

  test('so does a shell restart that timed out, which left no dormant mark', async () => {
    const { issue, effect } = await wokenByTimer()
    await w.db.sql`UPDATE factory.lead_attempts SET dormant_at = NULL`
    const [before] = w.terminals.terminals.get('lead-1-1') ?? []
    if (!before) throw new Error('the lead had no terminal')
    w.terminals.terminals.set('lead-1-1', [{ ...before, live: true, agent: false }])
    await wakeTimesOutButComesUp(effect)
    w.terminals.terminals.set('lead-1-1', [
      { ...before, address: 't9', tab: 'tab-9', space: 'space-9', live: true, agent: true },
    ])
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(await leadRow(issue)).toMatchObject({ terminal: 't9', tab: 'tab-9', space: 'space-9' })
  })

  test('a moved lead whose wake is settled that way is on the new account: the next note ends no session', async () => {
    const { issue, effect } = await wokenByTimer()
    w.seatAccount = 'other'
    await settleTimedOutWake(issue, effect)
    expect(await leadRow(issue)).toMatchObject({ terminal: 't9', account: 'other' })
    const ended = w.terminals.dormant.length
    const noted = (await w.event(issue, 'note:2', {
      kind: 'noted',
      payload: { text: 'and the index' },
      actor: 'owner',
    })) as { effects: Effect[] }
    const next = noted.effects.find((e) => e.kind === 'note_lead')
    if (!next) throw new Error('no effect planned')
    expect((await noteLead(w.deps, asEffect(next, 'note_lead', issue))).ok).toBe(true)
    expect(w.terminals.dormant).toHaveLength(ended)
    expect(w.terminals.typed).toMatchObject([{ terminal: 't9' }])
  })

  test('a seat that moves after a timed-out wake is not booked on it: the next note ends the session and moves it', async () => {
    const { issue, effect } = await wokenByTimer()
    await settleTimedOutWake(issue, effect, () => {
      w.seatAccount = 'other'
    })
    expect(await leadRow(issue)).toMatchObject({ terminal: 't9', account: 'me' })

    const noted = (await w.event(issue, 'note:2', {
      kind: 'noted',
      payload: { text: 'and the index' },
      actor: 'owner',
    })) as { effects: Effect[] }
    const next = noted.effects.find((e) => e.kind === 'note_lead')
    if (!next) throw new Error('no effect planned')
    const ended = w.terminals.dormant.length
    expect((await noteLead(w.deps, asEffect(next, 'note_lead', issue))).ok).toBe(true)
    expect(w.terminals.dormant).toHaveLength(ended + 1)
    expect(w.terminals.revived.at(-1)).toMatchObject({ account: 'other', session: 'c-1' })
  })

  test('a moved wake that timed out is retried on the new account and still says so', async () => {
    const { issue, effect } = await wokenByTimer()
    w.spentMovesTo = 'other'
    w.windowSpent = true
    w.terminals.reviveError = portError('timeout', 'hc timed out')
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    expect(await leadRow(issue)).toMatchObject({ account: 'other' })
    w.terminals.reviveError = null
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.revived.at(-1)).toMatchObject({ account: 'other' })
    expect(w.terminals.revived.at(-1)?.prompt).toContain('continues on account other')
  })

  test('a moved shell restart that timed out says the host restarted once on the retry', async () => {
    const { effect } = await wokenByTimer()
    await w.db.sql`UPDATE factory.lead_attempts SET dormant_at = NULL`
    const [before] = w.terminals.terminals.get('lead-1-1') ?? []
    w.terminals.terminals.set('lead-1-1', [{ ...(before as NonNullable<typeof before>), live: true, agent: false }])
    w.seatAccount = 'other'
    w.terminals.reviveError = portError('timeout', 'hc timed out')
    expect((await noteLead(w.deps, effect)).ok).toBe(false)
    w.terminals.reviveError = null
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    const prompt = w.terminals.revived.at(-1)?.prompt ?? ''
    expect(prompt.split(HOST_RESTARTED)).toHaveLength(2)
  })

  test('a lead on the account its attempt belongs to is typed to, never moved', async () => {
    w.seatAccount = 'me'
    const { effect } = await withNote()
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.dormant).toEqual([])
    expect(w.terminals.revived).toEqual([])
    expect(w.terminals.typed).toHaveLength(1)
  })

  test('a lead whose terminal is gone is the lead gone, and nothing is typed', async () => {
    const { issue, effect } = await withNote()
    w.terminals.lose('lead-1-1')
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(0)
    const [row] = await w.db.sql`SELECT state FROM factory.issues WHERE id = ${issue}`
    expect(row?.state).toBe('queued')
  })

  test('the lead takes its repo claim back before the typing; a full repo types nothing and is asked again', async () => {
    const { issue, effect } = await withNote()
    w.claims.resumeError = portError('refused', 'Issue 1 waits for a claim in example: the repo is full')
    expect(await noteLead(w.deps, effect)).toEqual({ ok: false, error: w.claims.resumeError })
    expect(w.terminals.typed).toHaveLength(0)

    w.claims.resumeError = null
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.claims.resumed).toEqual([{ issue, attempt: 1 }])
    expect(w.terminals.typed).toHaveLength(1)
  })

  /** A dormant lead whose Issue waits on a Decision, with a note planned before it asked and delivered only now. */
  async function withNoteToWaitingLead(dormant = true) {
    w.seatAccount = 'me'
    const { issue, effect } = await withNote()
    await w.event(issue, 'ask', {
      kind: 'asked',
      payload: { attempt: 1, decision: { id: 'd1', summary: 'which?' } },
      actor: 'lead',
    })
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES ('lead-1-1:session_started:0', 'lead-1-1', ${issue}, 1, 'session_started', ${w.clock.now()}, ${w.clock.now()},
        ${JSON.stringify({ claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' })}::text::jsonb)`
    if (dormant) {
      await w.db.sql`UPDATE factory.lead_attempts SET dormant_at = ${w.clock.now()} WHERE issue_id = ${issue}`
      w.terminals.lose('lead-1-1')
    }
    return { issue, effect }
  }

  test('a note to a dormant lead of a waiting Issue takes the repo claim before the session starts; a full repo starts nothing and is asked again', async () => {
    const { issue, effect } = await withNoteToWaitingLead()
    w.claims.resumeError = portError('refused', 'Issue 1 waits for a claim in example: the repo is full')
    expect(await noteLead(w.deps, effect)).toEqual({ ok: false, error: w.claims.resumeError })
    expect(w.terminals.revived).toEqual([])

    w.claims.resumeError = null
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.claims.resumed).toEqual([{ issue, attempt: 1 }])
    expect(w.terminals.revived).toHaveLength(1)
    expect(w.terminals.revived[0]?.prompt).toContain('mind the migration')
  })

  test('a lost database while the place is taken is the error, not a delivered note, and the retry tells it', async () => {
    const { effect } = await withNote()
    w.claims.resumeError = portError('gone', 'Connection closed')
    expect(await noteLead(w.deps, effect)).toEqual({ ok: false, error: w.claims.resumeError })
    expect(w.terminals.typed).toHaveLength(0)

    w.claims.resumeError = null
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(1)
  })

  test('a lost database while a dormant lead of a waiting Issue takes its place is the error, and starts nothing', async () => {
    const { effect } = await withNoteToWaitingLead()
    w.claims.resumeError = portError('gone', 'Connection closed')
    expect(await noteLead(w.deps, effect)).toEqual({ ok: false, error: w.claims.resumeError })
    expect(w.terminals.revived).toEqual([])
  })

  test('a claim that answers a closed Issue ends the note with ok, at work and in a wait', async () => {
    w.claims.resumeAnswer = 'closed'
    const working = await withNote()
    expect(await noteLead(w.deps, working.effect)).toEqual({ ok: true, value: undefined })
    expect(w.terminals.typed).toHaveLength(0)

    await w.reset()
    w.claims.resumeAnswer = 'closed'
    const waiting = await withNoteToWaitingLead()
    expect(await noteLead(w.deps, waiting.effect)).toEqual({ ok: true, value: undefined })
    expect(w.terminals.revived).toEqual([])
  })

  test('a note to a live lead of a waiting Issue is typed as before, with no claim taken', async () => {
    const { effect } = await withNoteToWaitingLead(false)
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.claims.resumed).toHaveLength(0)
    expect(w.terminals.typed).toHaveLength(1)
  })

  test('a lead asleep again gives back the claim its Decision wait took', async () => {
    const issue = await w.admitted()
    await startLead(w.deps, asEffect(startEffect(issue, 1), 'start_lead', issue))
    const hook = (kind: string, n: number, payload: unknown = {}) =>
      w.db.sql`
        INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
        VALUES (${`lead-1-1:${kind}:${n}`}, 'lead-1-1', ${issue}, 1, ${kind}, ${w.clock.now()}, ${w.clock.now()}, ${JSON.stringify(payload)}::text::jsonb)`
    await hook('session_started', 0, { claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' })
    await hook('turn_started', 1)
    await w.event(issue, 'ask', {
      kind: 'asked',
      payload: { attempt: 1, decision: { id: 'd1', summary: 'which?' } },
      actor: 'lead',
    })
    await hook('turn_ended', 1)
    // The program on the attempt names its own server below its root: without it the lead would never sleep.
    await w.db.sql`UPDATE factory.lead_attempts SET program = 'opencode' WHERE issue_id = ${issue}`
    const quiet = {
      ...w.deps,
      programTraits: (id: string) => (id === 'opencode' ? { helpers: ['opencode.exe'], events: [] } : undefined),
      quiesce: {
        afterMs: 30 * 60_000,
        maxReviveTries: 3,
        slotCwds: async () => ok([]),
        processes: async () => [
          { pid: 1, ppid: 0, comm: 'launchd', session: null },
          { pid: 100, ppid: 1, comm: 'opencode', session: 'lead-1-1' },
          { pid: 101, ppid: 100, comm: 'opencode.exe', session: 'lead-1-1' },
        ],
      },
    }
    expect(await quiesceLeads(quiet)).toBe(0)
    expect(w.claims.released).toEqual([])

    w.clock.advance(40 * 60_000)
    const blind = { ...quiet.quiesce, slotCwds: async () => err(portError('gone', 'the slots cannot be read')) }
    expect(await quiesceLeads({ ...quiet, quiesce: blind })).toBe(0)
    expect(w.claims.released).toEqual([])
    expect(await quiesceLeads(quiet)).toBe(1)
    expect(w.terminals.dormant).toEqual(['lead-1-1'])
    expect(w.claims.released).toEqual([{ issue, attempt: 1 }])
  })

  test('a note held back since before a wait that gave the claim up starts no dormant lead in it', async () => {
    const { issue, effect } = await withNote()
    await w.event(issue, 'pause', { kind: 'paused', payload: { reason: 'wait' }, actor: 'owner' })
    await w.db.sql`UPDATE factory.lead_attempts SET dormant_at = ${w.clock.now()} WHERE issue_id = ${issue}`
    w.terminals.lose('lead-1-1')
    expect(await noteLead(w.deps, effect)).toMatchObject({
      ok: false,
      error: { kind: 'refused', detail: expect.stringContaining('sleeps in a paused wait') },
    })
    expect(w.terminals.revived).toEqual([])
    expect(w.claims.resumed).toHaveLength(0)
  })

  test('a turn that begins while the note is refused a place is no delivery: the note is typed once the place is taken', async () => {
    const { effect } = await withNote()
    w.claims.resumeError = portError('refused', 'Issue 1 waits for the lead aim')
    expect(await noteLead(w.deps, effect)).toMatchObject({ ok: false })
    w.clock.advance(1_000)
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES ('lead-1-1:turn_started:9', 'lead-1-1', ${effect.issueId}, 1, 'turn_started', ${w.clock.now()}, ${w.clock.now()}, '{}'::jsonb)`
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES ('lead-1-1:turn_ended:9', 'lead-1-1', ${effect.issueId}, 1, 'turn_ended', ${w.clock.now()}, ${w.clock.now()}, '{}'::jsonb)`
    w.claims.resumeError = null
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(1)
  })

  test('a woken lead held for its place is not read as quiet; once it holds its claim it is', async () => {
    const { issue } = await withNote()
    const hook = (kind: string, n: number) =>
      w.db.sql`
        INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
        VALUES (${`lead-1-1:${kind}:${n}`}, 'lead-1-1', ${issue}, 1, ${kind}, ${w.clock.now()}, ${w.clock.now()}, '{}'::jsonb)`
    await hook('turn_started', 1)
    await hook('turn_ended', 1)
    const quiet = () =>
      loadIdle(
        {
          uow: {
            ...w.deps.uow,
            run: (work) =>
              w.deps.uow.run((stores) => work({ ...stores, loopReads: planningLoopReads(w.db.sql) } as never)),
          },
        },
        issue,
      )
    expect(await quiet()).toEqual(ok(null))
    await w.db.sql`
      INSERT INTO factory.capacity_claims (issue_id, repo, urgent, taken_at)
      VALUES (${issue}, 'app', false, ${w.clock.now()})`
    expect(await quiet()).toMatchObject({ ok: true, value: { idle: { attempt: 1 } } })
  })

  test('a note for a lead that waits again takes no claim', async () => {
    const { issue, effect } = await withNote()
    await w.event(issue, 'defer', {
      kind: 'deferred',
      payload: { attempt: 1, until: new Date(w.clock.now().getTime() + 3_600_000).toISOString() },
      actor: 'lead',
    })
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.claims.resumed).toHaveLength(0)
  })

  test('an Issue that closed, or a note for an earlier attempt, types nothing', async () => {
    const { issue, effect } = await withNote()
    await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'stop' }, actor: 'owner' })
    expect((await noteLead(w.deps, effect)).ok).toBe(true)
    expect(w.terminals.typed).toHaveLength(0)
  })
})

describe('finalize', () => {
  async function closedLead() {
    const issue = await w.admitted()
    await startLead(w.deps, asEffect(startEffect(issue, 1), 'start_lead', issue))
    await w.db.sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
      VALUES ('lead-1-1:session_started:0', 'lead-1-1', ${issue}, 1, 'session_started', now(), now(),
              '{"claudeSessionId":"c-1","transcriptPath":"/x/c-1.jsonl"}')`
    return { issue, effect: asEffect(finalize(issue, 1), 'finalize', issue) }
  }

  test('gives the claim back, closes the terminals, archives the transcripts, removes the worktree: in this order, once', async () => {
    const { issue, effect } = await closedLead()
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    expect(w.claims.released).toEqual([{ issue, attempt: 1 }])
    expect(w.terminals.closed).toEqual(['lead-1-1'])
    expect(w.transcripts.archived).toMatchObject([
      { attempt: 1, sessions: [{ claudeSession: 'c-1', transcriptPath: '/x/c-1.jsonl' }] },
    ])
    expect(w.worktrees.removed).toMatchObject([
      { repo: '/roots/example', branch: 'factory/1-1', path: expect.any(String), shipped: [] },
    ])

    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    expect(w.claims.released).toHaveLength(1)
    expect(w.terminals.closed).toHaveLength(1)
    expect(w.worktrees.removed).toHaveLength(1)
    // the archive's own pass is the tick's: a finalize never waits for one
    expect(w.transcripts.tidied).toBe(0)
  })

  test('a closed Issue ends its session: a terminal closed mid-turn reports no end of its own', async () => {
    const { issue, effect } = await closedLead()
    await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'stop' }, actor: 'owner' })
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    const rows = await w.db.sql`SELECT kind FROM factory.lead_hook_events WHERE session = 'lead-1-1' ORDER BY seq`
    expect(rows.at(-1)).toMatchObject({ kind: 'pane_gone' })
  })

  test('a replaced lead of an open Issue ends its session too', async () => {
    const { issue } = await withNote()
    expect((await finalizeLead(w.deps, asEffect(finalize(issue, 1), 'finalize', issue))).ok).toBe(true)
    const rows = await w.db.sql`SELECT kind FROM factory.lead_hook_events WHERE session = 'lead-1-1' ORDER BY seq`
    expect(rows.at(-1)).toMatchObject({ kind: 'pane_gone' })
  })

  test('a crash between two steps replays to one of each', async () => {
    const { effect } = await closedLead()
    w.transcripts.error = portError('gone', 'the disk is full')
    expect((await finalizeLead(w.deps, effect)).ok).toBe(false)
    expect(w.claims.released).toHaveLength(1)
    expect(w.terminals.closed).toHaveLength(1)
    expect(w.worktrees.removed).toHaveLength(0)

    w.transcripts.error = null
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    expect(w.claims.released).toHaveLength(1)
    expect(w.terminals.closed).toHaveLength(1)
    expect(w.worktrees.removed).toHaveLength(1)
  })

  test("a worktree that holds work is kept and says why; the next attempt's brief will quote it", async () => {
    const { issue, effect } = await closedLead()
    w.worktrees.removal = { kept: 'it has uncommitted changes', path: '/w/factory-1-1' }
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    const [row] = await w.db
      .sql`SELECT worktree_kept, worktree_path, done_at FROM factory.lead_finalizations WHERE issue_id = ${issue}`
    expect(row).toMatchObject({ worktree_kept: 'it has uncommitted changes', worktree_path: '/w/factory-1-1' })
    expect(row?.done_at).not.toBeNull()
  })

  test('an attempt that never made a worktree has none to remove, and still gives its claim back', async () => {
    const issue = await w.admitted()
    w.repoError = portError('refused', 'outside the roots')
    await startLead(w.deps, asEffect(startEffect(issue, 1), 'start_lead', issue))
    expect((await finalizeLead(w.deps, asEffect(finalize(issue, 1), 'finalize', issue))).ok).toBe(true)
    expect(w.claims.released).toEqual([{ issue, attempt: 1 }])
    expect(w.worktrees.removed).toHaveLength(0)
  })

  test('a restart of an open Issue removes the worktree and cleans no branches', async () => {
    const { effect } = await closedLead()
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    expect(w.worktrees.removed).toHaveLength(1)
    expect(w.branches.cleaned).toHaveLength(0)
  })

  test('a closed Issue has its branches cleaned, with the commits it shipped; what is kept is recorded', async () => {
    const { issue, effect } = await closedLead()
    await w.db.sql`
      INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, reported)
      VALUES ('s-1', ${issue}, 1, 'ship-1', now(), 'accepted', '[]')`
    await w.db.sql`
      INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
      VALUES ('e-1', ${issue}, 1, 'ship-1', 'commits', now(),
              '{"commits":["abc1234"],"landedAt":null,"mergedAt":null,"deploys":true,"paths":[]}')`
    await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'stop' }, actor: 'owner' })
    w.branches.answer = ok({
      deleted: [],
      kept: [{ branch: 'factory/1-1', why: 'its commits are not on origin/master' }],
    })
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    expect(w.branches.cleaned).toEqual([
      { repo: '/roots/example', issue: 1, closed: 'cancelled', shipped: ['abc1234'] },
    ])
    expect(w.worktrees.removed).toMatchObject([{ branch: 'factory/1-1', shipped: ['abc1234'] }])
    const [row] = await w.db.sql`SELECT worktree_kept FROM factory.lead_finalizations WHERE issue_id = ${issue}`
    expect(row?.worktree_kept).toBe('branch factory/1-1 kept: its commits are not on origin/master')

    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    expect(w.branches.cleaned).toHaveLength(1)
  })

  test('a close cleans the branches even when a restart already finalized the attempt, and again on a repeat', async () => {
    const { issue, effect } = await closedLead()
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    expect(w.branches.cleaned).toHaveLength(0)

    await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'stop' }, actor: 'owner' })
    const closing = asEffect(finalizeClosed(issue, 1), 'finalize', issue)
    expect(closing.key).not.toBe(effect.key)
    expect((await finalizeLead(w.deps, closing)).ok).toBe(true)
    expect(w.branches.cleaned).toMatchObject([{ repo: '/roots/example', issue: 1, closed: 'cancelled' }])
    expect(w.claims.released).toHaveLength(1)
    expect(w.worktrees.removed).toHaveLength(1)

    expect((await finalizeLead(w.deps, closing)).ok).toBe(true)
    expect(w.branches.cleaned).toHaveLength(2)

    w.branches.answer = err(portError('gone', 'the remote is down'))
    expect((await finalizeLead(w.deps, closing)).ok).toBe(false)
  })

  test('the sweep takes up the kept worktree of a closed Issue again: gone it loses its reason, kept it keeps one', async () => {
    const { issue, effect } = await closedLead()
    const tmp = mkdtempSync(join(tmpdir(), 'kept-'))
    w.worktrees.removal = { kept: 'it has uncommitted changes', path: tmp }
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)

    // the Issue is still open: nothing to sweep
    expect(await sweepKeptWorktrees(w.deps)).toEqual({ looked: 0, removed: 0 })

    await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'stop' }, actor: 'owner' })
    w.worktrees.removal = { kept: 'it has uncommitted changes to tracked files (a.txt)', path: tmp }
    expect(await sweepKeptWorktrees(w.deps)).toEqual({ looked: 1, removed: 0 })
    expect(w.worktrees.removed.at(-1)).toMatchObject({
      branch: 'factory/1-1',
      path: tmp,
      issue: 1,
      attempt: 1,
    })
    const [row] = await w.db
      .sql`SELECT worktree_kept, worktree_path FROM factory.lead_finalizations WHERE issue_id = ${issue}`
    expect(row).toMatchObject({
      worktree_kept: 'it has uncommitted changes to tracked files (a.txt)',
      worktree_path: tmp,
    })

    w.worktrees.removal = { removed: true }
    expect(await sweepKeptWorktrees(w.deps)).toEqual({ looked: 1, removed: 1 })
    const [gone] = await w.db
      .sql`SELECT worktree_kept, worktree_path FROM factory.lead_finalizations WHERE issue_id = ${issue}`
    expect(gone).toMatchObject({ worktree_kept: null, worktree_path: null })
    expect(await sweepKeptWorktrees(w.deps)).toEqual({ looked: 0, removed: 0 })
  })

  test('over real trees a sweep fetches the repo once, and the next one only reads tips', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-git-'))
    const sh = async (cwd: string, ...args: string[]) => {
      await Bun.$`git -C ${cwd} -c user.name=t -c user.email=t@example.com ${args}`.quiet()
    }
    const origin = join(root, 'origin.git')
    const work = join(root, 'work')
    await Bun.$`git init -q --bare -b master ${origin}`.quiet()
    await Bun.$`git init -q -b master ${work}`.quiet()
    await sh(work, 'commit', '-q', '--allow-empty', '-m', 'init')
    await sh(work, 'remote', 'add', 'origin', origin)
    await sh(work, 'push', '-q', 'origin', 'master')
    const log = join(root, 'git.log')
    const counting = join(root, 'git')
    writeFileSync(counting, `#!/bin/sh\necho "$@" >> '${log}'\nexec git "$@"\n`, { mode: 0o755 })

    for (const n of [1, 2]) {
      const issue = await w.admitted()
      await startLead(w.deps, asEffect(startEffect(issue, 1), 'start_lead', issue))
      const effect = asEffect(finalize(issue, 1), 'finalize', issue)
      const branch = `factory/${n}-1`
      const tree = join(root, `tree-${n}`)
      await sh(work, 'worktree', 'add', '-q', '-b', branch, tree, 'origin/master')
      writeFileSync(join(tree, 'own.txt'), 'own')
      await sh(tree, 'add', '.')
      await sh(tree, 'commit', '-q', '-m', 'only here')
      w.worktrees.removal = { kept: 'its commits are not on origin/master', path: tree, unlanded: true }
      expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
      await w.db.sql`UPDATE factory.lead_attempts SET branch = ${branch} WHERE issue_id = ${issue}`
      await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'stop' }, actor: 'owner' })
    }
    const deps = { ...w.deps, worktrees: gitWorktrees({ git: counting }), repos: { locate: async () => ok(work) } }
    const calls = () => readFileSync(log, 'utf8').trim().split('\n')

    expect(await sweepKeptWorktrees(deps, undefined, 'r1')).toEqual({ looked: 2, removed: 0 })
    expect(calls().filter((line) => line.includes(' fetch '))).toHaveLength(1)
    writeFileSync(log, '')
    expect(await sweepKeptWorktrees(deps, undefined, 'r1')).toEqual({ looked: 2, removed: 0 })
    const second = calls()
    expect(second.filter((line) => line.includes(' fetch '))).toHaveLength(1)
    expect(second.filter((line) => !/ (fetch|symbolic-ref|rev-parse) /.test(line))).toEqual([])
  })

  test('the sweep takes a squash-merged tree with a merge of the base in it once its own commits are recorded', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-squash-'))
    const sh = async (cwd: string, ...args: string[]) =>
      (await Bun.$`git -C ${cwd} -c user.name=t -c user.email=t@example.com ${args}`.quiet()).text().trim()
    const origin = join(root, 'origin.git')
    const work = join(root, 'work')
    const tree = join(root, 'tree')
    await Bun.$`git init -q --bare -b master ${origin}`.quiet()
    await Bun.$`git init -q -b master ${work}`.quiet()
    await sh(work, 'commit', '-q', '--allow-empty', '-m', 'init')
    await sh(work, 'remote', 'add', 'origin', origin)
    await sh(work, 'push', '-q', 'origin', 'master')
    await sh(work, 'worktree', 'add', '-q', '-b', 'factory/1-1', tree, 'origin/master')
    writeFileSync(join(tree, 'own.txt'), 'one\n')
    await sh(tree, 'add', '.')
    await sh(tree, 'commit', '-q', '-m', 'own')
    const own = await sh(tree, 'rev-parse', 'HEAD')
    writeFileSync(join(work, 'own.txt'), 'squashed\n')
    await sh(work, 'add', '.')
    await sh(work, 'commit', '-q', '-m', 'squash')
    const squash = await sh(work, 'rev-parse', 'HEAD')
    await sh(work, 'push', '-q', 'origin', 'master')
    await sh(tree, 'merge', '-q', '--no-edit', '-X', 'ours', 'origin/master')

    const { issue, effect } = await closedLead()
    w.worktrees.removal = { kept: 'its commits are not on origin/master', path: tree, unlanded: true }
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'stop' }, actor: 'owner' })
    const commits = { commits: [squash], branchCommits: [own] } as unknown as CommitsEvidence
    const uow: typeof w.deps.uow = {
      ...w.deps.uow,
      run: (work) =>
        w.deps.uow.run((stores) =>
          work({
            ...stores,
            quality: {
              ...stores.quality,
              lastShip: () => Promise.resolve({ eventKey: 'shipped:kept' as Key, at: new Date(), commits }),
            },
          }),
        ),
    }
    const deps = { ...w.deps, uow, worktrees: gitWorktrees(), repos: { locate: async () => ok(work) } }
    expect(await sweepKeptWorktrees(deps)).toEqual({ looked: 1, removed: 1 })
  })

  test('the sweep skips a tree only unlanded commits keep until a tip or the revision moves', async () => {
    const { issue, effect } = await closedLead()
    const tmp = mkdtempSync(join(tmpdir(), 'kept-'))
    w.worktrees.removal = { kept: 'its commits are not on origin/master', path: tmp, unlanded: true }
    expect((await finalizeLead(w.deps, effect)).ok).toBe(true)
    await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'stop' }, actor: 'owner' })
    const before = w.worktrees.removed.length
    const looks = () => w.worktrees.removed.length - before
    const fetches = w.worktrees.refreshed.length

    await sweepKeptWorktrees(w.deps, undefined, 'r1')
    await sweepKeptWorktrees(w.deps, undefined, 'r1')
    expect(looks()).toBe(1)
    expect(w.worktrees.removed.at(-1)).toMatchObject({ fetched: true })
    expect(w.worktrees.refreshed.length - fetches).toBe(2)

    w.worktrees.head = 'c'.repeat(40)
    await sweepKeptWorktrees(w.deps, undefined, 'r1')
    expect(looks()).toBe(2)
    await sweepKeptWorktrees(w.deps, undefined, 'r2')
    expect(looks()).toBe(3)

    // kept for another reason: looked at every time
    w.worktrees.removal = { kept: 'it has uncommitted changes', path: tmp }
    await sweepKeptWorktrees(w.deps, undefined, 'r3')
    await sweepKeptWorktrees(w.deps, undefined, 'r3')
    expect(looks()).toBe(5)
  })
})

describe('the archive tidy', () => {
  const tick = (memory: ReturnType<typeof archiveTidyMemory>) =>
    leadTick({
      leads: w.deps,
      ports: leadPorts(w.deps) as never,
      replaySpool: async () => ({ lines: 0, files: 0 }),
      apiErrorMemory: apiErrorMemory(),
      archiveTidy: memory,
    })

  test('the tick starts it an hour after the boot, and once however many ticks follow within the hour', async () => {
    const memory = archiveTidyMemory(w.clock.now())
    await tick(memory)
    expect(w.transcripts.tidied).toBe(0)
    w.clock.advance(3_600_000)
    await tick(memory)
    w.clock.advance(3_599_000)
    await tick(memory)
    expect(w.transcripts.tidied).toBe(1)
    w.clock.advance(1_000)
    await tick(memory)
    expect(w.transcripts.tidied).toBe(2)
  })

  test('a failed one is reported and fails nothing', async () => {
    const memory = archiveTidyMemory(w.clock.now())
    w.transcripts.tidyError = portError('gone', 'transcript archive tidy: disk said no')
    w.clock.advance(3_600_000)
    const reported = spyOn(console, 'error')
    try {
      expect((await tick(memory)).ok).toBe(true)
      expect(String(reported.mock.calls.flat())).toContain('disk said no')
    } finally {
      reported.mockRestore()
    }
  })
})
