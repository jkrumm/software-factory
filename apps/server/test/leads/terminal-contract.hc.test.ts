import { afterAll, beforeAll } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { HcTerminals } from '../../src/adapters/hc/terminals.ts'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import type { LeadProgram, StartTerminal, TerminalInfo } from '../../src/domains/leads/ports.ts'
import { ok } from '../../src/kernel/result.ts'
import { type TerminalHarness, terminalContract } from '../support/terminal-contract.ts'

// The terminal contract against the real herdr-core, with `HC_CONTRACT=1` and `HC_BIN`. It never runs against the core
// that holds live agents: the core it starts has a home and a socket of its own under /tmp, and it runs on Linux only (on
// macOS a core registers with launchd under the one label the live core has).

const run = process.env.HC_CONTRACT === '1'
const AGENT = resolve(import.meta.dir, '../support/terminal-agent.ts')
const before = { ...process.env }
let home = ''

beforeAll(() => {
  if (!run) return
  if (process.platform !== 'linux') throw new Error('HC_CONTRACT runs on Linux only: see the head of this file')
  home = mkdtempSync('/tmp/hc-contract-')
  mkdirSync(join(home, 'repo'))
  // Whatever names a core or a terminal of another one is taken away before the first call.
  for (const name of Object.keys(process.env)) if (name.startsWith('HC_') && name !== 'HC_BIN') delete process.env[name]
  delete process.env.XDG_RUNTIME_DIR
  delete process.env.XDG_DATA_HOME
  process.env.HOME = home
  process.env.HC_SOCKET = join(home, 'core.sock')
  // The first call starts the core. One that does not listen on this socket is another one: nothing is run on it.
  Bun.spawnSync([process.env.HC_BIN ?? 'hc', 'ls'], { env: process.env })
  if (!existsSync(process.env.HC_SOCKET)) throw new Error(`no herdr-core on ${process.env.HC_SOCKET}: stopping`)
})

afterAll(() => {
  if (!run) return
  for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name]
  Object.assign(process.env, before)
  rmSync(home, { recursive: true, force: true })
})

/** Claude Code's own reading of a screen, over an agent that is a script. */
const script: LeadProgram = {
  ...claudeCode({ accountsFile: '/nonexistent', home: '/nonexistent' }),
  start: ({ prompt }) => [process.execPath, AGENT, prompt],
  resume: ({ session, prompt }) => [process.execPath, AGENT, '--resume', session, prompt],
  environment: async (account) => ok({ CONTRACT_ACCOUNT: account }),
  prepare: async () => ok(undefined),
  runs: (argv) => argv[1] === AGENT,
}

const port = () =>
  new HcTerminals({ bin: process.env.HC_BIN ?? 'hc', programs: [script], pollMs: 100, interruptWatchMs: 2_000 })

/** Waits until `read` answers something: the core learns of the agent's next screen a moment after it is told. */
async function until<T>(what: string, read: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const found = await read()
    if (found !== undefined) return found
    await Bun.sleep(100)
  }
  throw new Error(`never: ${what}`)
}

terminalContract(
  'herdr-core',
  async () => {
    const terminals = port()
    const keys = new Set<string>()
    const screen = async (terminal: TerminalInfo): Promise<string> => {
      const read = await terminals.screen(terminal.address)
      if (!read.ok) throw new Error(read.error.detail)
      return read.value
    }
    /** The terminal at this address as the port sees it now, of any key the case started. */
    const look = async (address: string): Promise<TerminalInfo | undefined> => {
      const found = await terminals.findMany([...keys])
      if (!found.ok) throw new Error(found.error.detail)
      return [...found.value.values()].flat().find((t) => t.address === address)
    }
    const type = async (terminal: TerminalInfo, text: string): Promise<boolean> => {
      const typed = await terminals.type({ terminal: terminal.address, text, force: false })
      if (!typed.ok) throw new Error(typed.error.detail)
      return typed.value === 'typed'
    }
    /** Tells the agent what to do, by typing it at it, and waits until it shows. */
    const tell = async (terminal: TerminalInfo, order: string, shows: () => Promise<boolean>): Promise<void> => {
      await until(`an idle agent for ${order}`, async () => ((await type(terminal, order)) ? true : undefined))
      await until(order, async () => ((await shows()) ? true : undefined))
    }
    const statusIs = (terminal: TerminalInfo, status: string) => async () =>
      (await look(terminal.address))?.status === status
    const harness: TerminalHarness = {
      port: terminals,
      restart: port,
      input: (key): StartTerminal => {
        keys.add(key)
        return {
          key,
          cwd: join(home, 'repo'),
          space: join(home, 'repo'),
          prompt: 'the brief',
          tier: 'sonnet',
          effort: 'high',
          account: 'contract',
          tabName: 'Contract',
        }
      },
      environment: async (terminal) =>
        until('the environment on the screen', async () => {
          const line = /^env (\{.*\})\s*$/m.exec(await screen(terminal))?.[1]
          return line ? (JSON.parse(line) as Record<string, string>) : undefined
        }),
      // The message is on the screen a moment after the send answered.
      heard: async (terminal) => {
        await Bun.sleep(300)
        return [...(await screen(terminal)).matchAll(/^heard (".*")\s*$/gm)].map((m) => JSON.parse(m[1] ?? '""'))
      },
      ask: (terminal) => tell(terminal, '!ask', statusIs(terminal, 'blocked')),
      work: (terminal, options = {}) =>
        tell(terminal, options.ignoresStop ? '!work-stubborn' : '!work', statusIs(terminal, 'working')),
      draft: (terminal, text) =>
        tell(terminal, `!draft ${text}`, async () => (await screen(terminal)).includes(`❯ ${text}`)),
      crash: async (terminal) => {
        await until('an idle agent', async () => ((await type(terminal, '!crash')) ? true : undefined))
        await until('the agent gone', async () => {
          const found = await look(terminal.address)
          return found?.live && found.agent ? undefined : true
        })
      },
      read: (path) => Bun.file(path).text(),
    }
    return {
      harness,
      stop: async () => {
        for (const key of keys) await terminals.close(key)
      },
    }
  },
  !run,
)
