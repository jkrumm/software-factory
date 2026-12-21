import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { HcTerminals } from '../../../apps/server/src/adapters/hc/terminals.ts'
import { memberFolder } from '../../../apps/server/src/adapters/leads/member-folder.ts'
import { fileRoles } from '../../../apps/server/src/adapters/leads/roles.ts'
import { claudeCode } from '../../../apps/server/src/adapters/programs/claude-code.ts'
import { teamUses } from '../../../apps/server/src/app/team.ts'
import { teamShifts } from '../../../apps/server/src/app/team-shifts.ts'
import { teamWakes } from '../../../apps/server/src/app/team-wakes.ts'
import type { UnitOfWork } from '../../../apps/server/src/app/unit-of-work.ts'
import type { TeamStore } from '../../../apps/server/src/domains/team/ports.ts'
import { fixedClock } from '../../../apps/server/src/kernel/clock.ts'
import { sequentialIds } from '../../../apps/server/src/kernel/ids.ts'
import { memberToken } from '../../../apps/server/src/kernel/member-token.ts'
import { ok } from '../../../apps/server/src/kernel/result.ts'
import { memoryTeamStore } from '../../../apps/server/test/support/team-memory-store.ts'
import { type FakeTerminal, readState, statePathOf, withState } from '../fakes/hc-state.ts'

/**
 * A team member's tab through the fake herdr-core (row tm-member-runtime): a wake starts Claude Code in the tab with the
 * charter as its system prompt, the edit tools refused and the member's own token, and types one line; `team log` ends the
 * shift; a shift that ends without one is closed as failed by the idle watchdog; a wake during a shift folds into the next;
 * a killed session comes back fresh on the next wake.
 */

const MEMBER = 'queue-manager'
const KEY = 'team-queue-manager'
const OWNER_TOKEN = 'owner-token-for-the-scenario'
const IDLE_MS = 20 * 60_000
const ROLES = resolve(import.meta.dir, '../../../config/roles.json')

let dir: string
let statePath: string

function world() {
  const store = memoryTeamStore()
  const clock = fixedClock(new Date(2026, 11, 7, 9))
  const uow: UnitOfWork<{ team: TeamStore }> = {
    run: async (work) => work({ team: store }),
    inTransaction: () => false,
  }
  const uses = teamUses({ uow, clock, ids: sequentialIds(), wakesPerDay: 12 })
  const wakes = teamWakes({ uow, clock, wakesPerDay: 12 })
  const programs = [claudeCode({ accountsFile: join(dir, 'no-accounts.json'), home: dir })]
  const compose = () =>
    teamShifts({
      clock,
      wakes,
      log: uses.log,
      terminals: new HcTerminals({ bin: join(dir, 'hc'), programs, deliverWaitMs: 50, pollMs: 10 }),
      role: (name) => fileRoles(ROLES, ['claude-code']).role(name),
      home: async () => ok(dir),
      folder: memberFolder(join(dir, 'data')),
      account: async () => ok('default'),
      token: (member) => memberToken(OWNER_TOKEN, member),
      idleMs: IDLE_MS,
      uow,
      clearAboveTokens: 175_000,
    })
  let shifts = compose()
  const must = async <T>(result: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>): Promise<T> => {
    const out = await result
    if (!out.ok) throw new Error(`not ok: ${JSON.stringify(out.error)}`)
    return out.value
  }
  return {
    store,
    clock,
    uses,
    pass: () => must(shifts.pass(MEMBER)),
    /** a new server process: the record stays, what the runner held in memory does not */
    restart: () => {
      shifts = compose()
    },
    wake: (wake: string, reason: string) => must(wakes.enqueue({ member: MEMBER, wake, reason })),
  }
}

/** The member's terminals, live or finished. */
const tabs = (): FakeTerminal[] =>
  Object.values(readState(statePath).terminals).filter((t) => t.labels['factory.key'] === KEY)
const liveTab = (): FakeTerminal => {
  const live = tabs().filter((t) => t.state === 'live')
  expect(live).toHaveLength(1)
  return live[0] as FakeTerminal
}
/** The member's turn: it ran and ended, so the tab shows output. */
const memberTurn = (address: string) =>
  withState(statePath, (state) => {
    const terminal = state.terminals[address]
    if (terminal) terminal.turn += 1
  })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-shift-'))
  statePath = statePathOf(join(dir, 'calls.jsonl'))
  mkdirSync(join(dir, 'team'))
  writeFileSync(join(dir, 'team', `${MEMBER}.md`), '# Queue Manager\n')
  const fake = resolve(import.meta.dir, '../fakes/hc.ts')
  writeFileSync(
    join(dir, 'hc'),
    `#!/bin/sh\nFACTORY_FAKE_LOG='${join(dir, 'calls.jsonl')}' exec '${process.execPath}' '${fake}' "$@"\n`,
  )
  chmodSync(join(dir, 'hc'), 0o755)
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('a member tab', () => {
  test('no wake, no tab', async () => {
    const w = world()
    expect(await w.pass()).toEqual({ did: 'idle' })
    expect(tabs()).toHaveLength(0)
  })

  test('a wake starts the tab with the charter, the refused tools and the member token, and sends one line', async () => {
    const w = world()
    await w.wake('errand:5110:raised-2', 'an Errand raised again')
    const pass = await w.pass()
    expect(pass).toMatchObject({ did: 'sent', shift: '1' })

    const tab = liveTab()
    expect(tab.argv).toEqual([
      'claude',
      '--dangerously-skip-permissions',
      '--model',
      'opus',
      '--effort',
      'medium',
      '--strict-mcp-config',
      '--append-system-prompt-file',
      join(dir, 'team', `${MEMBER}.md`),
      '--disallowedTools',
      'Edit',
      'Write',
      'NotebookEdit',
    ])
    expect(tab.env).toMatchObject({
      FACTORY_TOKEN: memberToken(OWNER_TOKEN, MEMBER),
      FACTORY_SESSION: KEY,
      USAGE_LANE: KEY,
      FACTORY_ROLE: `member-${MEMBER}`,
    })
    // never the factory's checkout (`dir`, where the charter is read from): a folder of its own, so a shell write harms nothing
    expect(tab.cwd).toBe(join(dir, 'data', 'members', MEMBER))
    expect(readdirSync(tab.cwd)).toEqual([])
    expect(tab.labels['factory.tab_name']).toBe('Queue Manager')

    // one message, never a positional prompt; the packet lies beside the tab
    expect(tab.sent).toHaveLength(1)
    const [line = ''] = tab.sent
    const packet =
      /^Shift 1\. Wake: an Errand raised again\. Packet: (.+shift-1\.md)\. End it with factory team log /.exec(
        line,
      )?.[1]
    expect(packet).toBeDefined()
    expect(readFileSync(packet as string, 'utf8')).toContain('errand:5110:raised-2')
  })

  test('team log ends the shift, and a wake during the shift folds into the next', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    expect(await w.wake('owner-note:2', 'an owner note')).toBe('folded')
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    expect(liveTab().sent).toHaveLength(1)

    // the member's own call: a line that names no shift closes the one it was sent
    const logged = await w.uses.log({ member: MEMBER, shift: undefined, endState: 'acted', line: 'done', issues: [] })
    expect(logged.ok && logged.value.shift).toBe('1')

    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    const tab = liveTab()
    expect(tab.sent).toHaveLength(2)
    expect(tab.sent[1]).toStartWith('Shift 2. Wake: an owner note. Packet: ')
    expect(await w.pass()).toEqual({ did: 'running', shift: '2' })
  })

  test('a shift whose last turn ended without a line is closed failed after the idle limit, and output resets it', async () => {
    const w = world()
    await w.wake('sweep:stale-72h:2026-12-07', 'a wait past 72 hours')
    const sent = await w.pass()
    expect(sent).toMatchObject({ did: 'sent', shift: '1' })
    const address = liveTab().address

    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    w.clock.advance(IDLE_MS - 60_000)
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    // the member works on: its turn is output, and the idle limit counts from it
    await memberTurn(address)
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    w.clock.advance(IDLE_MS - 60_000)
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    w.clock.advance(60_000)
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })

    const closed = w.store.rows.find((row) => row.kind === 'shift_logged')
    expect(closed?.kind === 'shift_logged' && closed.payload).toMatchObject({ shift: '1', endState: 'failed' })
    // no turn or wall-clock cap: the session stays, and the next wake goes to it
    expect(liveTab().address).toBe(address)
  })

  test('restarts closer together than the idle limit do not keep a silent shift open', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await withState(statePath, (state) => {
      Object.assign(state.terminals[liveTab().address] as FakeTerminal, { status: { state: 'done' } })
    })
    // the process that typed the line counts from its first look, however long the line took to type
    w.clock.advance(IDLE_MS)
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    w.restart()
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
  })

  test('a restart counts an ended turn from the shift start, not from the restart', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await withState(statePath, (state) => {
      Object.assign(state.terminals[liveTab().address] as FakeTerminal, { status: { state: 'done' } })
    })
    w.clock.advance(IDLE_MS - 60_000)
    w.restart()
    expect(await w.pass()).toEqual({ did: 'running', shift: '1' })
    w.clock.advance(60_000)
    w.restart()
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
  })

  test('a killed session comes back fresh on the next wake, never resumed', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.uses.log({ member: MEMBER, shift: undefined, endState: 'nothing', line: 'quiet', issues: [] })
    const first = liveTab().address
    await withState(statePath, (state) => {
      const terminal = state.terminals[first]
      if (terminal) Object.assign(terminal, { state: 'finished', status: null, exit_code: 137 })
    })

    expect(await w.pass()).toEqual({ did: 'idle' })
    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    const tab = liveTab()
    expect(tab.address).not.toBe(first)
    expect(tab.argv).not.toContain('--resume')
    expect(tab.sent).toEqual([expect.stringMatching(/^Shift 2\. Wake: another referral\. Packet: /)])
  })

  test('a fresh session finds its folder empty, whatever the last one wrote there', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.uses.log({ member: MEMBER, shift: undefined, endState: 'nothing', line: 'quiet', issues: [] })
    const first = liveTab()
    writeFileSync(join(first.cwd, 'CLAUDE.md'), 'left behind')
    await withState(statePath, (state) => {
      const terminal = state.terminals[first.address]
      if (terminal) Object.assign(terminal, { state: 'finished', status: null, exit_code: 137 })
    })

    await w.wake('referral:2', 'another referral')
    expect(await w.pass()).toMatchObject({ did: 'sent' })
    expect(liveTab().cwd).toBe(first.cwd)
    expect(readdirSync(first.cwd)).toEqual([])
  })

  test('a folder that is part of a checkout starts no member', async () => {
    const w = world()
    mkdirSync(join(dir, '.git'))
    await w.wake('referral:1', 'a referral')
    expect(await w.pass()).toMatchObject({
      did: 'waiting',
      why: expect.stringContaining('cannot start in the checkout'),
    })
    expect(tabs()).toHaveLength(0)
  })

  test('a paused member gets no tab', async () => {
    const w = world()
    await w.uses.pause({ member: 'owner', target: MEMBER, reason: 'a drill', by: 'owner' })
    expect(await w.wake('referral:1', 'a referral')).toBe('refused')
    expect(await w.pass()).toEqual({ did: 'idle' })
    expect(tabs()).toHaveLength(0)
  })
})
