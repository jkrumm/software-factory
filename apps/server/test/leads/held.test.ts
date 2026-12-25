import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { SpoolLine } from '@software-factory/contract/spool'
import { recordingTelemetry } from 'basalt-server/test'
import { otelSink } from '../../src/adapters/otel/sink.ts'
import { installTelemetry, markActive, tracePass } from '../../src/kernel/telemetry.ts'
import {
  backgroundEnded,
  endSilentTurns,
  HELD_AFTER_MS,
  holdWalledLeads,
  SILENT_TURN_MS,
} from '../../src/app/leads-held.ts'
import { apiErrorMemory } from '../../src/app/leads-api-errors.ts'
import { leadPorts, leadTick } from '../../src/app/leads-tick.ts'
import type { QuiesceProcess } from '../../src/domains/leads/ports.ts'
import { recordHook } from '../../src/app/leads-hooks.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import { ok } from '../../src/kernel/result.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { BASE, startWorld, type World } from './world.ts'

let w: World

beforeAll(async () => {
  w = await startWorld()
})
afterAll(async () => {
  await w.db.stop()
})
// the host's process table the fake quiesce port answers with; null: unreadable
let table: QuiesceProcess[] | null
beforeEach(async () => {
  await w.reset()
  table = [{ pid: 10, ppid: 1, comm: 'claude', session: 'lead-1-1' }]
  w.deps.processTable = async () => table
})

async function running(): Promise<IssueId> {
  const issue = await w.admitted()
  await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
  return issue
}

let n = 0
const line = (kind: SpoolLine['kind'], secondsAfter: number, payload?: Record<string, unknown>): SpoolLine => ({
  key: `lead-1-1:${kind}:${n++}`,
  session: 'lead-1-1',
  kind,
  at: new Date(BASE + secondsAfter * 1000).toISOString(),
  ...(payload ? { payload } : {}),
})

const issueRow = async (issue: IssueId) => {
  const [row] = await w.db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issue}`
  return row
}

const afterHeld = HELD_AFTER_MS / 1000

describe('a turn the account wall refused', () => {
  test('a resumed message that starts a turn on a closed account and never ends is a wall stall, once', async () => {
    const issue = await running()
    await recordHook(w.deps, line('session_started', 1, { source: 'resume', claudeSessionId: 'c1' }))
    await recordHook(w.deps, line('turn_started', 2))
    w.windowReset = new Date(BASE + 3_600_000)
    w.clock.at_(2 + afterHeld + 1)
    expect(await holdWalledLeads(w.deps)).toBe(1)
    expect(await issueRow(issue)).toEqual({ state: 'waiting', wait_reason: 'wall' })
    expect(await holdWalledLeads(w.deps)).toBe(0)
  })

  test("a turn is not held while a tool runs in the lead's tree, or when the table cannot be read", async () => {
    const issue = await running()
    await recordHook(w.deps, line('turn_started', 2))
    w.windowReset = new Date(BASE + 3_600_000)
    w.clock.at_(2 + afterHeld + 1)
    table = [
      { pid: 10, ppid: 1, comm: 'claude', session: 'lead-1-1' },
      { pid: 11, ppid: 10, comm: 'zsh', session: 'lead-1-1' },
    ]
    expect(await holdWalledLeads(w.deps)).toBe(0)
    table = null
    expect(await holdWalledLeads(w.deps)).toBe(0)
    expect(await issueRow(issue)).toEqual({ state: 'working', wait_reason: null })
  })

  test('a lead of a program with no limit stop runs on no account window and is never held', async () => {
    const issue = await running()
    await recordHook(w.deps, line('turn_started', 2))
    await w.db.sql`UPDATE factory.lead_attempts SET program = 'opencode' WHERE issue_id = ${issue}`
    w.deps.programTraits = (id) => (id === 'opencode' ? { events: ['turn_started', 'turn_ended'] } : undefined)
    w.windowReset = new Date(BASE + 3_600_000)
    w.clock.at_(2 + afterHeld + 1)
    expect(await holdWalledLeads(w.deps)).toBe(0)
    expect(await issueRow(issue)).toEqual({ state: 'working', wait_reason: null })
    w.deps.programTraits = undefined
  })

  test('the pass span says what the spool, the follow and the outbox took', async () => {
    const recording = recordingTelemetry()
    const restore = installTelemetry(otelSink())
    try {
      await tracePass('leads', () =>
        leadTick({
          leads: w.deps,
          ports: leadPorts(w.deps) as never,
          replaySpool: async () => {
            markActive()
            return { lines: 0, files: 7 }
          },
          apiErrorMemory: apiErrorMemory(),
        }),
      )
      const attributes = recording.spans.find((s) => s.name === 'loop.leads')?.attributes
      expect(attributes).toMatchObject({ 'spool.files': 7 })
      for (const name of ['spool.ms', 'follow.ms', 'outbox.ms']) expect(attributes?.[name]).toBeGreaterThanOrEqual(0)
    } finally {
      restore()
      recording.stop()
    }
  })

  test('the lead tick finds a held lead', async () => {
    const issue = await running()
    await recordHook(w.deps, line('turn_started', 2))
    w.windowReset = new Date(BASE + 3_600_000)
    w.clock.at_(2 + afterHeld + 1)
    await leadTick({
      leads: w.deps,
      ports: leadPorts(w.deps) as never,
      replaySpool: async () => ({ lines: 0, files: 0 }),
      apiErrorMemory: apiErrorMemory(),
    })
    expect(await issueRow(issue)).toEqual({ state: 'waiting', wait_reason: 'wall' })
  })

  test('a turn that has not been silent for long, or an account that is open, is left working', async () => {
    const issue = await running()
    await recordHook(w.deps, line('turn_started', 2))
    w.windowReset = new Date(BASE + 3_600_000)
    w.clock.at_(2 + afterHeld - 1)
    expect(await holdWalledLeads(w.deps)).toBe(0)
    w.windowReset = null
    w.clock.at_(2 + afterHeld + 1)
    expect(await holdWalledLeads(w.deps)).toBe(0)
    expect(await issueRow(issue)).toEqual({ state: 'working', wait_reason: null })
  })

  test('an account the factory closed below its own limit is no wall: the quiet turn is a lead working', async () => {
    const issue = await running()
    await recordHook(w.deps, line('turn_started', 2))
    w.windowReset = new Date(BASE + 3_600_000)
    w.windowSpent = false
    w.clock.at_(2 + afterHeld + 1)
    expect(await holdWalledLeads(w.deps)).toBe(0)
    expect(await issueRow(issue)).toEqual({ state: 'working', wait_reason: null })
    w.windowSpent = true
    expect(await holdWalledLeads(w.deps)).toBe(1)
  })

  test('a lead that is idle at its prompt is not held, and the turn that starts later wakes the stall', async () => {
    const issue = await running()
    await recordHook(w.deps, line('turn_started', 2))
    await recordHook(w.deps, line('turn_ended', 3))
    w.windowReset = new Date(BASE + 3_600_000)
    w.clock.at_(3 + afterHeld + 1)
    expect(await holdWalledLeads(w.deps)).toBe(0)

    await recordHook(w.deps, line('turn_started', 400))
    w.clock.at_(400 + afterHeld + 1)
    expect(await holdWalledLeads(w.deps)).toBe(1)
    expect(await issueRow(issue)).toEqual({ state: 'waiting', wait_reason: 'wall' })
    w.clock.at_(400 + afterHeld + 60)
    expect(await recordHook(w.deps, line('turn_started', 400 + afterHeld + 60))).toEqual({
      ok: true,
      value: { recorded: true, reacted: 'woken' },
    })
    expect(await issueRow(issue)).toEqual({ state: 'working', wait_reason: null })
  })
})

describe('a turn whose end was lost', () => {
  const silentAfter = SILENT_TURN_MS / 1000
  // the transcript's last write the fake tails answer with; null: not a transcript
  let written: Date | null

  async function openTurn(): Promise<void> {
    await running()
    await recordHook(w.deps, line('session_started', 1, { source: 'startup', transcriptPath: '/data/ses_a.db' }))
    await recordHook(w.deps, line('turn_started', 2))
    written = new Date(BASE + 2_000)
    w.deps.apiErrors = {
      tails: { lastWrite: async () => ok(written), apiError: async () => ok(null) },
    } as unknown as NonNullable<typeof w.deps.apiErrors>
  }

  test('a turn with no hook event and no transcript write for hours is ended once, so the lead reads idle', async () => {
    await openTurn()
    w.clock.at_(2 + silentAfter + 1)
    expect(await endSilentTurns(w.deps)).toBe(1)
    const [row] = await w.db.sql`SELECT kind FROM factory.lead_hook_events WHERE key = 'lead-1-1:turn_ended:1:silent'`
    expect(row).toEqual({ kind: 'turn_ended' })
    expect(await endSilentTurns(w.deps)).toBe(0)
  })

  test('a young turn, a transcript written since, or one that cannot be read is left working', async () => {
    await openTurn()
    w.clock.at_(2 + silentAfter - 1)
    expect(await endSilentTurns(w.deps)).toBe(0)
    w.clock.at_(2 + silentAfter + 1)
    written = new Date(BASE + (silentAfter - 60) * 1000)
    expect(await endSilentTurns(w.deps)).toBe(0)
    written = null
    expect(await endSilentTurns(w.deps)).toBe(0)
  })

  test('the lead tick ends it', async () => {
    await openTurn()
    w.clock.at_(2 + silentAfter + 1)
    await leadTick({
      leads: w.deps,
      ports: leadPorts(w.deps) as never,
      replaySpool: async () => ({ lines: 0, files: 0 }),
      apiErrorMemory: apiErrorMemory(),
    })
    const [row] = await w.db.sql`SELECT kind FROM factory.lead_hook_events WHERE key = 'lead-1-1:turn_ended:1:silent'`
    expect(row).toEqual({ kind: 'turn_ended' })
  })
})

describe('background work that ended without waking the lead', () => {
  const opencode = {
    events: ['turn_started', 'turn_ended'],
    helpers: ['opencode.exe'],
    backgroundIsProcess: true,
  } as const

  test('an OpenCode lead with nothing below its process and its helper waits on nothing', async () => {
    const issue = await running()
    await w.db.sql`UPDATE factory.lead_attempts SET program = 'opencode' WHERE issue_id = ${issue}`
    w.deps.programTraits = (id) => (id === 'opencode' ? opencode : undefined)
    table = [
      { pid: 10, ppid: 1, comm: 'opencode', session: 'lead-1-1' },
      { pid: 11, ppid: 10, comm: 'opencode.exe', session: 'lead-1-1' },
    ]
    expect(await backgroundEnded(w.deps, 'lead-1-1')).toEqual(ok(true))
    // a shell below it, or below the helper, is the background work still running
    const idle = table
    table = [...idle, { pid: 12, ppid: 11, comm: 'bun', session: 'lead-1-1' }]
    expect(await backgroundEnded(w.deps, 'lead-1-1')).toEqual(ok(false))
    // a land under a shell whose environment `ps` does not show is running too
    table = [
      ...idle,
      { pid: 13, ppid: 11, comm: 'zsh', session: null },
      { pid: 14, ppid: 13, comm: 'bun', session: 'lead-1-1' },
    ]
    expect(await backgroundEnded(w.deps, 'lead-1-1')).toEqual(ok(false))
    w.deps.programTraits = undefined
  })

  test('a program that may run a task inside itself, an unreadable table and a lead that is not running clear nothing', async () => {
    const issue = await running()
    // Claude Code: its subagents run in-process, so no child says nothing
    expect(await backgroundEnded(w.deps, 'lead-1-1')).toEqual(ok(false))
    await w.db.sql`UPDATE factory.lead_attempts SET program = 'opencode' WHERE issue_id = ${issue}`
    w.deps.programTraits = (id) => (id === 'opencode' ? opencode : undefined)
    table = null
    expect(await backgroundEnded(w.deps, 'lead-1-1')).toEqual(ok(false))
    table = [{ pid: 20, ppid: 1, comm: 'opencode', session: 'lead-9-1' }]
    expect(await backgroundEnded(w.deps, 'lead-1-1')).toEqual(ok(false))
    w.deps.programTraits = undefined
  })
})
