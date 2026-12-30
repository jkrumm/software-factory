import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** One terminal of the fake herdr-core. */
export interface FakeTerminal {
  address: string
  labels: Record<string, string>
  state: 'live' | 'finished'
  status: { state: string; app?: string } | null
  reported: boolean
  turn: number
  exit_code: number | null
  argv: string[]
  cwd: string
  env: Record<string, string>
  name: string
  /** the turn goes on after a stop key: `terminal.interrupt` answers `still_working` once its watch ends */
  keepsWorking?: boolean
  /** what `terminal.read` shows */
  screen: string
  /** every text typed into it with `terminal.send`, in order */
  sent: string[]
  /** the sends made with `force`, as indexes into `sent` */
  forced?: number[]
  /** the screens still to come: each `terminal.keys` call answers the one drawn and draws the next; none left, the agent runs */
  dialogs?: string[]
  /** every `terminal.keys` call, in order */
  keys?: string[][]
  /**
   * An OpenCode input box: a send leaves its text drawn in the box (the paste whose Enter was lost), a `terminal.keys` press
   * submits it (the box is empty and a turn starts). `keysIgnored`: the presses do nothing, the box stays full.
   * `keysRefused`: the core refuses them as blocked.
   */
  openCodeBox?: { keysIgnored?: boolean; keysRefused?: boolean }
  /** a question drawn late: once the dialogs are answered the screen is blank with no status, and after `afterGets` calls of `terminal.get` it is drawn */
  late?: { afterGets: number; screen: string }
}

/** OpenCode's screen as the lead's terminal shows it: the conversation, the input box with `text` in it, the sidebar beside it. */
export const openCodeScreen = (text: string): string =>
  [
    '     Build · DeepSeek · 8m 43s',
    '',
    '  ┃',
    ...text.split('\n').flatMap((line) => (line === '' ? [] : [`  ┃  ${line}`])),
    '  ┃  Build auto · DeepSeek                                                              Connect provider   /connect',
    '  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
    '  ~/work/tree:factory/7-1                                         ↓ 1 shell · 76.1K (9%)  ctrl+p commands',
  ].join('\n')

/** Another core this one reaches; `on` of a `terminal.run` names it, and its terminals are `<name>/t<n>`. */
export interface FakeMachine {
  name: string
  target: string
  state: 'connected' | 'unreachable'
  /** too slow for the 3 s the plain list gives a machine: named `connected`, its terminals left out */
  slow?: boolean
}

export interface FakeHcState {
  next: number
  machines?: FakeMachine[]
  terminals: Record<string, FakeTerminal>
  doc: { value: unknown; version: number } | null
  /** `terminal.run` answers this error once, then clears it: a start that fails */
  failRun: { kind: string; message: string } | null
  /** the next `terminal.run` makes a terminal that ends at once, before it reports: a start that dies */
  runEnds?: boolean
  /** the next `terminal.run` makes a terminal that is `blocked` at the first of these screens (Claude Code's questions before it takes its prompt) */
  runDialogs?: string[]
  /** the next `terminal.run` with `runDialogs` also draws this question late */
  runLate?: { afterGets: number; screen: string }
  /** `terminal.run` never answers while set: a start that is in its port call; unset, the hung fake exits having made nothing */
  hangRun?: boolean
}

const EMPTY: FakeHcState = { next: 1, terminals: {}, doc: null, failRun: null }

/** The state file sits beside the call log, so the fake and the scenario find it from the same world. */
export const statePathOf = (logPath: string): string => join(dirname(logPath), 'hc-state.json')

export function readState(path: string): FakeHcState {
  try {
    return { ...EMPTY, ...(JSON.parse(readFileSync(path, 'utf8')) as Partial<FakeHcState>) }
  } catch {
    return structuredClone(EMPTY)
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Runs `change` on the state under a lock: concurrent `hc` processes do not lose each other's writes. */
export async function withState<T>(path: string, change: (state: FakeHcState) => T): Promise<T> {
  const lock = `${path}.lock`
  for (let i = 0; i < 2_000; i++) {
    try {
      mkdirSync(lock)
      break
    } catch {
      await sleep(5)
    }
  }
  try {
    const state = readState(path)
    const result = change(state)
    writeFileSync(`${path}.tmp`, JSON.stringify(state))
    renameSync(`${path}.tmp`, path)
    return result
  } finally {
    rmSync(lock, { recursive: true, force: true })
  }
}
