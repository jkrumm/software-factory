import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { followLeads } from '../../src/app/leads-follow.ts'
import { holdWalledLeads } from '../../src/app/leads-held.ts'
import { recordHook } from '../../src/app/leads-hooks.ts'
import { noteLead } from '../../src/app/leads-note.ts'
import { quiesceLeads } from '../../src/app/leads-quiesce.ts'
import type { LeadDeps } from '../../src/app/leads.ts'
import { leadKey } from '../../src/domains/leads/names.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { noteLead as noteEffect } from '../../src/domains/work/effects.ts'
import { type IssueId, issueNumber } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { readState, withState } from '../../../../tests/scenarios/fakes/hc-state.ts'
import {
  bootRemoteWorld,
  container,
  deps,
  flags,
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

// A lead on a lead host that waits, or whose host was rebooted: put to sleep, woken and resumed.

beforeAll(bootRemoteWorld)
afterAll(stopRemoteWorld)
beforeEach(resetRemoteWorld)

const keyOf = (issue: IssueId) => `${issueNumber(issue)}-1`
let seq = 0

const hook = (issue: IssueId, kind: 'session_started' | 'turn_started' | 'turn_ended') =>
  recordHook(deps, {
    key: `${leadKey(issue, 1)}:${kind}:${seq++}`,
    session: leadKey(issue, 1),
    kind,
    at: w.clock.now().toISOString(),
    ...(kind === 'session_started' ? { payload: { claudeSessionId: 'c-1', transcriptPath: '/x/c-1.jsonl' } } : {}),
  })

/** A started lead in a turn, its container up. */
async function working(): Promise<IssueId> {
  const issue = await placed()
  expect(await start(issue)).toEqual(ok(undefined))
  writeFileSync(container(keyOf(issue)), '')
  await hook(issue, 'session_started')
  await hook(issue, 'turn_started')
  return issue
}

/** What `docker top` says of the lead's container: `docker-init` over claude, and what claude runs. */
function runs(issue: IssueId, ...children: string[]): void {
  const lines = ['PID PPID COMMAND', '900 870 docker-init', '907 900 claude']
  lines.push(...children.map((comm, at) => `${950 + at} 907 ${comm}`))
  writeFileSync(`${container(keyOf(issue))}.top`, `${lines.join('\n')}\n`)
}

/** How many terminals the core was asked to run so far. */
const started = () => readState(statePath).next

const quieting = (): LeadDeps => ({
  ...deps,
  quiesce: {
    afterMs: 30 * 60_000,
    maxReviveTries: 3,
    slotCwds: async () => ok([]),
    // the mini's table says nothing of a lead on a host
    processes: async () => {
      throw new Error("the mini's process table was read")
    },
  },
})

/** An Issue whose lead asked and finished its turn, an hour ago. */
async function waiting(): Promise<IssueId> {
  const issue = await working()
  await w.event(issue, 'ask', {
    kind: 'asked',
    payload: { attempt: 1, decision: { id: 'd1', summary: 'which?' } },
    actor: 'lead',
  })
  await hook(issue, 'turn_ended')
  w.clock.advance(60 * 60_000)
  return issue
}

const view = async (issue: IssueId) =>
  w.deps.uow.run(async ({ leads }) => ok(deriveSession(await leads.hookFacts(leadKey(issue, 1)))))

describe('a waiting lead on a lead host', () => {
  test('a container with a child process is not quiesced, one without is, and is gone after', async () => {
    const issue = await waiting()
    runs(issue, 'bash')
    expect(await quiesceLeads(quieting())).toBe(0)
    expect(existsSync(container(keyOf(issue)))).toBe(true)
    expect(terminalOf(issue).state).toBe('live')

    // a link that is down says nothing of what runs
    runs(issue)
    setDown(true)
    expect(await quiesceLeads(quieting())).toBe(0)
    expect((await rowOf(issue)).dormantAt).toBeNull()
    setDown(false)

    expect(await quiesceLeads(quieting())).toBe(1)
    expect(existsSync(container(keyOf(issue)))).toBe(false)
    expect(terminalOf(issue).state).toBe('finished')
    // its container said no `SessionEnd`: the session reads as ended all the same, and is not ended again
    expect(await view(issue)).toMatchObject({ ok: true, value: { state: 'gone', claudeSession: 'c-1' } })
    setDown(true)
    expect(await quiesceLeads(quieting())).toBe(0)
  })

  test('an answer two hours later starts one container with --resume and the same checkout', async () => {
    const issue = await waiting()
    runs(issue)
    const checkout = flags(terminalOf(issue).argv, '--workdir')
    expect(await quiesceLeads(quieting())).toBe(1)
    w.clock.advance(2 * 60 * 60_000)
    const noted = await w.event(issue, 'note', { kind: 'noted', payload: { text: 'the first' }, actor: 'owner' })
    const { version } = (noted as { issue: { version: number } }).issue
    const effect = noteEffect(issue, 1, version, version)
    if (effect.kind !== 'note_lead') throw new Error('not a note')
    const before = started()
    expect(await noteLead(deps, { ...effect, issueId: issue })).toEqual(ok(undefined))
    expect(await noteLead(deps, { ...effect, issueId: issue })).toEqual(ok(undefined))
    expect(started()).toBe(before + 1)
    const { argv, address } = terminalOf(issue)
    expect(argv.slice(0, 3)).toEqual(['docker', 'run', '-it'])
    expect(argv.join(' ')).toContain('--resume c-1')
    expect(argv.at(-1)).toContain('the first')
    expect(flags(argv, '--workdir')).toEqual(checkout)
    expect(await rowOf(issue)).toMatchObject({ terminal: address, dormantAt: null })
  })
})

describe('a lead on a lead host that was rebooted', () => {
  test('the shell its terminal came back as is resumed once, when the link is up', async () => {
    const issue = await working()
    const { address } = terminalOf(issue)
    rmSync(container(keyOf(issue)))
    await withState(statePath, (state) => {
      const terminal = state.terminals[address]
      if (terminal) Object.assign(terminal, { argv: ['/bin/zsh', '-l'], status: null })
    })
    w.clock.advance(60 * 60_000)
    const before = started()
    setDown(true)
    expect(await followLeads(deps)).toBe(0)
    expect(started()).toBe(before)
    setDown(false)
    expect(await followLeads(deps)).toBe(0)
    expect(await followLeads(deps)).toBe(0)
    expect(started()).toBe(before + 1)
    const { argv } = terminalOf(issue)
    expect(argv.join(' ')).toContain('--resume c-1')
    expect(argv.at(-1)).toContain('The host restarted')
  })
})

describe('the usage wall on a lead host', () => {
  test('a silent turn is held only when nothing runs below claude in its container', async () => {
    const issue = await working()
    w.clock.advance(10 * 60_000)
    const walled: LeadDeps = {
      ...deps,
      windows: {
        ...deps.windows,
        wall: async () => ok({ resetAt: new Date(w.clock.now().getTime() + 60_000) }),
        spent: async () => ok(true),
      },
    }
    runs(issue, 'bash')
    expect(await holdWalledLeads(walled)).toBe(0)
    runs(issue)
    expect(await holdWalledLeads(walled)).toBe(1)
  })
})
