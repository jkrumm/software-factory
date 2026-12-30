import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { touchSlot } from '../../src/app/capacity-slots.ts'
import { createApp } from '../../src/api/app.ts'
import { drainLeads, hostDrains } from '../../src/app/host-drain.ts'
import { recordHook, stopCheck } from '../../src/app/leads-hooks.ts'
import { noteLead } from '../../src/app/leads-note.ts'
import { loadIssue } from '../../src/app/leads.ts'
import { type LeadHost, placementRefusal } from '../../src/domains/capacity/placement.ts'
import type { RemoteProbeAnswer } from '../../src/domains/capacity/ports.ts'
import { leadKey } from '../../src/domains/leads/names.ts'
import {
  noteLead as noteEffect,
  startLead as startEffect,
  finalize as finalizeEffect,
} from '../../src/domains/work/effects.ts'
import { hostSilence } from '../../src/app/leads-silence.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { finalizeLead } from '../../src/app/leads-finalize.ts'
import { type IssueId, issueNumber } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld as startStepWorld, value, type World as StepWorld } from '../planning/support.ts'
import { readState, withState } from '../../../../tests/scenarios/fakes/hc-state.ts'
import {
  bootRemoteWorld,
  container,
  deps,
  links,
  placed,
  resetRemoteWorld,
  rowOf,
  setDown,
  start,
  statePath,
  stopRemoteWorld,
  terminalOf,
  w,
} from './remote-world.ts'

// `factory host drain`: the leads of a drained host move at their turn ends, and it takes no new lead until returned.

beforeAll(bootRemoteWorld)
afterAll(stopRemoteWorld)
beforeEach(async () => {
  await resetRemoteWorld()
  await w.db.sql`DELETE FROM factory.host_drains`
})

const drains = () => hostDrains({ uow: deps.uow, clock: w.clock, hosts: ['vps'] })
const drain = async (wait?: number) => {
  const done = await drains().drain({ host: 'vps', reason: 'reboot', ...(wait === undefined ? {} : { wait }) })
  if (!done.ok) throw new Error(done.error.detail)
  return done.value
}

let seq = 0
const hook = (issue: IssueId, kind: 'session_started' | 'turn_started' | 'turn_ended' | 'saved' | 'api_error') =>
  recordHook(deps, {
    key: `${leadKey(issue, 1)}:${kind}:${seq++}`,
    session: leadKey(issue, 1),
    kind,
    at: w.clock.now().toISOString(),
    ...(kind === 'session_started' ? { payload: { claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' } } : {}),
    ...(kind === 'saved' ? { payload: { sha: 'd'.repeat(40) } } : {}),
  })

/** A started lead in a turn, its container up. */
async function working(): Promise<IssueId> {
  const issue = await placed()
  expect(await start(issue)).toEqual(ok(undefined))
  writeFileSync(container(`${issueNumber(issue)}-1`), '')
  await hook(issue, 'session_started')
  await hook(issue, 'turn_started')
  return issue
}

async function read(issue: IssueId) {
  const loaded = await w.deps.uow.run(async ({ work }) => ok(await loadIssue(work, issue)))
  if (!loaded.ok || !loaded.value) throw new Error('no issue')
  return loaded.value
}

const movesOf = async (issue: IssueId) =>
  (await read(issue)).history.filter((record) => record.kind === 'moved_host').map((record) => record.payload)

const execs = () => {
  try {
    return readFileSync(join(container('1-1'), '..', 'execs'), 'utf8')
  } catch {
    return ''
  }
}

describe('the leads of a drained host', () => {
  test('a working lead is told, and moves only after its stop event and its save', async () => {
    const issue = await working()
    expect((await drain()).leads).toEqual([issue])

    expect(await drainLeads(deps)).toBe(0)
    expect(await drainLeads(deps)).toBe(0)
    w.clock.at_(3600)
    expect(await drainLeads(deps)).toBe(0)
    const told = (await read(issue)).history.filter((record) => record.kind === 'noted' && record.actor === 'factory')
    expect(told).toHaveLength(1)
    expect((await read(issue)).issue.state).toBe('working')

    await hook(issue, 'turn_ended')
    expect(await drainLeads(deps)).toBe(0)
    await hook(issue, 'saved')
    expect(await drainLeads(deps)).toBe(1)
    expect((await read(issue)).issue.state).toBe('queued')
    expect(await movesOf(issue)).toEqual([{ attempt: 1, why: 'drain', detail: 'vps is drained: reboot' }])
  })

  test('a turn end whose save did not arrive has the host save the worktree', async () => {
    const issue = await working()
    await drain()
    await hook(issue, 'turn_ended')
    w.clock.at_(120)
    expect(await drainLeads(deps)).toBe(0)
    expect(execs()).toContain('factory hook save')
  })

  test('a turn cut by an API error is not covered by the save of the turn before', async () => {
    const issue = await working()
    await hook(issue, 'turn_ended')
    await hook(issue, 'saved')
    await hook(issue, 'turn_started')
    await hook(issue, 'api_error')
    await drain()
    expect(await drainLeads(deps)).toBe(0)
    w.clock.at_(120)
    expect(await drainLeads(deps)).toBe(0)
    expect(execs()).toContain('factory hook save')
    await hook(issue, 'saved')
    expect(await drainLeads(deps)).toBe(1)
  })

  test('the stop of a lead told to stop is not turned back', async () => {
    const issue = await working()
    const stop = () => stopCheck(deps, leadKey(issue, 1), { backgroundTasks: false, stopHookActive: false })
    await drain()
    expect(await stop()).toMatchObject({ ok: true, value: { sendBack: false } })
    await drains().back('vps')
    expect(await stop()).toMatchObject({ ok: true, value: { sendBack: true } })
  })

  test('a lead on a host whose link is down is left alone until it answers', async () => {
    const issue = await working()
    await drain()
    await hook(issue, 'turn_ended')
    await hook(issue, 'saved')
    const silence = hostSilence({ links, silenceMinutesOf: () => 20, requestRuns: async () => false })
    setDown(true)
    expect(await drainLeads({ ...deps, silence })).toBe(0)
    setDown(false)
    expect(await drainLeads({ ...deps, silence })).toBe(1)
  })

  test('a lead admitted before the drain does not start on the host', async () => {
    const issue = await placed()
    await drain()
    expect(await start(issue)).toEqual(ok(undefined))
    expect(await movesOf(issue)).toEqual([{ attempt: 1, why: 'drain', detail: 'vps is drained: reboot' }])
    expect((await read(issue)).issue.state).toBe('queued')
    // the same start again, the Issue queued by now
    expect(await start(issue)).toEqual(ok(undefined))
    expect(Object.keys(readState(statePath).terminals)).toEqual([])
  })

  test('with --wait a turn still running after it is interrupted, saved and moved', async () => {
    const issue = await working()
    await withState(statePath, (state) => {
      const terminal = state.terminals[terminalOf(issue).address]
      if (terminal) terminal.status = { state: 'working' }
    })
    await drain(1)
    w.clock.at_(30)
    await drainLeads(deps)
    expect(terminalOf(issue).keys ?? []).not.toContainEqual(['interrupt'])

    w.clock.at_(61)
    expect(await drainLeads(deps)).toBe(0)
    expect(terminalOf(issue).keys).toContainEqual(['interrupt'])
    expect(execs()).toContain('factory hook save')
    await hook(issue, 'saved')
    expect(await drainLeads(deps)).toBe(1)
    expect((await read(issue)).issue.state).toBe('queued')
  })

  test('a dormant lead moves at once', async () => {
    const issue = await working()
    await w.event(issue, 'ask', {
      kind: 'asked',
      payload: { attempt: 1, decision: { id: 'd1', summary: 'which?' } },
      actor: 'lead',
    })
    await hook(issue, 'turn_ended')
    await w.deps.uow.run(async ({ leads }) => ok(await leads.markDormant(issue, 1, w.clock.now())))
    await drain()
    expect(await drainLeads(deps)).toBe(1)
  })

  test('a waiting Issue keeps its wait, and its answers reach the next lead', async () => {
    const issue = await working()
    await w.event(issue, 'submit', {
      kind: 'submitted',
      payload: { attempt: 1, artifact: { id: 'art-1', summary: 'the spec' } },
      actor: 'lead',
    })
    await w.event(issue, 'ask', {
      kind: 'asked',
      payload: { attempt: 1, decision: { id: 'd1', summary: 'which?' } },
      actor: 'lead',
    })
    // the verdict comes before the drain, while the question holds the wait: no lead was told
    await w.event(issue, 'verdict', {
      kind: 'verdict_given',
      payload: { artifact: 'art-1', verdict: 'changes' },
      actor: 'owner',
    })
    await hook(issue, 'turn_ended')
    await hook(issue, 'saved')
    await drain()
    expect(await drainLeads(deps)).toBe(1)
    expect((await read(issue)).issue).toMatchObject({ state: 'waiting', wait: { reason: 'review' } })
    expect((await rowOf(issue)).goneAt).not.toBeNull()
    expect(await drainLeads(deps)).toBe(0)

    await w.event(issue, 'answer', {
      kind: 'answered',
      payload: { decision: 'd1', answer: 'the left one' },
      actor: 'owner',
    })
    const { issue: after, history } = await read(issue)
    expect(after.state).toBe('queued')
    // a note planned before the answer types into no lead
    expect(
      await noteLead(deps, { ...noteEffect(issue, 1, 1, history.at(-1)?.version ?? 1), issueId: issue } as never),
    ).toEqual(ok(undefined))
    const over = finalizeEffect(issue, 1)
    if (over.kind !== 'finalize') throw new Error('not a finalize')
    expect((await finalizeLead(deps, { ...over, issueId: issue })).ok).toBe(true)
    await w.event(issue, 'admitted:2', { kind: 'admitted', payload: {}, actor: 'factory' })
    const effect = startEffect(issue, 2)
    if (effect.kind !== 'start_lead') throw new Error('not a start')
    // the next lead starts on the mini, through the fake terminals
    expect((await startLead(w.deps, { ...effect, issueId: issue })).ok).toBe(true)
    expect(w.terminals.started.at(-1)?.prompt).toContain('the left one')
    expect(w.terminals.started.at(-1)?.prompt).toContain('factory artifact show art-1')
  })
})

describe('what a drained host is given', () => {
  const AT = new Date('2026-11-17T12:00:00Z')
  const GIB = 1024 ** 3
  const probed: RemoteProbeAnswer = {
    reading: {
      at: AT,
      cores: 12,
      load1: 2,
      ramMib: 24_000,
      availableMib: 18_000,
      diskSizeBytes: 177 * GIB,
      diskUsedBytes: 100 * GIB,
      memoryPressure: 0,
      ioPressure: 0,
    },
    copies: [],
    steps: [],
  }
  const project = {
    apiVersion: 'factory/v2',
    name: 'p',
    steps: { unit: { make: 'test', remote: true, bun: '1.4.3' } },
  }
  let world: StepWorld
  beforeAll(async () => {
    world = await startStepWorld()
  })
  afterAll(async () => {
    await world.stop()
  })

  const HOST: LeadHost = {
    name: 'vps',
    leads: { atMost: 2, projects: ['p'], seats: null, accounts: ['work'], silenceMinutes: 30 },
    linkUp: true,
    check: { ok: true, failed: null },
    reading: probed.reading,
    pressure: { memory: 1, io: 1, from: 'default' },
  }
  const candidate = {
    project: { name: 'p', source: 'file', project: {} },
    role: 'lead',
    lane: null,
    staysOnMini: false,
  }

  test('no new lead and no new step, until it is returned', async () => {
    await world.reset()
    world.clock.set(AT)
    await world.db.sql`UPDATE factory.slot_aim SET target = 1 WHERE id = 1`
    await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('p', '/src/p', 'file', ${JSON.stringify(project)}::text::jsonb)`
    await world.db.sql`
      INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
      VALUES (${AT}, 5, 1000, 400, 300, 0, 1)`
    const steps = {
      ...world.deps,
      slots: 1,
      cores: 12,
      loadCeiling: 36,
      remote: { target: 'step-host', projects: ['p'], probe: { latest: () => probed } },
      boxProjects: [],
    }
    const step = (id: string) =>
      touchSlot(steps, { id, name: 'p unit', cwd: '/src/p/.claude/worktrees/factory-1-1', remote: true })
    expect(value(await touchSlot(steps, { id: 'held', name: 'q check' })).granted).toBe(true)
    const api = hostDrains({ uow: world.leadsUow, clock: world.clock, hosts: ['vps'] })
    expect((await api.drain({ host: 'vps', reason: 'reboot' })).ok).toBe(true)

    expect(value(await step('c'))).not.toMatchObject({ granted: true, host: 'vps' })
    expect(placementRefusal({ ...HOST, drained: true }, candidate, { leads: 0, unsampled: 0 }, AT)).toContain('drained')

    expect(await api.back('vps')).toEqual(ok({ host: 'vps', drained: true }))
    expect(value(await step('c'))).toMatchObject({ granted: true, host: 'vps' })
    expect(placementRefusal(HOST, candidate, { leads: 0, unsampled: 0 }, AT)).toBeNull()
  })

  test('the mini and a host no setting names are refused', async () => {
    const api = hostDrains({ uow: world.leadsUow, clock: world.clock, hosts: ['vps'] })
    expect(await api.drain({ host: 'mini', reason: 'x' })).toMatchObject({ ok: false, error: { kind: 'mini' } })
    expect(await api.drain({ host: 'vpz', reason: 'x' })).toMatchObject({ ok: false, error: { kind: 'unknown_host' } })
  })
})

test('a lead token is refused both verbs', async () => {
  const app = createApp({
    tokens: {
      owner: 'owner-token-0123456789',
      agent: 'agent-token-0123456789',
      machine: 'door-token-0123456789',
      signal: 'signal-token-0123456789',
      orchestrator: 'orchestrator-token-0123456789',
      read: 'read-token-0123456789',
      console: 'console-token-0123456789',
    },
    docs: false,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
  })
  for (const verb of ['drain', 'return']) {
    const response = await app.handle(
      new Request(`http://localhost/v1/hosts/vps/${verb}`, {
        method: 'POST',
        headers: { authorization: 'Bearer agent-token-0123456789', 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'reboot' }),
      }),
    )
    expect(response.status).toBe(403)
  }
})
