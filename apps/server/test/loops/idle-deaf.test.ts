import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { SpoolLine } from '@software-factory/contract/spool'
import { postgresLeadStore } from '../../src/adapters/leads/store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { recordHook } from '../../src/app/leads-hooks.ts'
import { startLead } from '../../src/app/leads-start.ts'
import {
  answerStartQuestion,
  nudgeIdle,
  stallUnstarted,
  type StewardDeps,
  type StewardPass,
} from '../../src/app/loops/steward.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import { DEFAULT_STEWARD_RULES } from '../../src/domains/planning/stall.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { leadKey } from '../../src/domains/leads/names.ts'
import { ok } from '../../src/kernel/result.ts'
import { loopReads } from '../../src/read/loops.ts'
import { BASE, startWorld, type World } from '../leads/world.ts'

/* A lead that hears nothing: its screen first, and after its notes brought no turn it is stalled, not running. */
let w: World
const minutes = (n: number) => n * 60_000

beforeAll(async () => {
  w = await startWorld()
})
afterAll(async () => {
  await w.db.stop()
})
beforeEach(async () => {
  await w.reset()
})

/** A working Issue whose lead's one turn ended at the start of the clock. */
async function quiet(): Promise<IssueId> {
  const issue = await w.admitted()
  const lead = leadKey(issue, 1)
  await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
  let n = 0
  for (const kind of ['session_started', 'turn_started', 'turn_ended'] as const) {
    const line: SpoolLine = {
      key: `${lead}:${kind}:${n}`,
      session: lead,
      kind,
      at: new Date(BASE + n++ * 1000).toISOString(),
    }
    await recordHook(w.deps, line)
  }
  return issue
}
/** The note is delivered: the tick that types it is not run here, and an open one would hold the lead for a place. */
const delivered = () => w.db.sql`UPDATE factory.issue_effects SET done_at = now() WHERE kind = 'note_lead'`

const depsOf = (ended: string[], answers: boolean): StewardDeps =>
  ({
    clock: w.deps.clock,
    ids: w.deps.ids,
    uow: postgresUnitOfWork(w.db.sql, (tx) => ({
      work: postgresWorkStore(tx),
      leads: postgresLeadStore(tx),
      loopReads: loopReads(tx),
    })),
    rules: DEFAULT_STEWARD_RULES,
    slots: async () => ok([]),
    ciLive: { running: async () => ok(false) },
    mergeLine: { waiting: async () => ok(false) },
    answerStart: async () => ok(answers),
    endSession: async (lead: string) => {
      ended.push(lead)
      return ok(undefined)
    },
  }) as unknown as StewardDeps

const pass = (): StewardPass => ({
  looked: 0,
  quiet: 0,
  woken: 0,
  requeued: 0,
  asked: 0,
  errands: 0,
  dropped: 0,
  settled: 0,
  noted: 0,
  deferred: 0,
  claimStalls: 0,
  problems: [],
})

const state = async (issue: IssueId) => {
  const [row] = await w.db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issue}`
  return [row?.state, row?.wait_reason]
}

test('notes that bring no turn lead to a stall and the session is ended for a new start', async () => {
  const issue = await quiet()
  const ended: string[] = []
  const deps = depsOf(ended, false)
  for (const wait of [minutes(11), minutes(11)]) {
    w.clock.advance(wait)
    const counted = pass()
    await nudgeIdle(deps, issue, counted)
    await delivered()
    expect(counted).toMatchObject({ woken: 1, problems: [] })
  }
  w.clock.advance(minutes(39))
  const counted = pass()
  await nudgeIdle(deps, issue, counted)
  expect(counted.problems).toEqual([])
  expect(await state(issue)).toEqual(['waiting', 'unreported'])
  expect(ended).toEqual([leadKey(issue, 1)])
})

test('a start question is answered whatever the lead’s age, and the Issue says so', async () => {
  const issue = await quiet()
  const counted = pass()
  await answerStartQuestion(depsOf([], true), issue, counted)
  expect(counted).toMatchObject({ noted: 1, problems: [] })
  const notes = await w.db.sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'noted'`
  expect(JSON.stringify(notes)).toContain('start question')
  await answerStartQuestion(depsOf([], true), issue, counted)
  expect(counted).toMatchObject({ noted: 1, problems: [] })
})

test('a lead still blocked with no first turn is stalled within ten minutes and its session ended', async () => {
  const issue = await w.admitted()
  await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
  const ended: string[] = []
  let blocked = false
  const deps = { ...depsOf(ended, false), blockedUnstarted: async () => ok(blocked) }
  const counted = pass()
  w.clock.advance(minutes(9))
  await stallUnstarted(deps, issue, counted)
  expect(await state(issue)).toEqual(['working', null])
  blocked = true
  await stallUnstarted(deps, issue, counted)
  expect(counted).toMatchObject({ noted: 1, problems: [] })
  expect(await state(issue)).toEqual(['waiting', 'unreported'])
  expect(ended).toEqual([leadKey(issue, 1)])
})

test('a blocked terminal is left alone before its time, and after a first turn', async () => {
  const deps = { ...depsOf([], false), blockedUnstarted: async () => ok(true) }
  const young = await w.admitted()
  await startLead(w.deps, { ...startEffect(young, 1), issueId: young } as never)
  w.clock.advance(minutes(7))
  await stallUnstarted(deps, young, pass())
  expect(await state(young)).toEqual(['working', null])
  await w.reset()
  const heard = await quiet()
  w.clock.advance(minutes(30))
  await stallUnstarted(deps, heard, pass())
  expect(await state(heard)).toEqual(['working', null])
})
