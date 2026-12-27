import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { HcTerminals } from '../../src/adapters/hc/terminals.ts'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import { inputTextOf, openCode, sessionIdOf } from '../../src/adapters/programs/opencode.ts'
import { loadLeadSettings } from '../../src/adapters/leads/settings.ts'
import { leadPrograms } from '../../src/adapters/programs/programs.ts'
import type { StartTerminal } from '../../src/domains/leads/ports.ts'
import {
  openCodeScreen,
  readState,
  statePathOf,
  withState,
  type FakeTerminal,
} from '../../../../tests/scenarios/fakes/hc-state.ts'

const profile = openCode({
  bin: '/opt/oc-lead',
  pluginDir: '/release/integrations/opencode/factory-lead',
  dbDir: '/data/opencode/lead',
})

describe('the opencode profile', () => {
  test('a start is the launcher, the tier and effort words, the session of the key and the brief last', () => {
    expect(profile.start({ key: 'lead-4279-1', tier: 'open', effort: 'high', prompt: 'the brief' })).toEqual([
      '/opt/oc-lead',
      '--tier',
      'open',
      '--effort',
      'high',
      '--session',
      'ses_lead-4279-1',
      'the brief',
    ])
  })

  test('its background tasks are shells, which are processes below its own; Claude Code lists subagents that are not', () => {
    expect(profile.backgroundIsProcess).toBe(true)
    expect(profile.helpers).toEqual(['opencode.exe'])
    expect(claudeCode({ accountsFile: '/none', home: '/home' }).backgroundIsProcess).toBeUndefined()
  })

  test('the session id is OpenCode-valid whatever the key holds', () => {
    expect(sessionIdOf('lead-12-3')).toBe('ses_lead-12-3')
    expect(sessionIdOf('weird key/with:chars')).toBe('ses_weird-key-with-chars')
  })

  test('a resume goes on with the session and the tier the earlier terminal ran on, never the table now', () => {
    const argv = profile.resume({
      key: 'lead-4279-1',
      tier: 'haiku',
      effort: 'low',
      prompt: 'a note',
      session: 'ses_lead-4279-1',
      earlier: [['/opt/oc-lead', '--tier', 'open', '--effort', 'high', '--session', 'ses_lead-4279-1', 'the brief']],
    })
    expect(argv).toEqual([
      '/opt/oc-lead',
      '--tier',
      'open',
      '--effort',
      'high',
      '--session',
      'ses_lead-4279-1',
      'a note',
    ])
  })

  test('a session that is no OpenCode id is replaced by the key’s own', () => {
    const argv = profile.resume({
      key: 'lead-5-1',
      tier: 'open',
      effort: 'high',
      prompt: 'x',
      session: 'c-1 --evil',
      earlier: [],
    })
    expect(argv.slice(5, 7)).toEqual(['--session', 'ses_lead-5-1'])
  })

  test('the environment names the plugin, takes any account and sets nothing of Claude Code', async () => {
    for (const account of ['default', 'me', 'not-in-any-registry']) {
      const env = await profile.environment(account)
      expect(env).toEqual({ ok: true, value: { OC_LEAD_PLUGINS: '/release/integrations/opencode/factory-lead' } })
    }
  })

  test('only the launcher is the agent, never the shell the core put in its place', () => {
    expect(profile.runs(['/opt/oc-lead', '--tier', 'open'])).toBe(true)
    expect(profile.runs(['/bin/zsh', '-l'])).toBe(false)
    expect(profile.runs([])).toBe(false)
  })

  test('a drawn screen takes text and shows no draft; an empty one takes nothing; a failed turn is continued', () => {
    expect(profile.atPrompt('  OpenCode  \n  ask anything', {})).toBe(true)
    expect(profile.atPrompt('  OpenCode  ', { pressOnly: true })).toBe(false)
    expect(profile.atPrompt('  \n ')).toBe(false)
    expect(profile.apiErrorPrompt('OpenCode')).toBe('empty')
    expect(profile.apiErrorPrompt('')).toBe('none')
    expect(profile.startAnswer('anything')).toBeNull()
    expect(profile.submitKeys).toEqual(['enter'])
  })

  test('the input box is read off the screen: the lines of the box, never the sidebar, the placeholder or the model line', () => {
    expect(inputTextOf(openCodeScreen(''))).toBe('')
    expect(inputTextOf(openCodeScreen('your wait is over: its time has come'))).toBe(
      'your wait is over: its time has come',
    )
    expect(inputTextOf(openCodeScreen('one\ntwo'))).toBe('one\ntwo')
    expect(inputTextOf('no box on this screen')).toBe('')
    expect(inputTextOf(openCodeScreen('Ask anything... "Fix broken tests"'))).toBe('')
  })

  test('it reports the events its plugin sends, and has no limit wall; its transcript is its database', async () => {
    expect(profile.events).toEqual(['session_started', 'turn_started', 'turn_ended', 'api_error', 'session_ended'])
    expect(await profile.transcriptDirs()).toEqual(['/data/opencode/lead'])
  })

  test('the brief section: the review by the reviewer subagent, a handoff without it, no model id', () => {
    const section = profile.brief?.({ issue: 4279, worktree: '/trees/a' }) ?? ''
    expect(section).toContain('@implementer')
    expect(section).toContain('agw review prepare --cwd /trees/a')
    expect(section).toContain('--thread factory-4279')
    expect(section).toContain('--min standard')
    expect(section).toContain('agw review covered')
    expect(section).toContain('`subagent` tool with `agent: reviewer`')
    expect(section).toContain('--reviewer <model> --session "$FACTORY_SESSION"')
    expect(section).toContain('factory issue block 4279 --reason')
    expect(section).toContain('fallow dead-code --format compact > /tmp/fallow-4279.txt')
    expect(section).toContain('fallow dead-code --summary')
    expect(section).toContain('`gh pr merge --admin` is refused')
    expect(section).not.toMatch(/claude-|gpt-|deepseek|opus|sonnet|haiku/i)
  })
})

describe('the settings and the profile list', () => {
  test('FACTORY_OPENCODE_BIN is the one setting; the default is the dotfiles launcher', () => {
    const home = join(tmpdir(), 'oc-home')
    const base = { HOME: home }
    expect(loadLeadSettings(base).openCodeBin).toBe(`${home}/SourceRoot/dotfiles/scripts/oc-lead`)
    expect(loadLeadSettings({ ...base, FACTORY_OPENCODE_BIN: '/x/oc' }).openCodeBin).toBe('/x/oc')
    expect(loadLeadSettings(base).openCodePlugin).toMatch(/integrations\/opencode\/factory-lead$/)
  })

  test('this release has the claude-code and the opencode profile', () => {
    const ids = leadPrograms(loadLeadSettings({ HOME: join(tmpdir(), 'oc-home') })).map((p) => p.id)
    expect(ids).toEqual(['claude-code', 'opencode'])
  })
})

describe('through herdr-core', () => {
  let dir: string
  let statePath: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'opencode-'))
    statePath = statePathOf(join(dir, 'calls.jsonl'))
    const fake = resolve(import.meta.dir, '../../../../tests/scenarios/fakes/hc.ts')
    writeFileSync(
      join(dir, 'hc'),
      `#!/bin/sh\nFACTORY_FAKE_LOG='${join(dir, 'calls.jsonl')}' exec '${process.execPath}' '${fake}' "$@"\n`,
    )
    chmodSync(join(dir, 'hc'), 0o755)
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const terminals = () =>
    new HcTerminals({
      bin: join(dir, 'hc'),
      programs: [claudeCode({ accountsFile: join(dir, 'none.json'), home: dir }), profile],
      agentToken: 'agent-token',
      apiUrl: 'http://127.0.0.1:1',
      deliverWaitMs: 50,
      pollMs: 10,
    })

  const input = (key: string): StartTerminal => ({
    key,
    cwd: dir,
    space: dir,
    prompt: 'Factory, Issue 7: the brief',
    tier: 'open',
    effort: 'high',
    account: 'me',
    env: { PROJECT_FLAG: '1' },
    tabName: 'Issue 7',
    program: 'opencode',
  })

  const only = (key: string): FakeTerminal => {
    const found = Object.values(readState(statePath).terminals).filter((t) => t.labels['factory.key'] === key)
    expect(found).toHaveLength(1)
    return found[0] as FakeTerminal
  }

  test('the terminal runs the launcher, carries the label, and its environment has the factory variables, the project env and the plugin', async () => {
    const started = await terminals().start(input('lead-7-1'))
    expect(started.ok && started.value.agent).toBe(true)
    const terminal = only('lead-7-1')
    expect(terminal.argv[0]).toBe('/opt/oc-lead')
    expect(terminal.argv.slice(1)).toEqual([
      '--tier',
      'open',
      '--effort',
      'high',
      '--session',
      'ses_lead-7-1',
      'Factory, Issue 7: the brief',
    ])
    expect(terminal.labels['factory.program']).toBe('opencode')
    expect(terminal.env).toMatchObject({
      FACTORY_SESSION: 'lead-7-1',
      FACTORY_ROLE: 'lead',
      FACTORY_TOKEN: 'agent-token',
      FACTORY_URL: 'http://127.0.0.1:1',
      PROJECT_FLAG: '1',
      OC_LEAD_PLUGINS: '/release/integrations/opencode/factory-lead',
    })
    expect(terminal.env.CLAUDE_ACCOUNT_PICKED).toBeUndefined()
    expect(terminal.env.CLAUDE_CONFIG_DIR).toBeUndefined()
  })

  /** A live OpenCode lead whose box is drawn as the real one is. */
  const openLead = async (key: string): Promise<string> => {
    const started = await terminals().start(input(key))
    const address = started.ok ? started.value.address : ''
    await withState(statePathOf(join(dir, 'calls.jsonl')), (state) => {
      const terminal = state.terminals[address]
      if (terminal) Object.assign(terminal, { openCodeBox: {}, screen: openCodeScreen('') })
    })
    return address
  }

  test('a wake to an idle lead is submitted: its input ends empty and a turn started', async () => {
    const address = await openLead('lead-8-1')
    const typed = await terminals().type({
      terminal: address,
      text: 'your wait is over: its time has come',
      force: false,
    })
    expect(typed).toEqual({ ok: true, value: 'typed' })
    const terminal = only('lead-8-1')
    expect(terminal.sent).toEqual(['your wait is over: its time has come'])
    expect(inputTextOf(terminal.screen)).toBe('')
    expect(terminal.keys).toEqual([['enter']])
    expect(terminal.turn).toBe(1)
  })

  test('a paste that no Enter submits is not a delivery: the keys are pressed again, then the send is uncertain', async () => {
    const address = await openLead('lead-8-2')
    await withState(statePathOf(join(dir, 'calls.jsonl')), (state) => {
      const terminal = state.terminals[address]
      if (terminal) terminal.openCodeBox = { keysIgnored: true }
    })
    const typed = await terminals().type({ terminal: address, text: 'a wake', force: false })
    expect(typed.ok).toBe(false)
    expect(!typed.ok && typed.error.kind).toBe('timeout')
    const terminal = only('lead-8-2')
    expect(terminal.keys).toHaveLength(3)
    expect(inputTextOf(terminal.screen)).toBe('a wake')
  })

  test('a refusal after the send is uncertain, never busy: the text is already out', async () => {
    const address = await openLead('lead-8-5')
    await withState(statePathOf(join(dir, 'calls.jsonl')), (state) => {
      const terminal = state.terminals[address]
      if (terminal) terminal.openCodeBox = { keysRefused: true }
    })
    const typed = await terminals().type({ terminal: address, text: 'a wake', force: false })
    expect(!typed.ok && typed.error.detail.startsWith('uncertain')).toBe(true)
  })

  test('Claude Code is delivered as before: the send is the delivery, no key is pressed after it', async () => {
    const started = await terminals().start(input('lead-8-3'))
    const address = started.ok ? started.value.address : ''
    await withState(statePathOf(join(dir, 'calls.jsonl')), (state) => {
      const terminal = state.terminals[address]
      if (terminal) {
        terminal.labels['factory.program'] = 'claude-code'
        terminal.argv = ['claude']
      }
    })
    const typed = await terminals().type({ terminal: address, text: 'a note', force: false })
    expect(typed).toEqual({ ok: true, value: 'typed' })
    expect(only('lead-8-3').keys ?? []).toEqual([])
  })

  test('holdsDraft: text in the box is a draft, an empty box and a program that is not read back are not', async () => {
    const address = await openLead('lead-8-4')
    expect(await terminals().holdsDraft('lead-8-4')).toEqual({ ok: true, value: false })
    await withState(statePathOf(join(dir, 'calls.jsonl')), (state) => {
      const terminal = state.terminals[address]
      if (terminal) terminal.screen = openCodeScreen('your wait is over')
    })
    expect(await terminals().holdsDraft('lead-8-4')).toEqual({ ok: true, value: true })
    expect(await terminals().holdsDraft('lead-8-3')).toEqual({ ok: true, value: false })
    expect(await terminals().holdsDraft('lead-9-9')).toEqual({ ok: true, value: false })
  })
})
