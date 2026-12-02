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

/** the readers a test scripts: the metered spend (null: no snapshot) and whether the open seat is not shown worse */
let spend: number | null
let gate: boolean
beforeEach(async () => {
  await w.reset()
  spend = 120
  gate = true
  w.deps.openSeat = { spend: async () => spend, gate: async () => gate }
})

const effect = (issue: IssueId, attempt = 1) => {
  const e = startLeadEffect(issue, attempt)
  if (e.kind !== 'start_lead') throw new Error('not a start_lead')
  return { ...e, issueId: issue }
}

/** a docs Issue: the light rule names it whatever else holds */
const docs = () => w.admitted([], undefined, 'docs')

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

  test('a lead on the open seat is moved up like a light one: the rule travels with it', () => {
    expect(stepOf({ role: 'open', rule: 'kind:docs' })).toBe('light')
  })
})

describe('seatOf', () => {
  test('a light Issue of an open project starts on the open row, keeping the rule name', async () => {
    const seat = await seatOfIssue(await docs())
    expect(seat).toEqual(
      ok({ tier: 'open' as const, effort: 'high' as const, program: 'opencode', role: 'open', rule: 'kind:docs' }),
    )
  })

  test('a work project, a stale snapshot, a spend of 400, a gate shown worse: light', async () => {
    const issue = await docs()
    const light = ok({ tier: 'haiku' as const, effort: 'high' as const, role: 'light', rule: 'kind:docs' })
    w.workProject = true
    expect(await seatOfIssue(issue)).toEqual(light)
    w.workProject = false
    spend = null
    expect(await seatOfIssue(issue)).toEqual(light)
    spend = 400
    expect(await seatOfIssue(issue)).toEqual(light)
    spend = 399
    gate = false
    expect(await seatOfIssue(issue)).toEqual(light)
    gate = true
    expect(await seatOfIssue(issue)).toMatchObject({ value: { role: 'open' } })
  })

  test('with no readers, or no place, the light row as before', async () => {
    const issue = await docs()
    delete w.deps.openSeat
    expect(await seatOfIssue(issue)).toMatchObject({ value: { role: 'light' } })
  })
})

describe('start_lead on the open seat', () => {
  test('starts the OpenCode program on the open tier and records the seat with the rule', async () => {
    const issue = await docs()
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'open', effort: 'high', program: 'opencode' })
    const [started] = await w.db
      .sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'lead_started'`
    expect(started.payload.seat).toMatchObject({ role: 'open', rule: 'kind:docs', program: 'opencode' })
  })

  test('a third lead while two OpenCode leads run starts light; the attempt itself is not counted', async () => {
    const [first, second, third] = [await docs(), await docs(), await docs()]
    expect((await startLead(w.deps, effect(first))).ok).toBe(true)
    expect((await startLead(w.deps, effect(second))).ok).toBe(true)
    expect(w.terminals.started.map((t) => t.tier)).toEqual(['open', 'open'])
    // the first lead's start replayed after a crash decides again without counting itself
    expect(await seatOfIssue(first)).toMatchObject({ value: { role: 'open' } })
    expect((await startLead(w.deps, effect(third))).ok).toBe(true)
    expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'haiku', effort: 'high' })
  })

  test('a struggling open-seat lead moves up once: the next lead starts on the lead row', async () => {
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
