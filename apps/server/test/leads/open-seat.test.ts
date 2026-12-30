import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSpend } from '../../src/adapters/leads/spend.ts'
import { loadIssue } from '../../src/app/leads.ts'
import { NO_ORIGIN, seatOf, startLead } from '../../src/app/leads-start.ts'
import {
  OPEN_MAX_LEADS,
  OPEN_SPEND_CEILING_USD,
  type Rung,
  startsOpen,
  stepOf,
  type OpenFacts,
} from '../../src/domains/leads/light.ts'
import { startLead as startLeadEffect } from '../../src/domains/work/effects.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, type World } from './world.ts'

let w: World
beforeAll(async () => {
  w = await startWorld()
})
afterAll(async () => {
  await w.db.stop()
})

/** the readers a test scripts: the metered spend (null: no snapshot), whether the open seat of each rung is not shown worse, and the Claude accounts */
let spend: number | null
let gate: Record<Rung, boolean>
let short: boolean
beforeEach(async () => {
  await w.reset()
  spend = 120
  gate = { light: true, lead: true, strong: true }
  short = false
  w.deps.openSeat = { spend: async () => spend, gate: async (rung) => gate[rung], claudeShort: async () => short }
})

const effect = (issue: IssueId, attempt = 1) => {
  const e = startLeadEffect(issue, attempt)
  if (e.kind !== 'start_lead') throw new Error('not a start_lead')
  return { ...e, issueId: issue }
}

/** a docs Issue: the light rule names it whatever else holds */
const docs = () => w.admitted([], undefined, 'docs')

/** an Issue with no filed seat that the light rule does not name: it starts on the lead row */
const feature = () => w.admitted([])

const seatOfIssue = async (id: IssueId, attempt = 1) => {
  const loaded = await w.deps.uow.run(async ({ work }) => ok(await loadIssue(work, id)))
  if (!loaded.ok || !loaded.value) throw new Error('no Issue')
  return seatOf(w.deps, loaded.value.issue, NO_ORIGIN, { repo: 'example', attempt })
}

const open: OpenFacts = { work: false, gateWorse: false, running: 0, spendUsd: 120 }

describe('startsOpen', () => {
  test('holds only when every condition does', () => {
    expect(startsOpen(open)).toBe(true)
    expect(startsOpen({ ...open, work: true })).toBe(false)
    expect(startsOpen({ ...open, gateWorse: true })).toBe(false)
    expect(startsOpen({ ...open, running: OPEN_MAX_LEADS })).toBe(false)
    expect(startsOpen({ ...open, running: OPEN_MAX_LEADS - 1 })).toBe(true)
  })

  test('the credit ends at 400 dollars, and a missing or stale snapshot is no credit', () => {
    expect(startsOpen({ ...open, spendUsd: OPEN_SPEND_CEILING_USD - 0.01 })).toBe(true)
    expect(startsOpen({ ...open, spendUsd: OPEN_SPEND_CEILING_USD })).toBe(false)
    expect(startsOpen({ ...open, spendUsd: null })).toBe(false)
  })

  test('FACTORY_OPEN_WHEN=claude-short needs the Claude accounts short; always does not read them', () => {
    expect(startsOpen({ ...open, when: 'always' })).toBe(true)
    expect(startsOpen({ ...open, when: 'claude-short' })).toBe(false)
    expect(startsOpen({ ...open, when: 'claude-short', claudeShort: false })).toBe(false)
    expect(startsOpen({ ...open, when: 'claude-short', claudeShort: true })).toBe(true)
  })

  test('a lead on an open row is moved up like its Claude row: light to the lead row, lead to the strong row', () => {
    expect(stepOf({ role: 'open-light', rule: 'kind:docs' })).toBe('light')
    expect(stepOf({ role: 'open-lead', moveUp: true })).toBe('lead')
    expect(stepOf({ role: 'open-strong' })).toBeNull()
  })
})

describe('seatOf', () => {
  const lead = ok({ tier: 'sonnet' as const, effort: 'high' as const, role: 'lead', rule: null })

  test('a light Issue of an open project starts on the open-light row, keeping the rule name', async () => {
    const seat = await seatOfIssue(await docs())
    expect(seat).toEqual(
      ok({
        tier: 'open-light' as const,
        effort: 'high' as const,
        program: 'opencode',
        role: 'open-light',
        rule: 'kind:docs',
      }),
    )
  })

  test('a lead on a lead host never takes the open seat: its program has no container there', async () => {
    const loaded = await w.deps.uow.run(async ({ work }) => ok(await loadIssue(work, await docs())))
    if (!loaded.ok || !loaded.value) throw new Error('no Issue')
    const seat = await seatOf(w.deps, loaded.value.issue, NO_ORIGIN, { repo: 'example', attempt: 1, onHost: true })
    expect(seat).toMatchObject({ ok: true, value: { role: 'light', rule: 'kind:docs' } })
  })

  test('a lead-row Issue of an open project starts on the open-lead row, asking for the move-up', async () => {
    expect(await seatOfIssue(await feature())).toEqual(
      ok({
        tier: 'open-lead' as const,
        effort: 'high' as const,
        program: 'opencode',
        role: 'open-lead',
        rule: null,
        moveUp: true as const,
      }),
    )
  })

  test('a filed strong seat starts on open-strong; any other filed seat stays where it was filed', async () => {
    expect(await seatOfIssue(await w.admitted([], { tier: 'opus', effort: 'high', role: 'strong' }))).toEqual(
      ok({
        tier: 'open-strong' as const,
        effort: 'high' as const,
        program: 'opencode',
        role: 'open-strong',
        rule: null,
      }),
    )
    expect(await seatOfIssue(await w.admitted([], { tier: 'sonnet', effort: 'high', role: 'lead' }))).toEqual(
      ok({ tier: 'sonnet' as const, effort: 'high' as const, role: 'lead', rule: null }),
    )
    expect(await seatOfIssue(await w.admitted([], { tier: 'opus', effort: 'high' }))).toEqual(
      ok({ tier: 'opus' as const, effort: 'high' as const, role: undefined, rule: null }),
    )
  })

  test('a seat filed on tier open reads as open-light', async () => {
    const seat = await seatOfIssue(await w.admitted([], { tier: 'open', effort: 'high', role: 'open' }))
    expect(seat).toEqual(
      ok({ tier: 'open-light' as const, effort: 'high' as const, role: 'open-light', program: 'opencode', rule: null }),
    )
  })

  test('a work project, a stale snapshot, a spend of 400, a gate shown worse: the Claude row of the rung', async () => {
    const issue = await docs()
    const feat = await feature()
    const strong = await w.admitted([], { tier: 'opus', effort: 'high', role: 'strong' })
    const light = ok({ tier: 'haiku' as const, effort: 'high' as const, role: 'light', rule: 'kind:docs' })
    const claude = async () => [await seatOfIssue(issue), await seatOfIssue(feat), await seatOfIssue(strong)]
    const onClaude = [light, lead, ok({ tier: 'opus' as const, effort: 'high' as const, role: 'strong', rule: null })]
    w.workProject = true
    expect(await claude()).toEqual(onClaude)
    w.workProject = false
    spend = null
    expect(await claude()).toEqual(onClaude)
    spend = 400
    expect(await claude()).toEqual(onClaude)
    spend = 399
    gate = { light: false, lead: false, strong: false }
    expect(await claude()).toEqual(onClaude)
    // the gate is read per rung: one rung shown worse leaves the others open
    gate = { light: true, lead: false, strong: true }
    expect(await claude()).toEqual([
      expect.objectContaining({ value: expect.objectContaining({ role: 'open-light' }) }),
      lead,
      expect.objectContaining({ value: expect.objectContaining({ role: 'open-strong' }) }),
    ])
    gate = { light: true, lead: true, strong: true }
    expect(await seatOfIssue(feat)).toMatchObject({ value: { role: 'open-lead' } })
  })

  test('with no readers, or no place, the Claude row as before', async () => {
    const [issue, feat] = [await docs(), await feature()]
    delete w.deps.openSeat
    expect(await seatOfIssue(issue)).toMatchObject({ value: { role: 'light' } })
    expect(await seatOfIssue(feat)).toEqual(lead)
  })

  test('FACTORY_OPEN_WHEN=claude-short: no Issue starts open until every Claude account is short', async () => {
    const [issue, feat] = [await docs(), await feature()]
    const readers = { spend: async () => spend, gate: async (rung: Rung) => gate[rung], when: 'claude-short' as const }
    w.deps.openSeat = { ...readers, claudeShort: async () => short }
    short = false
    expect(await seatOfIssue(issue)).toMatchObject({ value: { role: 'light' } })
    expect(await seatOfIssue(feat)).toEqual(lead)
    short = true
    expect(await seatOfIssue(issue)).toMatchObject({ value: { role: 'open-light' } })
    expect(await seatOfIssue(feat)).toMatchObject({ value: { role: 'open-lead' } })
    // a reading that fails is not short
    w.deps.openSeat = { ...readers, claudeShort: async () => Promise.reject(new Error('down')) }
    expect(await seatOfIssue(feat)).toEqual(lead)
  })
})

describe('start_lead on the open seat', () => {
  test('a light Issue starts OpenCode on --tier open-light and records the seat with the rule', async () => {
    const issue = await docs()
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'open-light', effort: 'high', program: 'opencode' })
    const [started] = await w.db
      .sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'lead_started'`
    expect(started.payload.seat).toMatchObject({ role: 'open-light', rule: 'kind:docs', program: 'opencode' })
  })

  test('a lead-row Issue starts OpenCode on --tier open-lead, told it hands over to the strong row', async () => {
    const issue = await feature()
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'open-lead', effort: 'high', program: 'opencode' })
    expect(w.terminals.started[0]?.prompt).toContain('--out-of-depth')
    expect(w.terminals.started[0]?.prompt).toContain('strong')
    const [started] = await w.db
      .sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'lead_started'`
    expect(started.payload.seat).toMatchObject({ role: 'open-lead', moveUp: true, program: 'opencode' })
    expect(started.payload.seat).not.toHaveProperty('rule')
  })

  test('a filed strong seat starts OpenCode on --tier open-strong', async () => {
    const issue = await w.admitted([], { tier: 'opus', effort: 'high', role: 'strong' })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'open-strong', effort: 'high', program: 'opencode' })
  })

  test('a third lead while two OpenCode leads run starts on the Claude row; the attempt itself is not counted', async () => {
    const [first, second, third] = [await docs(), await feature(), await feature()]
    expect((await startLead(w.deps, effect(first))).ok).toBe(true)
    expect((await startLead(w.deps, effect(second))).ok).toBe(true)
    expect(w.terminals.started.map((t) => t.tier)).toEqual(['open-light', 'open-lead'])
    // the first lead's start replayed after a crash decides again without counting itself
    expect(await seatOfIssue(first)).toMatchObject({ value: { role: 'open-light' } })
    expect((await startLead(w.deps, effect(third))).ok).toBe(true)
    expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'sonnet', effort: 'high' })
  })

  test('a struggling open-light lead moves up once: the next lead starts on the lead row, not open-lead', async () => {
    const issue = await docs()
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    await w.event(issue, 'moved_up:1', {
      kind: 'moved_up',
      payload: { attempt: 1, why: 'the light lead stalled 2 times' },
      actor: 'factory',
    })
    await w.event(issue, 'admitted:2', { kind: 'admitted', payload: {}, actor: 'factory' })
    expect((await startLead(w.deps, effect(issue, 2))).ok).toBe(true)
    expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'sonnet', effort: 'high' })
    expect(w.terminals.started.at(-1)?.program).toBeUndefined()
  })

  test('a struggling open-lead lead moves up once: the next lead starts on the Claude strong row', async () => {
    const issue = await feature()
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    await w.event(issue, 'moved_up:1', {
      kind: 'moved_up',
      payload: { attempt: 1, why: 'the lead stalled 2 times', to: 'strong', ask: 1 },
      actor: 'factory',
    })
    await w.event(issue, 'admitted:2', { kind: 'admitted', payload: {}, actor: 'factory' })
    expect((await startLead(w.deps, effect(issue, 2))).ok).toBe(true)
    expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'opus', effort: 'high' })
    expect(w.terminals.started.at(-1)?.program).toBeUndefined()
  })
})

describe('the spend snapshot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spend-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const NOW = new Date('2026-12-02T12:00:00Z')
  const put = (name: string, body: unknown) => {
    const path = join(dir, name)
    writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body))
    return path
  }
  const snap = (over: Record<string, unknown> = {}) => ({
    schema: 1,
    fetched_at: new Date(NOW.getTime() - 3_600_000).toISOString(),
    rolling30_usd: 24.5,
    ...over,
  })

  test('a fresh snapshot reads its rolling 30-day dollars', async () => {
    expect(await readSpend(NOW, put('ok.json', snap()))).toBe(24.5)
  })

  test('missing, malformed, wrong schema, from the future, older than 48 hours or negative: no credit', async () => {
    expect(await readSpend(NOW, join(dir, 'absent.json'))).toBeNull()
    expect(await readSpend(NOW, put('bad.json', 'not json'))).toBeNull()
    expect(await readSpend(NOW, put('schema.json', snap({ schema: 2 })))).toBeNull()
    expect(await readSpend(NOW, put('future.json', snap({ fetched_at: '2026-12-03T12:00:00Z' })))).toBeNull()
    expect(await readSpend(NOW, put('old.json', snap({ fetched_at: '2026-11-30T11:00:00Z' })))).toBeNull()
    expect(await readSpend(NOW, put('neg.json', snap({ rolling30_usd: -1 })))).toBeNull()
    expect(await readSpend(NOW, put('nan.json', snap({ rolling30_usd: 'x' })))).toBeNull()
  })
})
