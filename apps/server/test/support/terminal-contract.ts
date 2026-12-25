import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import type { StartTerminal, TerminalInfo, Terminals } from '../../src/domains/leads/ports.ts'
import type { Result } from '../../src/kernel/result.ts'

/**
 * What the leads rely on of `Terminals`, as twelve cases any port must pass: the real herdr-core adapter
 * (`leads/terminal-contract.hc.test.ts`) and the stand-in of `leads/world.ts` (`leads/terminal-contract.test.ts`).
 * A case speaks to the port; the harness speaks to the agent in the terminal, which no port method can.
 */
export interface TerminalHarness {
  port: Terminals
  /** the port a restarted server makes over the same terminals */
  restart(): Terminals
  input(key: string): StartTerminal
  /** the variables the agent in the terminal got */
  environment(terminal: TerminalInfo): Promise<Record<string, string>>
  /** every text the agent took as a message, oldest first */
  heard(terminal: TerminalInfo): Promise<string[]>
  /** the agent stops at a question only a person answers */
  ask(terminal: TerminalInfo): Promise<void>
  /** the agent starts a turn; `ignoresStop`: the stop key does not end it */
  work(terminal: TerminalInfo, options?: { ignoresStop?: boolean }): Promise<void>
  /** text waits in the agent's input box, not sent */
  draft(terminal: TerminalInfo, text: string): Promise<void>
  /** the agent dies under the server's feet */
  crash(terminal: TerminalInfo): Promise<void>
  /** what lies at a path `put` answered, as the agent would read it */
  read(path: string): Promise<string>
}

export interface TerminalUnderContract {
  harness: TerminalHarness
  /** ends everything the case started */
  stop: () => Promise<void>
}

const value = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(`${result.error.kind}: ${result.error.detail}`)
  return result.value
}

/** The key's one terminal that runs the agent. */
async function running(port: Terminals, key: string): Promise<TerminalInfo> {
  const live = value(await port.find(key)).filter((terminal) => terminal.live && terminal.agent)
  const [only, ...rest] = live
  if (!only || rest.length > 0) throw new Error(`${key} has ${live.length} running terminals`)
  return only
}

export function terminalContract(name: string, make: () => Promise<TerminalUnderContract>, skip = false): void {
  describe.skipIf(skip)(`terminal port: ${name}`, () => {
    setDefaultTimeout(60_000)
    let made = 0

    /** A case on its own port and key, everything it started ended after it. */
    const contract = (title: string, run: (harness: TerminalHarness, key: string) => Promise<void>) =>
      test(title, async () => {
        const { harness, stop } = await make()
        const key = `contract-${++made}`
        try {
          await run(harness, key)
        } finally {
          await stop()
        }
      })

    contract('starts once under one key', async (harness, key) => {
      const first = value(await harness.port.start(harness.input(key)))
      const second = value(await harness.port.start(harness.input(key)))
      expect(second.address).toBe(first.address)
      expect(value(await harness.port.find(key))).toHaveLength(1)
    })

    contract('gives the agent its environment', async (harness, key) => {
      const input = harness.input(key)
      const terminal = value(await harness.port.start({ ...input, env: { CONTRACT_SWITCH: 'on' } }))
      expect(await harness.environment(terminal)).toMatchObject({ CONTRACT_SWITCH: 'on', FACTORY_SESSION: key })
    })

    contract('finds terminals by key, one or many', async (harness, key) => {
      const started = value(await harness.port.start(harness.input(key)))
      const [found] = value(await harness.port.find(key))
      expect(found).toMatchObject({ address: started.address, live: true, agent: true, tabName: 'Contract' })
      expect(value(await harness.port.find(`${key}-none`))).toEqual([])
      const many = value(await harness.port.findMany([key, `${key}-none`]))
      expect(many.get(key)?.map((t) => t.address)).toEqual([started.address])
      expect(many.get(`${key}-none`)).toEqual([])
    })

    contract('types into an idle agent', async (harness, key) => {
      const terminal = value(await harness.port.start(harness.input(key)))
      value(await harness.port.hears(terminal.address))
      expect(value(await harness.port.type({ terminal: terminal.address, text: 'a note', force: false }))).toBe('typed')
      expect(await harness.heard(terminal)).toEqual(['a note'])
    })

    contract('refuses to type at a question, forced or not', async (harness, key) => {
      const terminal = value(await harness.port.start(harness.input(key)))
      await harness.ask(terminal)
      for (const force of [false, true]) {
        const typed = await harness.port.type({ terminal: terminal.address, text: 'yes', force, idle: true })
        expect(value(typed)).toBe('busy')
      }
      expect(await harness.heard(terminal)).toEqual([])
    })

    contract('keeps a draft of the owner apart from its own notes', async (harness, key) => {
      const terminal = value(await harness.port.start(harness.input(key)))
      expect(value(await harness.port.holdsDraft(key, { owner: true }))).toBe(false)
      await harness.draft(terminal, 'half a sentence')
      expect(value(await harness.port.holdsDraft(key, { owner: true }))).toBe(true)
      // Claude Code's box is read for the owner only: a draft of his is no note of the factory's that was not submitted.
      expect(value(await harness.port.holdsDraft(key))).toBe(false)
      expect(value(await harness.port.holdsDraft(key, { owner: true, ours: /^half a sentence$/ }))).toBe(false)
      expect(value(await harness.port.holdsDraft(key, { owner: true, ours: /^half$/ }))).toBe(true)
    })

    contract('stops a turn and says what happened', async (harness, key) => {
      const terminal = value(await harness.port.start(harness.input(key)))
      await harness.work(terminal)
      const note = { terminal: terminal.address, text: 'a note', force: false }
      expect(value(await harness.port.type(note))).toBe('busy')
      expect(value(await harness.port.interrupt(terminal.address))).toBe('stopped')
      expect(value(await harness.port.type(note))).toBe('typed')
      await harness.work(terminal, { ignoresStop: true })
      expect(value(await harness.port.interrupt(terminal.address))).toBe('still_working')
    })

    contract('reads the screen', async (harness, key) => {
      const terminal = value(await harness.port.start(harness.input(key)))
      await harness.draft(terminal, 'on the screen')
      expect(value(await harness.port.screen(terminal.address))).toContain('on the screen')
      expect((await harness.port.screen('t999')).ok).toBe(false)
    })

    contract('puts a file beside the terminal', async (harness, key) => {
      const terminal = value(await harness.port.start(harness.input(key)))
      const put = { terminal: terminal.address, name: 'note.txt', text: 'kept beside: ü' }
      expect(await harness.read(value(await harness.port.put(put)))).toBe(put.text)
      value(await harness.port.quiesce(key))
      expect((await harness.port.put(put)).ok).toBe(false)
    })

    contract('survives a restart of the server', async (harness, key) => {
      const before = value(await harness.port.start(harness.input(key)))
      const port = harness.restart()
      expect((await running(port, key)).address).toBe(before.address)
      expect(value(await port.start(harness.input(key))).address).toBe(before.address)
      expect(value(await port.type({ terminal: before.address, text: 'still there', force: false }))).toBe('typed')
      expect(await harness.heard(before)).toEqual(['still there'])
    })

    contract('comes back after a crash', async (harness, key) => {
      const input = harness.input(key)
      const first = value(await harness.port.start(input))
      await harness.crash(first)
      expect(value(await harness.port.find(key)).filter((t) => t.live && t.agent)).toEqual([])
      expect((await harness.port.type({ terminal: first.address, text: 'lost', force: true })).ok).toBe(false)
      const revived = value(await harness.port.revive({ ...input, session: 'a-session' }))
      expect(revived).toMatchObject({ live: true, agent: true, wasRunning: false })
      expect((await running(harness.port, key)).address).toBe(revived.address)
      expect(value(await harness.port.revive({ ...input, session: 'a-session' })).wasRunning).toBe(true)
    })

    contract('ends cleanly', async (harness, key) => {
      const terminal = value(await harness.port.start(harness.input(key)))
      value(await harness.port.quiesce(key))
      value(await harness.port.quiesce(key))
      expect(value(await harness.port.find(key))).toMatchObject([{ address: terminal.address, live: false }])
      // The work it did is not done a second time: a start answers the finished terminal.
      expect(value(await harness.port.start(harness.input(key)))).toMatchObject({ live: false })
      value(await harness.port.close(key))
      value(await harness.port.close(key))
      expect(value(await harness.port.find(key))).toEqual([])
    })
  })
}
