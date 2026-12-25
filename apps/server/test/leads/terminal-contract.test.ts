import { type TerminalHarness, terminalContract } from '../support/terminal-contract.ts'
import { FakeTerminals } from './world.ts'

// The terminal contract against the stand-in the lead tests run on: what it answers, herdr-core answers too
// (`terminal-contract.hc.test.ts`).

terminalContract('the stand-in of the lead tests', async () => {
  const terminals = new FakeTerminals()
  const keyAt = (address: string): string =>
    [...terminals.terminals].find(([, list]) => list.some((t) => t.address === address))?.[0] ?? ''
  const set = (address: string, status: string): void => {
    const found = terminals.at(address)
    if (found) found.status = status
  }
  const harness: TerminalHarness = {
    port: terminals,
    // The stand-in is the core too: a restarted server finds it as it was.
    restart: () => terminals,
    input: (key) => ({
      key,
      cwd: '/w/contract',
      space: '/w/contract',
      prompt: 'the brief',
      tier: 'sonnet',
      effort: 'high',
      account: 'contract',
      tabName: 'Contract',
    }),
    environment: async (terminal) => {
      const started = terminals.started.find((s) => s.key === keyAt(terminal.address))
      return { ...started?.env, FACTORY_SESSION: started?.key ?? '' }
    },
    heard: async (terminal) =>
      terminals.typed.filter((t) => t.terminal === terminal.address && t.text !== 'yes').map((t) => t.text),
    ask: async (terminal) => set(terminal.address, 'blocked'),
    work: async (terminal, options = {}) => {
      set(terminal.address, 'working')
      if (options.ignoresStop) terminals.ignoresStop.add(terminal.address)
    },
    draft: async (terminal, text) => {
      terminals.drafts.add(keyAt(terminal.address))
      terminals.screens.set(terminal.address, `❯ ${text}`)
    },
    crash: async (terminal) => terminals.lose(keyAt(terminal.address)),
    read: async (path) => terminals.puts.find((p) => path.endsWith(`/${p.name}`))?.text ?? '',
  }
  return { harness, stop: async () => {} }
})
