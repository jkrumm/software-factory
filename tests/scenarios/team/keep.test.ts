import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { HcTerminals } from '../../../apps/server/src/adapters/hc/terminals.ts'
import { memberFolder } from '../../../apps/server/src/adapters/leads/member-folder.ts'
import { fileRoles } from '../../../apps/server/src/adapters/leads/roles.ts'
import { fileTranscriptTails } from '../../../apps/server/src/adapters/leads/transcripts.ts'
import { claudeCode } from '../../../apps/server/src/adapters/programs/claude-code.ts'
import { memberHooks } from '../../../apps/server/src/app/team-hooks.ts'
import { teamUses } from '../../../apps/server/src/app/team.ts'
import { teamShifts } from '../../../apps/server/src/app/team-shifts.ts'
import { teamWakes } from '../../../apps/server/src/app/team-wakes.ts'
import type { UnitOfWork } from '../../../apps/server/src/app/unit-of-work.ts'
import type { TeamStore } from '../../../apps/server/src/domains/team/ports.ts'
import { fixedClock } from '../../../apps/server/src/kernel/clock.ts'
import { sequentialIds } from '../../../apps/server/src/kernel/ids.ts'
import { ok } from '../../../apps/server/src/kernel/result.ts'
import { toEvent } from '../../../apps/cli/src/hook.ts'
import { memoryTeamStore } from '../../../apps/server/test/support/team-memory-store.ts'
import { type FakeTerminal, readState, statePathOf, withState } from '../fakes/hc-state.ts'

/**
 * A member's tab kept alive through the fake herdr-core (row tm-member-keep): the context a closed shift left, read from
 * the transcript its hooks name, decides the `/clear`; a killed tab is replaced and sent the waiting wake; a
 * `limit_stop` moves it to the next account; `pause --all` ends a running shift.
 */

const MEMBER = 'queue-manager'
const KEY = 'team-queue-manager'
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
  const tails = fileTranscriptTails({ projectsDirs: async () => [join(dir, 'projects')] })
  const uses = teamUses({
    uow,
    clock,
    ids: sequentialIds(),
    wakesPerDay: 12,
    contextTokens: async (path) => {
      const read = await tails.contextTokens(path)
      return read.ok ? read.value : null
    },
  })
  const wakes = teamWakes({ uow, clock, wakesPerDay: 12 })
  const programs = [claudeCode({ accountsFile: join(dir, 'accounts.json'), home: dir })]
  const accounts: string[] = []
  const shifts = teamShifts({
    clock,
    wakes,
    log: uses.log,
    terminals: new HcTerminals({ bin: join(dir, 'hc'), programs, deliverWaitMs: 50, pollMs: 10 }),
    uow,
    role: (name) => fileRoles(ROLES, ['claude-code']).role(name),
    home: async () => ok(dir),
    folder: memberFolder(join(dir, 'data')),
    account: async (except) => {
      const account = except === 'max-1' ? 'max-2' : 'max-1'
      accounts.push(account)
      return ok(account)
    },
    token: () => 'token',
    clearAboveTokens: 175_000,
  })
  const hooks = memberHooks({ uow, hit: async () => {} })
  let sequence = 0
  /** A hook of the member's session, mapped by the CLI's own `factory hook`. */
  const hook = async (event: 'stop' | 'stop-failure', input: Record<string, unknown>) => {
    const mapped = toEvent(event, input)
    if (!mapped) throw new Error(`no event for ${event}`)
    sequence += 1
    await hooks(MEMBER, { key: `${KEY}:${sequence}`, session: KEY, at: clock.now().toISOString(), ...mapped })
  }
  const must = async <T>(result: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>): Promise<T> => {
    const out = await result
    if (!out.ok) throw new Error(`not ok: ${JSON.stringify(out.error)}`)
    return out.value
  }
  /** A shift's end as the member makes it: its transcript holds `tokens`, it logs its line and its turn stops. */
  const endShift = async (tokens: number) => {
    const path = join(dir, 'projects', 'p', 's1.jsonl')
    const usage = { input_tokens: 10, cache_read_input_tokens: tokens - 1_010, cache_creation_input_tokens: 1_000 }
    writeFileSync(
      path,
      `${JSON.stringify({ type: 'assistant', message: { usage, content: [] } })}\n${JSON.stringify({ type: 'assistant', isSidechain: true, message: { usage: { input_tokens: 999_999 } } })}\n`,
    )
    await hook('stop', { transcript_path: path })
    await must(uses.log({ member: MEMBER, shift: undefined, endState: 'acted', line: 'done', issues: [] }))
    await hook('stop', { transcript_path: path })
  }
  return {
    store,
    clock,
    uses,
    accounts,
    hook,
    endShift,
    pass: () => must(shifts.pass(MEMBER)),
    wake: (wake: string, reason: string) => must(wakes.enqueue({ member: MEMBER, wake, reason })),
  }
}

const tabs = (): FakeTerminal[] =>
  Object.values(readState(statePath).terminals).filter((t) => t.labels['factory.key'] === KEY)
const liveTab = (): FakeTerminal => {
  const live = tabs().filter((t) => t.state === 'live')
  expect(live).toHaveLength(1)
  return live[0] as FakeTerminal
}
const change = (address: string, patch: Partial<FakeTerminal>) =>
  withState(statePath, (state) => {
    Object.assign(state.terminals[address] as FakeTerminal, patch)
  })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-keep-'))
  statePath = statePathOf(join(dir, 'calls.jsonl'))
  mkdirSync(join(dir, 'team'))
  mkdirSync(join(dir, 'projects', 'p'), { recursive: true })
  writeFileSync(join(dir, 'team', `${MEMBER}.md`), '# Queue Manager\n')
  writeFileSync(
    join(dir, 'accounts.json'),
    JSON.stringify({ accounts: { 'max-1': { dir: '/accounts/max-1' }, 'max-2': { dir: '/accounts/max-2' } } }),
  )
  const fake = resolve(import.meta.dir, '../fakes/hc.ts')
  writeFileSync(
    join(dir, 'hc'),
    `#!/bin/sh\nFACTORY_FAKE_LOG='${join(dir, 'calls.jsonl')}' exec '${process.execPath}' '${fake}' "$@"\n`,
  )
  chmodSync(join(dir, 'hc'), 0o755)
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('a member tab kept alive', () => {
  test('a shift ending at 190k tokens is followed by /clear, one at 120k is not', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    await w.endShift(120_000)
    expect(await w.pass()).toEqual({ did: 'idle' })
    await w.wake('referral:2', 'another')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    await w.endShift(190_000)
    expect(await w.pass()).toEqual({ did: 'cleared', shift: '2' })
    expect(liveTab().sent.filter((text) => text === '/clear')).toHaveLength(1)
    expect(liveTab().sent.at(-1)).toBe('/clear')
    expect(await w.pass()).toEqual({ did: 'idle' })
  })

  test('a killed terminal is replaced on the next wake, and one killed mid-shift is sent the shift again', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    const first = liveTab().address
    // the host restarted: the core brought the terminal back as a shell
    await change(first, { argv: ['zsh'], status: null })
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    const second = liveTab()
    expect(second.address).not.toBe(first)
    expect(second.argv).not.toContain('--resume')
    expect(second.sent).toEqual([expect.stringMatching(/^Shift 1\. Wake: a referral\. /)])

    await w.endShift(100_000)
    await change(second.address, { state: 'finished', status: null, exit_code: 137 })
    await w.wake('referral:2', 'another')
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '2' })
    expect(liveTab().sent).toEqual([expect.stringMatching(/^Shift 2\. Wake: another\. /)])
  })

  test('a limit_stop moves the tab to the next account', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    const first = liveTab().address
    w.clock.advance(60_000)
    await w.hook('stop-failure', { error: 'rate_limit' })
    expect(await w.pass()).toMatchObject({ did: 'sent', shift: '1' })
    expect(liveTab().address).not.toBe(first)
    expect(w.accounts).toEqual(['max-1', 'max-2'])
    expect(liveTab().env.CLAUDE_CONFIG_DIR).toBe('/accounts/max-2')
    expect(liveTab().sent).toEqual([expect.stringMatching(/^Shift 1\. /)])
  })

  test('pause all ends a running shift in under a minute and starts no tab', async () => {
    const w = world()
    await w.wake('referral:1', 'a referral')
    await w.pass()
    const address = liveTab().address
    await change(address, { status: { state: 'working' } })
    await w.uses.pause({ member: 'owner', target: 'all', reason: 'a drill', by: 'owner' })
    w.clock.advance(30_000)
    expect(await w.pass()).toEqual({ did: 'failed', shift: '1' })
    expect(liveTab().keys).toEqual([['interrupt']])
    await change(address, { state: 'finished', status: null, exit_code: 137 })
    expect(await w.pass()).toEqual({ did: 'idle' })
    expect(tabs()).toHaveLength(1)
  })
})
