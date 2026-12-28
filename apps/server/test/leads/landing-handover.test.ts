import { dayWords } from '@software-factory/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { ResolvedSeat } from '@software-factory/contract'
import { handOverLanding } from '../../src/app/landing-handover.ts'
import { finalizeLead } from '../../src/app/leads-finalize.ts'
import { noteLead } from '../../src/app/leads-note.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { blockIssue } from '../../src/app/leads-verbs.ts'
import {
  type Effect,
  type EffectKind,
  type EffectOf,
  finalize as finalizeEffect,
  noteLead as noteEffect,
  startLead as startEffect,
} from '../../src/domains/work/effects.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { readSetByYou, settingsModel } from '../../src/read/set-by-you.ts'
import { startWorld, type World } from './world.ts'

/**
 * The landing handover: `factory land` of a lead above the light row hands the Issue to a light session in the same
 * worktree, once, and a session that cannot land gives it back to the seat it came from. Real tables, fake ports.
 */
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
  if (effect.kind !== kind) throw new Error(`not a ${kind}: ${effect.kind}`)
  return { ...effect, issueId } as EffectOf<K> & { issueId: IssueId }
}

const start = (issue: IssueId, attempt: number) =>
  startLead(w.deps, asEffect(startEffect(issue, attempt), 'start_lead', issue))

const lead = async (seat?: ResolvedSeat, kind: 'bug' | 'docs' = 'bug') => {
  const issue = await w.admitted([], seat, kind)
  expect((await start(issue, 1)).ok).toBe(true)
  return issue
}

/** The next admission and its start, as capacity and the outbox make them. */
const next = async (issue: IssueId, attempt: number) => {
  await w.event(issue, `admitted:${attempt}`, { kind: 'admitted', payload: {}, actor: 'factory' })
  expect((await start(issue, attempt)).ok).toBe(true)
  return w.terminals.started.at(-1)
}

const handOver = async (issue: IssueId, attempt: number) => {
  const answer = await handOverLanding(w.deps, { issueId: issue, attempt })
  if (!answer.ok) throw new Error(JSON.stringify(answer.error))
  return answer.value.handedOver
}

const events = async (issue: IssueId) =>
  (
    await w.db.sql`
      SELECT payload FROM factory.issue_events
      WHERE issue_id = ${issue} AND kind = 'handed_over' AND result = 'applied' ORDER BY version`
  ).map((row: { payload: unknown }) => row.payload)

const openEffects = async (issue: IssueId) =>
  (await w.db.sql`
    SELECT kind, payload FROM factory.issue_effects
    WHERE issue_id = ${issue} AND cancelled_at IS NULL AND kind <> 'start_lead' ORDER BY version, position`) as {
    kind: string
    payload: Record<string, unknown>
  }[]

describe('the first entry into the merge window', () => {
  test('a lead-row lead hands the landing to one light session, in its worktree and branch, with its handover', async () => {
    const issue = await lead()
    const first = w.terminals.started[0]
    expect(await handOver(issue, 1)).toBe(true)
    expect(await events(issue)).toEqual([{ attempt: 1, why: 'factory land reached the merge window', ask: 1 }])
    const [ask, end] = await openEffects(issue)
    expect(ask?.kind).toBe('note_lead')
    expect(end).toMatchObject({ kind: 'finalize', payload: { attempt: 1, keep: 1 } })

    const version = Number(ask?.payload.version)
    await noteLead(w.deps, asEffect(noteEffect(issue, 1, version, version), 'note_lead', issue))
    expect(w.terminals.typed[0]?.text).toContain('a light session lands this Issue now')
    w.clock.advance(11 * 60_000)
    const finalized = await finalizeLead(w.deps, asEffect(finalizeEffect(issue, 1, version, true), 'finalize', issue))
    expect(finalized.ok).toBe(true)
    expect(w.worktrees.removed).toEqual([])

    const second = await next(issue, 2)
    expect(second).toMatchObject({ tier: 'haiku', effort: 'high', cwd: first?.cwd })
    expect(w.worktrees.created).toHaveLength(1)
    expect(second?.prompt).toContain('## Landing the work of attempt 1')
    expect(second?.prompt).toContain(`on branch \`factory/${issue.slice('issue_'.length)}-1\``)
    expect(second?.prompt).toContain('--hand-back --reason')
    expect(second?.prompt).not.toContain('## The previous attempt')
  })

  test('switched off, a new landing stays with its lead; one handed over before the switch is still told yes', async () => {
    const off = async (issue: IssueId) => {
      const answer = await handOverLanding({ ...w.deps, handsOver: false }, { issueId: issue, attempt: 1 })
      return answer.ok && answer.value.handedOver
    }
    const issue = await lead()
    expect(await off(issue)).toBe(false)
    expect(await events(issue)).toEqual([])
    expect(await handOver(issue, 1)).toBe(true)
    expect(await off(issue)).toBe(true)
  })

  test('a setting with an end is listed as set by the owner until that instant', async () => {
    const until = new Date('2027-01-04T00:00:00Z')
    const timed = [{ name: 'FACTORY_LANDING_HANDOVER', value: 'off', until, holds: 'Every lead lands its own work' }]
    const listed = async (at: number) =>
      settingsModel(await readSetByYou(w.db.sql, [], new Date(at), timed), { redact: true })
    expect(await listed(until.getTime() - 1000)).toMatchObject([
      {
        kind: 'setting',
        id: 'setting:FACTORY_LANDING_HANDOVER',
        title: `Every lead lands its own work until ${dayWords('2027-01-04')}, 00:00`,
        since: null,
        until: '2027-01-04T00:00:00.000Z',
      },
    ])
    expect(await listed(until.getTime())).toEqual([])
  })

  test('a second entry starts none: the same lead is told yes again, the light session no', async () => {
    const issue = await lead()
    expect(await handOver(issue, 1)).toBe(true)
    expect(await handOver(issue, 1)).toBe(true)
    await next(issue, 2)
    expect(await handOver(issue, 2)).toBe(false)
    expect(await events(issue)).toHaveLength(1)
    expect(w.terminals.started).toHaveLength(2)
  })

  test('a light-row lead keeps its own landing, by the light rule or by its filed seat', async () => {
    const ruled = await lead(undefined, 'docs')
    expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'haiku' })
    expect(await handOver(ruled, 1)).toBe(false)
    const filed = await lead({ tier: 'haiku', effort: 'high', role: 'light' })
    expect(await handOver(filed, 1)).toBe(false)
    expect(await events(filed)).toEqual([])
  })

  test('a lost light session is followed by another one, with the same handover and tree', async () => {
    const issue = await lead()
    await handOver(issue, 1)
    await next(issue, 2)
    await w.event(issue, 'gone:2', { kind: 'lead_gone', payload: { attempt: 2, detail: 'lost' }, actor: 'factory' })
    const third = await next(issue, 3)
    expect(third).toMatchObject({ tier: 'haiku' })
    expect(third?.prompt).toContain('## Landing the work of attempt 1')
    expect(w.worktrees.created).toHaveLength(1)
  })
})

describe('a hand-back', () => {
  const back = (issue: IssueId, attempt: number, call = 'h1') =>
    blockIssue(w.deps, issue, { attempt, reason: 'a conflict in the queue; tried a rebase', call, handBack: true })

  test('starts the earlier seat once, in the same tree, with the reason as its handover', async () => {
    const issue = await lead()
    const first = w.terminals.started[0]
    await handOver(issue, 1)
    await next(issue, 2)
    const given = await back(issue, 2)
    expect(given.ok && given.value.result).toBe('applied')

    const third = await next(issue, 3)
    expect(third).toMatchObject({ tier: 'sonnet', effort: 'high', cwd: first?.cwd })
    expect(third?.prompt).toContain('## Handed back from the landing')
    expect(third?.prompt).toContain('a conflict in the queue; tried a rebase')

    const again = await back(issue, 3, 'h2')
    expect(again.ok && again.value.result).toBe('refused')
    expect(await handOver(issue, 3)).toBe(false)
    expect(await events(issue)).toHaveLength(2)
  })

  test('a lead that got its landing back and is moved up leaves the next seat to the move-up', async () => {
    const issue = await lead({ tier: 'sonnet', effort: 'high', role: 'lead', moveUp: true })
    await handOver(issue, 1)
    await next(issue, 2)
    await back(issue, 2)
    await next(issue, 3)
    await blockIssue(w.deps, issue, { attempt: 3, reason: 'beyond me too', call: 'b3', outOfDepth: true })
    const fourth = await next(issue, 4)
    expect(fourth).toMatchObject({ tier: 'opus' })
    expect(fourth?.prompt).toContain('## Moved up from the lead row')
    expect(fourth?.prompt).not.toContain('## Handed back from the landing')
    expect(w.worktrees.created).toHaveLength(1)
  })

  test('is refused from a lead that took over no landing', async () => {
    const issue = await lead()
    const refused = await back(issue, 1)
    expect(refused.ok && refused.value.result).toBe('refused')
    expect(await events(issue)).toEqual([])
  })
})
