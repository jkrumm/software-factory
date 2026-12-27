import type { StartTerminal, TerminalInfo } from '../../src/domains/leads/ports.ts'
import { err, ok, type PortError, type Result } from '../../src/kernel/result.ts'

const info = (address: string): TerminalInfo => ({
  address,
  live: true,
  agent: true,
  reported: true,
  status: 'idle',
  turn: 0,
  exitCode: null,
  tab: 'tb-1',
  tabName: 'Queue Manager',
  space: 'sp-1',
})

/** herdr-core as the shift runner sees it: one terminal per key, typing answers scripted per call. */
export function fakeTerminals() {
  const fake = {
    live: new Map<string, TerminalInfo>(),
    started: [] as StartTerminal[],
    typed: [] as string[],
    typeAnswers: [] as Result<'typed' | 'busy'>[],
    startError: null as PortError | null,
    shows: '',
    draft: false,
    interrupted: [] as string[],
    interruptAnswer: 'stopped' as 'stopped' | 'still_working',
    closed: [] as string[],
    find: async (key: string) => ok(fake.live.has(key) ? [fake.live.get(key) as TerminalInfo] : []),
    start: async (input: StartTerminal) => {
      if (fake.startError) return err(fake.startError)
      fake.started.push(input)
      const made = info(`t${fake.started.length}`)
      fake.live.set(input.key, made)
      return ok(made)
    },
    type: async (input: { terminal: string; text: string }) => {
      const answer = fake.typeAnswers.shift() ?? ok('typed' as const)
      if (answer.ok && answer.value === 'typed') fake.typed.push(input.text)
      return answer
    },
    hears: async () => ok(undefined),
    put: async (input: { name: string }) => ok(`/beside/${input.name}`),
    nameTab: async () => {},
    holdsDraft: async () => ok(fake.draft),
    screen: async () => ok(fake.shows),
    interrupt: async (terminal: string) => {
      fake.interrupted.push(terminal)
      return ok(fake.interruptAnswer)
    },
    close: async (key: string) => {
      fake.closed.push(key)
      fake.live.delete(key)
      return ok(undefined)
    },
  }
  return fake
}
