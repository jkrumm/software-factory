import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { VERB_CALLERS, VERB_DOCS, verbIndex } from '@software-factory/contract'
import { HcTerminals } from '../../src/adapters/hc/terminals.ts'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import { openCode } from '../../src/adapters/programs/opencode.ts'
import { buildBrief } from '../../src/domains/leads/brief.ts'
import type { LeadProgram, StartTerminal } from '../../src/domains/leads/ports.ts'
import { threadSeat } from '../../src/domains/threads/seat.ts'
import { issueId } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { readState, statePathOf, withState, type FakeTerminal } from '../../../../tests/scenarios/fakes/hc-state.ts'

// The herdr-core adapter against the scenarios' fake `hc`: what a terminal runs comes from its program's profile.

let dir: string
let statePath: string
const prepared: string[] = []

/** What a lead's `--settings` carries: no auto memory, the default output style, the skills it lists by name only. */
const LEAD_SETTINGS = JSON.stringify({
  autoMemoryEnabled: false,
  outputStyle: 'default',
  skillOverrides: Object.fromEntries(
    'analyze archify backend-audit backend-standard brain documents draw factory fin herdr home lenses mail maturation-cycle plan podcast router upgrade-deps'
      .split(' ')
      .map((skill) => [skill, 'name-only']),
  ),
})

/** The settings' own keys, its hooks (`lead-live.test.ts`) following them. */
const WITH_HOOKS = expect.stringContaining(`${LEAD_SETTINGS.slice(0, -1)},"hooks":`)

/** A profile that is not Claude Code: every part the adapter asks for is its own. */
const stub: LeadProgram = {
  id: 'stub',
  start: ({ tier, prompt }) => ['stub-agent', 'go', tier, prompt],
  resume: ({ session, prompt }) => ['stub-agent', 'again', session, prompt],
  environment: async (account) => ok({ STUB_ACCOUNT: account }),
  prepare: async ({ cwd }) => {
    prepared.push(cwd)
    return ok(undefined)
  },
  runs: (argv) => argv[0] === 'stub-agent',
  atPrompt: () => true,
  apiErrorPrompt: () => 'none',
  submitKeys: ['enter'],
  startAnswer: () => null,
  events: ['turn_started', 'turn_ended'],
  transcriptDirs: async () => [],
}

const terminals = () =>
  new HcTerminals({
    bin: join(dir, 'hc'),
    programs: [claudeCode({ accountsFile: join(dir, 'no-accounts.json'), home: dir }), stub],
    deliverWaitMs: 50,
    pollMs: 10,
  })

const input = (key: string, extra: Partial<StartTerminal> = {}): StartTerminal => ({
  key,
  cwd: dir,
  space: dir,
  prompt: 'Factory, Issue 7: the brief',
  tier: 'sonnet',
  effort: 'high',
  account: 'default',
  tabName: 'Issue 7',
  ...extra,
})

const only = (key: string): FakeTerminal => {
  const found = Object.values(readState(statePath).terminals).filter((t) => t.labels['factory.key'] === key)
  expect(found).toHaveLength(1)
  return found[0] as FakeTerminal
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'program-'))
  statePath = statePathOf(join(dir, 'calls.jsonl'))
  const fake = resolve(import.meta.dir, '../../../../tests/scenarios/fakes/hc.ts')
  writeFileSync(
    join(dir, 'hc'),
    `#!/bin/sh\nFACTORY_FAKE_LOG='${join(dir, 'calls.jsonl')}' exec '${process.execPath}' '${fake}' "$@"\n`,
  )
  chmodSync(join(dir, 'hc'), 0o755)
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

beforeEach(() => {
  prepared.length = 0
})

describe('the stop key', () => {
  test('a turn that goes on past the process limit answers still_working, not a timeout', async () => {
    const hc = new HcTerminals({
      bin: join(dir, 'hc'),
      programs: [claudeCode({ accountsFile: join(dir, 'no-accounts.json'), home: dir }), stub],
      processTimeoutMs: 1_500,
      interruptWatchMs: 2_000,
    })
    await withState(statePath, (state) => {
      state.terminals.t800 = {
        address: 't800',
        labels: {},
        state: 'live',
        status: { state: 'working' },
        keepsWorking: true,
        screen: '',
        sent: [],
        reported: true,
        turn: 1,
        exit_code: null,
        argv: ['stub-agent'],
        cwd: dir,
        env: {},
        name: 'team-x',
      }
    })
    expect(await hc.interrupt('t800')).toEqual(ok('still_working'))
  })
})

describe("a terminal's token", () => {
  test("a lead's is made for its key, any other key keeps the shared one", async () => {
    const hc = new HcTerminals({
      bin: join(dir, 'hc'),
      programs: [claudeCode({ accountsFile: join(dir, 'no-accounts.json'), home: dir }), stub],
      agentToken: 'shared-agent-token',
      leadToken: (key) => `own-${key}`,
      deliverWaitMs: 50,
      pollMs: 10,
    })
    const tokenOf = async (key: string, extra: Partial<StartTerminal> = {}) => {
      await hc.start(input(key, { program: 'stub', ...extra }))
      return only(key).env.FACTORY_TOKEN
    }
    expect(await tokenOf('lead-7-2')).toBe('own-lead-7-2')
    expect(await tokenOf('probe-7')).toBe('shared-agent-token')
  })
})

describe("a chat agent's resume", () => {
  test('runs on the seat it is given, whatever a terminal of a failed resume ran on', () => {
    const argv = claudeCode({ accountsFile: join(dir, 'no-accounts.json'), home: dir }).resume({
      key: 'thread-1',
      tier: 'opus',
      effort: 'medium',
      prompt: 'Message 2 waits',
      session: 'talk-1',
      earlier: [['claude', '--model', 'haiku', '--effort', 'low']],
      member: { charter: '/c.md', disallowedTools: [] },
    })
    expect(argv.join(' ')).toContain('--model opus --effort medium')
    expect(argv.join(' ')).toContain('--resume talk-1')
  })
})

describe("a lead's compaction limit", () => {
  const claude = () => claudeCode({ accountsFile: join(dir, 'no-accounts.json'), home: dir })
  const seat = { key: 'lead-2-1', tier: 'opus', effort: 'medium', prompt: 'go' } as const
  const settingsOf = (argv: string[]) => argv[argv.indexOf('--settings') + 1] ?? ''

  test('stands in the settings at start and at resume', () => {
    const start = claude().start({ ...seat, compactWindow: 200_000 })
    const resume = claude().resume({ ...seat, session: 's-2', earlier: [], compactWindow: 200_000 })
    expect(settingsOf(start)).toContain('"autoCompactWindow":200000')
    expect(settingsOf(resume)).toContain('"autoCompactWindow":200000')
  })

  test('with none given the settings are as before', () => {
    expect(settingsOf(claude().start(seat))).toEqual(WITH_HOOKS)
  })

  test("a team member's and a chat's settings never carry it", () => {
    for (const member of [
      { charter: '/c.md', disallowedTools: [] },
      { charter: '/c.md', disallowedTools: [], live: true as const },
    ]) {
      expect(
        claude()
          .start({ ...seat, member, compactWindow: 200_000 })
          .join(' '),
      ).not.toContain('autoCompactWindow')
    }
  })
})

describe('a lead program', () => {
  test('a brief with the OpenCode section keeps the verb index and no order to read help first', () => {
    const verbs = verbIndex({ caller: 'agent', docs: VERB_DOCS, callers: VERB_CALLERS }).join('\n')
    const opencode = openCode({ bin: '/opt/oc-lead', pluginDir: '/plugin', dbDir: '/db' })
    const brief = buildBrief({
      issue: { id: issueId(7), number: 7, repo: 'example', title: 'a fixed Issue', kind: 'bug', origin: 'you' },
      attempt: 1,
      worktree: { path: '/w/factory-7-1', branch: 'factory/7-1' },
      notes: [],
      notesMore: 0,
      verbs,
      program: opencode.brief?.({ issue: 7, worktree: '/w/factory-7-1' }) ?? null,
    })
    expect(brief).toContain('## Your program')
    expect(brief).toContain(verbs)
    expect(brief).not.toContain("Before a verb's first call")
  })

  test('a stub profile gives the argv, the environment and the label; its step runs before the start', async () => {
    const started = await terminals().start(input('lead-7-1', { program: 'stub', env: { PROJECT_FLAG: '1' } }))
    expect(started.ok && started.value.agent).toBe(true)
    const terminal = only('lead-7-1')
    expect(terminal.argv).toEqual(['stub-agent', 'go', 'sonnet', 'Factory, Issue 7: the brief'])
    expect(terminal.labels['factory.program']).toBe('stub')
    expect(terminal.env).toMatchObject({ PROJECT_FLAG: '1', STUB_ACCOUNT: 'default', FACTORY_SESSION: 'lead-7-1' })
    expect(terminal.env).toMatchObject({ CARGO_BUILD_JOBS: '4', RUST_TEST_THREADS: '4', NEXTEST_TEST_THREADS: '4' })
    expect(terminal.env.CLAUDE_ACCOUNT_PICKED).toBeUndefined()
    expect(prepared).toEqual([dir])
  })

  test('with no program named, Claude Code starts as before and the terminal is labelled claude-code', async () => {
    await terminals().start(input('lead-8-1'))
    const terminal = only('lead-8-1')
    expect(terminal.argv).toEqual([
      'claude',
      '--dangerously-skip-permissions',
      '--model',
      'sonnet',
      '--effort',
      'high',
      '--strict-mcp-config',
      '--settings',
      WITH_HOOKS,
      'Factory, Issue 7: the brief',
    ])
    expect(terminal.labels['factory.program']).toBe('claude-code')
    expect(terminal.env.CLAUDE_ACCOUNT_PICKED).toBe('default')
    // a suggested prompt in the input box would read as a draft
    expect(terminal.env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION).toBe('false')
  })

  test('a terminal of the previous release carries no label: it is Claude Code, and resumes as Claude Code on what it ran', async () => {
    await withState(statePath, (state) => {
      state.terminals.t900 = {
        address: 't900',
        labels: { 'factory.key': 'lead-9-1' },
        state: 'finished',
        status: null,
        reported: true,
        turn: 3,
        exit_code: 137,
        argv: ['claude', '--dangerously-skip-permissions', '--model', 'opus', '--effort', 'xhigh', 'old brief'],
        cwd: dir,
        env: {},
        name: 'lead-9-1',
        screen: '',
        sent: [],
      }
    })
    const found = await terminals().find('lead-9-1')
    expect(found.ok && found.value.map((t) => t.agent)).toEqual([true])
    // A role table that names another program does not hand the session over: the program it ran on resumes it.
    const revived = await terminals().revive({ ...input('lead-9-1', { program: 'stub' }), session: 's-9' })
    expect(revived.ok).toBe(true)
    const terminal = only('lead-9-1')
    expect(terminal.argv).toEqual([
      'claude',
      '--dangerously-skip-permissions',
      '--model',
      'opus',
      '--effort',
      'xhigh',
      '--strict-mcp-config',
      '--settings',
      WITH_HOOKS,
      '--resume',
      's-9',
      'Factory, Issue 7: the brief',
    ])
    expect(terminal.labels['factory.program']).toBe('claude-code')
  })

  test('a fresh start replaces a finished terminal that did work, which a plain start takes for the session', async () => {
    await terminals().start(input('lead-12-1', { program: 'stub' }))
    await withState(statePath, (state) => {
      const done = Object.values(state.terminals).find((t) => t.labels['factory.key'] === 'lead-12-1')
      if (done) Object.assign(done, { state: 'finished', reported: true, turn: 2, exit_code: 137 })
    })
    const old = only('lead-12-1').address
    const plain = await terminals().start(input('lead-12-1', { program: 'stub' }))
    expect(plain.ok && plain.value.address).toBe(old)
    const fresh = await terminals().start(input('lead-12-1', { program: 'stub', fresh: true }))
    expect(fresh.ok && fresh.value.address).not.toBe(old)
    expect(only('lead-12-1').state).toBe('live')
  })

  test('a revive that finds the agent running says so and starts nothing', async () => {
    const first = await terminals().start(input('lead-11-1', { program: 'stub' }))
    const again = await terminals().revive({ ...input('lead-11-1', { program: 'stub' }), session: 's-11' })
    expect(first.ok && again.ok && again.value).toMatchObject({
      address: first.ok ? first.value.address : '',
      wasRunning: true,
    })
    expect(only('lead-11-1').argv[1]).toBe('go')
  })

  test('findMany looks several keys up in one terminal.list with no label filter, finished terminals included', async () => {
    await withState(statePath, (state) => {
      const at = (address: string, key: string, live: boolean) => {
        state.terminals[address] = {
          address,
          labels: { 'factory.key': key },
          state: live ? 'live' : 'finished',
          status: live ? { state: 'idle' } : null,
          reported: true,
          turn: 1,
          exit_code: live ? null : 0,
          argv: ['stub-agent'],
          cwd: dir,
          env: {},
          name: key,
          screen: '',
          sent: [],
        }
      }
      at('t930', 'lead-20-1', true)
      at('t931', 'lead-20-2', false)
    })
    const listCalls = (): unknown[] => {
      const log = join(dir, 'calls.jsonl')
      if (!existsSync(log)) return []
      return readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { tool: string; args: [string, string] })
        .filter((call) => call.tool === 'hc' && call.args[0] === 'terminal.list')
        .map((call) => JSON.parse(call.args[1]))
    }
    const before = listCalls().length
    const found = await terminals().findMany(['lead-20-1', 'lead-20-2', 'lead-20-3'])
    expect(listCalls().slice(before)).toEqual([{ all: true }])
    expect(found.ok && [...found.value].map(([key, list]) => [key, list.map((t) => t.live)])).toEqual([
      ['lead-20-1', [true]],
      ['lead-20-2', [false]],
      ['lead-20-3', []],
    ])
  })

  test('a session a program of a later release ran is never resumed by another', async () => {
    await withState(statePath, (state) => {
      state.terminals.t901 = {
        address: 't901',
        labels: { 'factory.key': 'lead-10-1', 'factory.program': 'later' },
        state: 'finished',
        status: null,
        reported: true,
        turn: 1,
        exit_code: 137,
        argv: ['later-agent'],
        cwd: dir,
        env: {},
        name: 'lead-10-1',
        screen: '',
        sent: [],
      }
    })
    const found = await terminals().find('lead-10-1')
    expect(found.ok && found.value.map((t) => t.agent)).toEqual([false])
    const revived = await terminals().revive({ ...input('lead-10-1'), session: 's-10' })
    expect(revived.ok ? 'started' : revived.error.kind).toBe('refused')
    expect(only('lead-10-1').address).toBe('t901')
  })

  const member = (charter: string) => ({
    prompt: '',
    member: { charter, disallowedTools: ['Edit'], token: 'member-token', usageLane: 'team-x', role: 'member-x' },
  })

  test('a member never runs on a program that drops its charter and refused tools, nor without its charter', async () => {
    const charter = join(dir, 'charter-x.md')
    const onStub = await terminals().start(input('team-stub', { ...member(charter), program: 'stub' }))
    expect(onStub.ok ? 'started' : onStub.error.kind).toBe('refused')
    const noCharter = await terminals().start(input('team-none', member(join(dir, 'no-such-charter.md'))))
    expect(noCharter.ok ? 'started' : noCharter.error.detail).toContain('no charter at')
    expect(
      Object.values(readState(statePath).terminals).filter((t) => t.labels['factory.key']?.startsWith('team-')),
    ).toEqual([])
  })

  test('a member whose session ended is started fresh, never taken for a finished lead', async () => {
    const charter = join(dir, 'charter-y.md')
    writeFileSync(charter, '# Y\n')
    const first = await terminals().start(input('team-y', member(charter)))
    expect(first.ok).toBe(true)
    const address = only('team-y').address
    await withState(statePath, (state) => {
      const terminal = state.terminals[address]
      if (terminal) Object.assign(terminal, { state: 'finished', status: null, exit_code: 137, turn: 2 })
    })
    const again = await terminals().start(input('team-y', member(charter)))
    expect(again.ok && again.value.live).toBe(true)
    const terminal = only('team-y')
    expect(terminal.address).not.toBe(address)
    expect(terminal.env).toMatchObject({
      FACTORY_TOKEN: 'member-token',
      USAGE_LANE: 'team-x',
      FACTORY_ROLE: 'member-x',
      FACTORY_CALLER: 'member',
    })
    expect(terminal.env.CARGO_BUILD_JOBS).toBeUndefined()
    expect(terminal.argv.slice(-4)).toEqual(['--append-system-prompt-file', charter, '--disallowedTools', 'Edit'])
    expect(terminal.argv).not.toContain('--settings')
  })

  test('the agent of a chat starts in a checkout with its charter and settings and only the dialogs refused; a member does not', async () => {
    const checkout = join(dir, 'checkout')
    mkdirSync(join(checkout, '.git'), { recursive: true })
    mkdirSync(join(dir, 'data', 'threads'), { recursive: true })
    const chat = threadSeat({
      thread: 7,
      repos: ['argo', 'iris'],
      checkout,
      factory: dir,
      dataDir: join(dir, 'data'),
    })
    const { member: seated, charterParts: _parts, ...start } = chat
    const charter = seated.charter
    writeFileSync(charter, '# Chat\n')
    const started = await terminals().start({
      ...input(chat.key),
      ...start,
      prompt: '',
      member: { ...seated, token: '7.token' },
    })
    expect(started.ok).toBe(true)
    const terminal = only('thread-7')
    expect(terminal.cwd).toBe(checkout)
    expect(terminal.argv).toEqual([
      'claude',
      '--dangerously-skip-permissions',
      '--model',
      'sonnet',
      '--effort',
      'high',
      '--strict-mcp-config',
      '--append-system-prompt-file',
      charter,
      '--disallowedTools',
      'AskUserQuestion',
      'EnterPlanMode',
      'ExitPlanMode',
      '--settings',
      expect.stringMatching(/^\{"bashOutputMaxChars":128000,"hooks":\{"MessageDisplay":.*\}$/),
    ])
    expect(terminal.env).toMatchObject({
      FACTORY_THREAD: '7',
      FACTORY_THREAD_REPOS: 'argo,iris',
      FACTORY_THREAD_DIR: join(dir, 'data', 'threads', '7'),
      FACTORY_TOKEN: '7.token',
      FACTORY_ROLE: 'thread',
      USAGE_LANE: 'thread-7',
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
    })

    const refused = await terminals().start(input('team-in-checkout', { ...member(charter), cwd: checkout }))
    expect(refused.ok ? 'started' : refused.error.detail).toContain('cannot start in the checkout')
  })
})

describe('an owner plan session on an API error', () => {
  const RULE = '─'.repeat(60)
  const LOST = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
  const screenOf = (line: string, draft = '') => ['⏺ Reading', '', `⏺ ${line}`, '', RULE, `❯ ${draft}`, RULE].join('\n')

  async function plan(name: string, screen: string): Promise<void> {
    await withState(statePath, (state) => {
      state.terminals[name] = {
        address: name,
        labels: {},
        state: 'live',
        status: { state: 'blocked' },
        reported: true,
        turn: 0,
        exit_code: null,
        argv: ['claude'],
        cwd: dir,
        env: {},
        name: `plan-${name}`,
        screen,
        sent: [],
      }
    })
  }

  test('the screen that is watched for a change leaves out the status line below the box', async () => {
    const above = screenOf(LOST)
    await plan('tidle', [above, '  88% cold | 1h 0min', '  argo'].join('\n'))
    expect(await terminals().screen('tidle')).toEqual(ok(above))
  })

  test('a continue goes only into the lost line over an empty prompt: another error and a draft of his get nothing', async () => {
    await plan('tlost', screenOf(LOST))
    await plan('tother', screenOf('API Error: 529 {"type":"overloaded_error"}'))
    await plan('tdraft', screenOf(LOST, 'half a sentence of his'))
    const hc = terminals()
    expect(await hc.resumePlan({ name: 'plan-tlost', text: 'continue now' })).toEqual(ok('continued'))
    expect(await hc.resumePlan({ name: 'plan-tother', text: 'continue now' })).toEqual(ok('busy'))
    expect(await hc.resumePlan({ name: 'plan-tdraft', text: 'continue now' })).toEqual(ok('busy'))
    expect(await hc.resumePlan({ name: 'plan-gone', text: 'continue now' })).toEqual(ok('busy'))
    const sent = (name: string) => readState(statePath).terminals[name]?.sent
    expect(sent('tlost')).toEqual(['continue now'])
    expect(sent('tother')).toEqual([])
    expect(sent('tdraft')).toEqual([])
  })
})

describe('a session the owner started by hand', () => {
  async function shell(name: string, status: { state: string; app?: string } | null): Promise<void> {
    await withState(statePath, (state) => {
      state.terminals[name] = {
        address: name,
        labels: {},
        state: 'live',
        status,
        reported: status !== null,
        turn: 0,
        exit_code: null,
        argv: ['/bin/zsh', '-l'],
        cwd: dir,
        env: {},
        name: `own-${name}`,
        screen: '',
        sent: [],
      }
    })
  }

  test('a shell with Claude Code running in it gets the note, one whose Claude ended or never ran gets nothing', async () => {
    await shell('trun', { state: 'idle', app: 'claude-code' })
    await shell('tended', null)
    await shell('tother', { state: 'idle' })
    const hc = terminals()
    expect(await hc.hears('trun')).toEqual(ok(undefined))
    expect(await hc.type({ terminal: 'trun', text: 'a note', force: true })).toEqual(ok('typed'))
    for (const name of ['tended', 'tother']) {
      const typed = await hc.type({ terminal: name, text: 'a note', force: true })
      expect(!typed.ok && typed.error.detail).toBe(`${name} runs /bin/zsh, not the agent; nothing was typed`)
      expect((await hc.hears(name)).ok).toBe(false)
      expect(readState(statePath).terminals[name]?.sent).toEqual([])
    }
    expect(readState(statePath).terminals.trun?.sent).toEqual(['a note'])
  })
})

describe('the step before a start that hangs', () => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  test('is told as not finished in its time, and the child it was waiting on is gone too', async () => {
    const pids = join(dir, 'hung.pid')
    const script = join(dir, 'hung-pretrust')
    // The shell records its child and waits for it: a kill of the shell alone leaves that child behind.
    writeFileSync(script, `#!/bin/sh\nsleep 60 &\necho $! > ${pids}\nwait\n`)
    chmodSync(script, 0o755)
    const program = claudeCode({ pretrustBin: script, accountsFile: join(dir, 'no-accounts.json'), home: dir })

    const prepared = await program.prepare({ cwd: dir, account: 'default', timeoutMs: 2000 })

    expect(prepared).toEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'gone', detail: `${script} did not finish in 2 s for ${dir}` }),
    })
    const child = Number(readFileSync(pids, 'utf8'))
    expect(child).toBeGreaterThan(1)
    for (let i = 0; i < 100 && alive(child); i++) await Bun.sleep(20)
    expect(alive(child)).toBe(false)
  })
})

describe('the account questions of a resumed session', () => {
  const RULE = '▔'.repeat(20)
  const first = [
    RULE,
    '  This session belongs to another account',
    '  ❯ Exit Claude Code',
    '    Change login',
    '    Copy to <account> and continue',
    '  Enter to confirm · Esc to exit',
  ].join('\n')
  const second = [
    RULE,
    '  Copy this session to <account>?',
    '    Continue',
    '  ❯ Go Back',
    '  Enter to confirm · Esc to cancel',
  ].join('\n')
  const questioned = () =>
    new HcTerminals({
      bin: join(dir, 'hc'),
      programs: [claudeCode({ accountsFile: join(dir, 'no-accounts.json'), home: dir })],
      deliverWaitMs: 100,
      pollMs: 10,
    })

  test('a second question drawn after the first was answered is answered by the start', async () => {
    await withState(statePath, (state) => {
      state.runDialogs = [first]
      state.runLate = { afterGets: 3, screen: second }
    })
    expect(await questioned().revive({ ...input('lead-91-1'), session: 's-91' })).toMatchObject({ ok: true })
    expect(only('lead-91-1').keys).toEqual([
      ['down', 'down', 'enter'],
      ['up', 'enter'],
    ])
  })

  test('one drawn after the start is answered at the next look, and a screen that is no question gets no key', async () => {
    await withState(statePath, (state) => {
      state.runDialogs = [first]
    })
    const terminals = questioned()
    await terminals.revive({ ...input('lead-92-1'), session: 's-92' })
    const show = (screen: string) =>
      withState(statePath, (state) => {
        for (const terminal of Object.values(state.terminals))
          if (terminal.labels['factory.key'] === 'lead-92-1') terminal.screen = screen
      })
    await show('⏺ The dialog says: Copy this session to <account>?')
    expect(await terminals.answerStart('lead-92-1')).toEqual(ok(false))
    await show(second)
    expect(await terminals.answerStart('lead-92-1')).toEqual(ok(true))
    expect(only('lead-92-1').keys).toEqual([
      ['down', 'down', 'enter'],
      ['up', 'enter'],
    ])
  })
})
