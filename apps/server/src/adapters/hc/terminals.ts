import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import * as z from 'zod'
import {
  DEFAULT_PROGRAM,
  type LeadProgram,
  type MemberSession,
  type QuiesceProcess,
  type StartTerminal,
  type TerminalInfo,
  type Terminals,
} from '../../domains/leads/ports.ts'
import { parseLeadKey } from '../../domains/leads/names.ts'
import { kindOfApiError } from '../../domains/leads/apierror.ts'
import { issueNumber } from '../../kernel/ids.ts'
import { LEAD_HOST_ROOT, leadKey as layoutKey } from '../../kernel/lead-layout.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { appSpaces, nameTab as nameTabInDoc, real, seedSpace, type Rpc } from './app-doc.ts'
import { CannotExecute, HcClient, HcError } from './client.ts'
import { type LeadContainers, programOfContainer } from '../remote/lead-container.ts'
import { DEFAULT_PROCESS_TIMEOUT_MS } from '../process.ts'

export interface HcTerminalsOptions {
  /** the command to run, normally `HC_BIN` */
  bin: string
  /** `HC_SESSION`: another core than the default one (tests) */
  session?: string
  /** the programs a lead may run, by `id`; one of them is `DEFAULT_PROGRAM` */
  programs: readonly LeadProgram[]
  /** `USAGE_LANE` of the terminal, how the usage record tells the sessions apart */
  usageLane?: string
  /** `FACTORY_TOKEN` of a terminal that is no member's and no lead's: the shared agent token */
  agentToken?: string
  /** `FACTORY_TOKEN` of a lead's terminal, made for its key: the API takes it as `agent` and records which lead called */
  leadToken?: (key: string) => string
  /** `FACTORY_URL` of the terminal: the API's loopback address */
  apiUrl?: string
  processTimeoutMs?: number
  startBudgetMs?: number
  /** how long herdr-core watches a stop key for its effect */
  interruptWatchMs?: number
  deliverWaitMs?: number
  pollMs?: number
  /** the leads on lead hosts; unset, every terminal is the mini's */
  hosts?: LeadHosts
}

/** Where the leads on lead hosts are, and their containers. */
export interface LeadHosts {
  /** the host of each lead that runs on one, by its key */
  placed(): Promise<Result<ReadonlyMap<string, string>>>
  /** the ssh target of a host; null: no such host takes leads */
  target(host: string): string | null
  containers: LeadContainers
}

/** Longest one `start` may take, all steps together. */
const DEFAULT_START_BUDGET_MS = 180_000
/** herdr-core's own default watch after a stop key, named so the process limit is set past it. */
const DEFAULT_INTERRUPT_WATCH_MS = 10_000
/** How long a started agent may take to report before the start is called silent. */
const DEFAULT_DELIVER_WAIT_MS = 30_000
const DELIVER_POLL_MS = 1_000
/** Enter presses after a send whose text still sits in the input box, before the delivery is called uncertain. */
const MAX_SUBMIT_PRESSES = 3
/** Claude Code's resume under another account asks two questions; the rest of the answers is room for a screen that redraws between them. */
const MAX_START_ANSWERS = 4

const Status = z.object({ state: z.string(), app: z.string().optional() }).loose()
const Screen = z.object({ text: z.string() }).loose()
const Terminal = z
  .object({
    address: z.string(),
    labels: z.record(z.string(), z.string()).default({}),
    name: z.string().nullable().default(null),
    state: z.string(),
    status: Status.nullable().default(null),
    reported: z.boolean().default(false),
    turn: z.number().default(0),
    exit_code: z.number().nullable().default(null),
    argv: z.array(z.string()).default([]),
  })
  .loose()
type Terminal = z.infer<typeof Terminal>
const Machine = z
  .object({
    name: z.string(),
    target: z.string(),
    via: z.boolean().default(false),
    state: z.string().default('connected'),
  })
  .loose()
type Machine = z.infer<typeof Machine>
const MachineList = z.object({ machines: z.array(Machine).default([]) }).loose()
const TerminalList = z.object({ terminals: z.array(Terminal), machines: z.array(Machine).default([]) }).loose()
const Empty = z.object({}).loose()
const Put = z.object({ path: z.string() }).loose()
const Interrupted = z.object({ outcome: z.string() }).loose()

const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 12)

/**
 * How many compiles and tests one Rust build of a lead runs at once: a third of the mini's 12 cores, where cargo and the test
 * harnesses take all of them each. With several leads building at once the minutes over load 72 were the compiler's (NL96).
 */
const BUILD_FAN_OUT = { CARGO_BUILD_JOBS: '4', RUST_TEST_THREADS: '4', NEXTEST_TEST_THREADS: '4' }

/** A terminal name: a leading lowercase letter, then `[a-z0-9-]`, at most 32 characters, hc-valid and never an address (`t7`). */
export function terminalName(key: string): string {
  const clean = key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const base = /^[a-z]/.test(clean) ? clean : `f-${clean}`
  const name =
    base === key && base.length <= 32 ? base : `${base.slice(0, 25).replace(/-+$/, '')}-${sha(key).slice(0, 6)}`
  return /^t\d/.test(name) ? `f-${sha(key).slice(0, 6)}-${name.slice(0, 22)}` : name
}

/** The tab a key always gets, so a retry finds the same one. */
export const tabId = (key: string): string => `tb-${sha(key)}`

/** The space of a path nothing else names: the full root is hashed, so `~/SourceRoot/x` and `~/WorkRoot/x` differ. */
const defaultSpaceId = (root: string): string => `sp-${basename(root)}-${sha(root)}`

class BudgetSpent extends Error {
  constructor() {
    super('the start budget is spent')
  }
}

/** The time one call has left; an empty budget is an error rather than a zero-length call. */
class Budget {
  private readonly end: number
  constructor(totalMs: number) {
    this.end = Date.now() + totalMs
  }
  limit(wantMs: number): number {
    const left = this.end - Date.now()
    if (left <= 0) throw new BudgetSpent()
    return Math.min(wantMs, left)
  }
}

/** A refusal the retry cannot fix: the caller records the lead gone. */
class Permanent extends Error {}

/** A lead host that cannot be asked, or lacks something: it says nothing of the lead. */
class HostAway extends Error {}

/** `onHost`: the core's refusal is the lead host's trouble, which a later try can find gone. */
function asPortError(error: unknown, onHost = false): PortError {
  if (error instanceof Permanent) return portError('refused', error.message)
  if (error instanceof HostAway) return portError('gone', error.message)
  if (error instanceof BudgetSpent) return portError('timeout', error.message)
  if (error instanceof CannotExecute) return portError('gone', error.message)
  if (error instanceof HcError) {
    if (error.refusal && !onHost) return portError('refused', error.message)
    return portError(error.message.includes('timed out') ? 'timeout' : 'gone', error.message)
  }
  throw error
}

/** The checkout a folder is part of: the nearest folder at or above it that holds `.git`. */
function checkoutOf(folder: string): string | null {
  if (existsSync(join(folder, '.git'))) return folder
  const parent = dirname(folder)
  return parent === folder ? null : checkoutOf(parent)
}

/** The label that names a terminal's program; a terminal without it (one started before profiles) ran `DEFAULT_PROGRAM`. */
const PROGRAM_LABEL = 'factory.program'

const infoOf = (terminal: Terminal, agent: boolean): TerminalInfo => ({
  address: terminal.address,
  live: terminal.state === 'live',
  agent,
  reported: terminal.reported,
  status: terminal.status?.state ?? null,
  turn: terminal.turn,
  exitCode: terminal.exit_code,
  tab: terminal.labels['herdr.tab'] ?? null,
  tabName: terminal.labels['factory.tab_name'] ?? null,
  space: terminal.labels['herdr.space'] ?? null,
})

/** The terminal's command is the program, on the mini or in a container of a lead host. */
function runsProgram(program: LeadProgram, terminal: Terminal): boolean {
  const contained = programOfContainer(terminal.argv)
  return contained ? (program.container?.runs(contained) ?? false) : program.runs(terminal.argv)
}

/** A login or plain shell, as a terminal's first argument. */
const SHELL = /(^|\/)-?(sh|bash|zsh|fish|dash|ksh|nu)$/

/**
 * Starts a lead's program in a herdr-core terminal and types into running ones, over `hc connect`. The prompt is the
 * program's last argument, so there is nothing to type and nothing to type twice. What only the program knows (its
 * arguments, environment, screen) comes from its `LeadProgram`; the terminal carries the profile's id as `factory.program`.
 *
 * It looks before it acts: the key's terminals are found by the label `factory.key`; a live one running its program is never
 * started again, a finished one that worked is not either, a stale one is removed and the key started afresh. No call
 * is made without a process timeout, and all of a start's together stay inside its budget.
 *
 * A lead on a lead host runs in a container there (`adapters/remote/lead-container.ts`), in a terminal of that host's core,
 * reached as a machine of the mini's. While the host or that machine is away a call about the lead is an error.
 *
 * Placement is by labels, no window needed: the tab carries `herdr.space` (the app's space for the path, else a stable
 * id) and `herdr.tab` (a stable id for the key).
 */
export class HcTerminals implements Terminals {
  private readonly hc: HcClient
  /** Tabs the app's document has named (by us or the owner): they are not looked at again. */
  private readonly settled = new Set<string>()
  /** Looking, placing and running go one at a time: two starts must not both see an empty space and both take its id. */
  private creating: Promise<unknown> = Promise.resolve()
  /** The same per lead host, so a slow host holds no start of the mini. */
  private readonly creatingOn = new Map<string, Promise<unknown>>()

  private readonly programs: ReadonlyMap<string, LeadProgram>

  /** By lead host, when the link was up since at the last look at it. */
  private readonly looked = new Map<string, number>()

  constructor(private readonly options: HcTerminalsOptions) {
    this.hc = new HcClient({ bin: options.bin, session: options.session })
    this.programs = new Map(options.programs.map((program) => [program.id, program]))
    if (!this.programs.has(DEFAULT_PROGRAM)) throw new Error(`HcTerminals: no profile for ${DEFAULT_PROGRAM}`)
  }

  /** The profile of the program a terminal runs, by its label; undefined for one this release does not know. */
  private programOf(terminal: Terminal): LeadProgram | undefined {
    return this.programs.get(terminal.labels[PROGRAM_LABEL] ?? DEFAULT_PROGRAM)
  }

  /** What runs in the terminal is its program, not the shell the core put in its place. */
  private isAgent(terminal: Terminal): boolean {
    const program = this.programOf(terminal)
    return program !== undefined && runsProgram(program, terminal)
  }

  /**
   * The program that hears text typed into the terminal; undefined: nothing does, and the text would run as a command. Its
   * program as the command, else a shell the owner started Claude Code in by hand (no `factory.program` label, and the core
   * names the app that reports from it: it names none once that ended).
   */
  private listener(terminal: Terminal): LeadProgram | undefined {
    const program = this.programOf(terminal)
    if (program && runsProgram(program, terminal)) return program
    const byHand =
      terminal.labels[PROGRAM_LABEL] === undefined &&
      SHELL.test(terminal.argv[0] ?? '') &&
      terminal.status?.app === DEFAULT_PROGRAM
    return byHand ? program : undefined
  }

  /** The live terminal and the program that hears it, else why nothing may be typed. */
  private async listening(
    address: string,
    budget: Budget,
  ): Promise<Result<{ terminal: Terminal; program: LeadProgram }>> {
    const terminal = await this.rpc('terminal.get', { terminal: address }, Terminal, budget)
    if (terminal.state !== 'live') return err(portError('gone', `${address} has finished; nothing was typed`))
    // A terminal the core brought back as a login shell has no agent to hear it.
    const program = this.listener(terminal)
    if (program) return ok({ terminal, program })
    const runs = terminal.argv[0] ?? 'no program'
    return err(portError('refused', `${address} runs ${runs}, not the agent; nothing was typed`))
  }

  async hears(terminal: string): Promise<Result<void>> {
    try {
      const found = await this.listening(terminal, this.budget())
      return found.ok ? ok(undefined) : found
    } catch (error) {
      return err(asPortError(error))
    }
  }

  private info(terminal: Terminal): TerminalInfo {
    return infoOf(terminal, this.isAgent(terminal))
  }

  private budget(): Budget {
    return new Budget(this.options.startBudgetMs ?? DEFAULT_START_BUDGET_MS)
  }

  private serialized<T>(step: () => Promise<T>): Promise<T> {
    const run = this.creating.then(step, step)
    this.creating = run.catch(() => {})
    return run
  }

  private serializedOn<T>(host: string, step: () => Promise<T>): Promise<T> {
    const run = (this.creatingOn.get(host) ?? Promise.resolve()).then(step, step)
    this.creatingOn.set(
      host,
      run.catch(() => {}),
    )
    return run
  }

  private create(input: StartTerminal, budget: Budget, resume?: string) {
    const { host } = input
    return host === undefined
      ? this.serialized(() => this.findOrRun(input, budget, resume))
      : this.serializedOn(host, () => this.findOrRunOn(host, input, budget, resume))
  }

  async find(key: string): Promise<Result<TerminalInfo[]>> {
    try {
      const host = (await this.placed()).get(key)
      const found = (await this.findAll(key, this.budget(), host)).map((t) => this.info(t))
      // An omitted terminal is no answer while the container runs: a Stop or a screen read must not take it for none.
      const absent = host !== undefined && !found.some((terminal) => terminal.live)
      if (absent && !(await this.uncontained(host, [key]))?.has(key))
        throw new HostAway(`${host} lists no live terminal of ${key} and its container is not known to be gone`)
      return ok(found)
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async contained(key: string): Promise<Result<QuiesceProcess[]>> {
    try {
      const host = (await this.placed()).get(key)
      const lead = parseLeadKey(key)
      if (host === undefined || !lead) return err(portError('gone', `${key} runs on no lead host`))
      const at = { host, issue: issueNumber(lead.issue), attempt: lead.attempt, session: key }
      return await this.hosts().containers.processes(at)
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async save(key: string): Promise<Result<void>> {
    try {
      const host = (await this.placed()).get(key)
      const lead = parseLeadKey(key)
      if (host === undefined || !lead) return err(portError('gone', `${key} runs on no lead host`))
      return await this.hosts().containers.save({ host, issue: issueNumber(lead.issue), attempt: lead.attempt })
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async findMany(keys: readonly string[]): Promise<Result<Map<string, TerminalInfo[]>>> {
    const budget = this.budget()
    try {
      const placed = await this.placed()
      const listed = await this.rpc('terminal.list', { all: true }, TerminalList, budget)
      const here: string[] = []
      const away = new Map<string, string[]>()
      for (const key of keys) {
        const host = placed.get(key)
        if (host === undefined) here.push(key)
        else away.set(host, [...(away.get(host) ?? []), key])
      }
      const found = this.byKey(here, listed.terminals, undefined, listed.machines)
      for (const [host, onIt] of away) {
        for (const [key, terminals] of await this.lookOn(host, onIt, listed.terminals, listed.machines, budget))
          found.set(key, terminals)
      }
      return ok(found)
    } catch (error) {
      return err(asPortError(error))
    }
  }

  private byKey(
    keys: readonly string[],
    terminals: readonly Terminal[],
    host: string | undefined,
    machines: readonly Machine[],
  ): Map<string, TerminalInfo[]> {
    const found = new Map<string, TerminalInfo[]>(keys.map((key) => [key, []]))
    for (const terminal of terminals) {
      if (this.isOf(terminal, host, machines))
        found.get(terminal.labels['factory.key'] ?? '')?.push(this.info(terminal))
    }
    return found
  }

  /**
   * The leads of one host. A key is left out while nothing can be said of it: a lead with no live terminal is answered for
   * only once its container was asked for and is not there, and never on the first look since the link came up (the first
   * after a server start too).
   */
  private async lookOn(
    host: string,
    keys: readonly string[],
    terminals: readonly Terminal[],
    machines: readonly Machine[],
    budget: Budget,
  ): Promise<Map<string, TerminalInfo[]>> {
    const nothing = new Map<string, TerminalInfo[]>()
    const machine = this.machineOf(host, machines)
    if (!machine) {
      // The core dials a machine it knows again by itself; one it lost (a state made anew) is added here for the next look.
      await this.reach(host, budget).catch((error: unknown) => {
        if (!(error instanceof HcError || error instanceof HostAway)) throw error
      })
      return nothing
    }
    if (!this.answers(host, machine)) return nothing
    const found = this.byKey(keys, terminals, host, machines)
    const since = this.hosts().containers.upSince(host)
    const first = this.looked.get(host) !== since
    if (since !== null) this.looked.set(host, since)
    const absent = keys.filter((key) => !found.get(key)?.some((terminal) => terminal.live))
    if (absent.length === 0) return found
    const gone = first ? null : await this.uncontained(host, absent)
    for (const key of absent) if (!gone?.has(key)) found.delete(key)
    return found
  }

  /**
   * Of `keys`, the leads whose container does not run on the host; null: the host could not say. It is asked over the
   * factory's own link: the core's plain list gives a machine 3 s and then leaves its terminals out without a word while
   * still naming it connected, so a terminal that is not listed says nothing by itself.
   */
  private async uncontained(host: string, keys: readonly string[]): Promise<Set<string> | null> {
    const running = await this.hosts().containers.running(host)
    if (!running.ok) return null
    const gone = keys.filter((key) => {
      const lead = parseLeadKey(key)
      return lead !== null && !running.value.has(layoutKey(issueNumber(lead.issue), lead.attempt))
    })
    return new Set(gone)
  }

  async start(input: StartTerminal): Promise<Result<TerminalInfo>> {
    // A prompt that begins with `-` would be read as an option of the program.
    if (input.prompt.startsWith('-')) return err(portError('refused', 'a prompt cannot start with "-"'))
    const budget = this.budget()
    try {
      const outcome = await this.create(input, budget)
      // Proving takes as long as the agent does to report: outside the lock, other starts go on.
      if (!outcome.proven) await this.prove(outcome.terminal.address, budget)
      return ok(this.info(outcome.terminal))
    } catch (error) {
      return err(asPortError(error, input.host !== undefined))
    }
  }

  async quiesce(key: string): Promise<Result<void>> {
    const budget = this.budget()
    try {
      // The finished terminal stays: it is the record of what the session ran on, and the wake removes it.
      const host = (await this.placed()).get(key)
      // The container first: it goes over the link, whether or not the host's core answers, and the program ends with it.
      const removed = host === undefined ? ok(undefined) : await this.removeContainer(host, key)
      if (!removed.ok) return removed
      for (const terminal of await this.findAll(key, budget, host)) {
        if (terminal.state === 'live') await this.kill(terminal.address, budget)
      }
      return ok(undefined)
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async revive(input: StartTerminal & { session: string }): Promise<Result<TerminalInfo & { wasRunning: boolean }>> {
    if (input.prompt.startsWith('-')) return err(portError('refused', 'a prompt cannot start with "-"'))
    const budget = this.budget()
    try {
      const outcome = await this.create(input, budget, input.session)
      // Another's start: there is nothing of this one to prove.
      if (!outcome.wasRunning && !outcome.proven) await this.prove(outcome.terminal.address, budget)
      return ok({ ...this.info(outcome.terminal), wasRunning: outcome.wasRunning })
    } catch (error) {
      return err(asPortError(error, input.host !== undefined))
    }
  }

  async type(input: {
    terminal: string
    text: string
    force: boolean
    idle?: boolean
    holdMs?: number
  }): Promise<Result<'typed' | 'busy'>> {
    const budget = this.budget()
    try {
      const found = await this.listening(input.terminal, budget)
      if (!found.ok) return found
      const { terminal, program } = found.value
      const status = terminal.status?.state
      // Only an agent at its prompt takes text: a working one queues it (typed anyway when forced), a blocked one reads it as the answer to its dialog.
      const forced = input.force && status === 'working'
      // A terminal that never reported a status says nothing about a dialog: the screen must show the input box.
      const unreported = status === undefined && (await this.showsPrompt(program, input.terminal, budget))
      // A turn that ended on an API error is `blocked` (or `error`, for one in the middle of a response) to the core, which reads "Please run /login" as a dialog. The screen
      // knows better: the error line above an empty prompt. Only then is the core's override used, and never over a draft.
      const errored =
        (status === 'blocked' || status === 'error') &&
        (await this.apiErrorPrompt(program, input.terminal, budget)) === 'empty'
      // The lead's hooks say its turn is over, the core's status says otherwise: only a screen at an empty input box (no dialog,
      // no running turn) is believed over the status, and the text is then typed with the core's own override. A draft left in
      // the box (the core reads that terminal as `silent`, never `idle`) does not hold the note back for good: the note is sent
      // after it and submitted with it, so the lead reads the draft and the note in one message (issue 2751).
      const atEmptyPrompt =
        input.idle === true &&
        status !== 'idle' &&
        status !== 'done' &&
        !forced &&
        !unreported &&
        !errored &&
        (await this.showsPrompt(program, input.terminal, budget, { pressOnly: true }))
      if (status !== 'idle' && status !== 'done' && !forced && !unreported && !errored && !atEmptyPrompt) {
        return ok('busy')
      }
      const guard = status === 'idle' ? { if: 'idle' } : forced ? { if: 'working' } : {}
      try {
        await this.rpc(
          'terminal.send',
          {
            terminal: input.terminal,
            text: input.text,
            ...guard,
            ...(errored || atEmptyPrompt ? { force: true } : {}),
          },
          Empty,
          budget,
          input.holdMs,
        )
      } catch (error) {
        if (!(error instanceof HcError)) throw error
        // The core looked and refused because the program is not at its prompt any more: busy. A call that told us nothing may have typed.
        if (error.refusal?.kind === 'blocked' || error.refusal?.kind === 'status_mismatch') return ok('busy')
        return err(
          portError(
            error.refusal ? 'refused' : 'timeout',
            error.refusal ? error.message : `uncertain: ${error.message}`,
          ),
        )
      }
      // The text is out: from here every failure, whatever it is, is 'uncertain', never 'busy' or an error that typed nothing.
      // A program that reads its box back (OpenCode) has the text submitted, or the delivery is not made: a paste left in the
      // box is no note heard (the lead sat 1 h 36 min over its wake, issue 4365).
      if (!(await this.submitted(program, input.terminal, budget).catch(() => false))) {
        return err(
          portError('timeout', `uncertain: the text typed into ${input.terminal} was not seen to be submitted`),
        )
      }
      return ok('typed')
    } catch (error) {
      return err(asPortError(error))
    }
  }

  /**
   * `terminal.send` takes `force` ("Refuses a blocked program unless `force`") and `terminal.keys` takes `{ terminal, keys: string[] }`:
   * both read off herdr-core's own `rpc.discover` (core 2026-11), which is the contract this file speaks.
   */
  async resume(input: { terminal: string; text: string }): Promise<Result<'continued' | 'draft' | 'busy'>> {
    const budget = this.budget()
    try {
      const terminal = await this.rpc('terminal.get', { terminal: input.terminal }, Terminal, budget)
      if (terminal.state !== 'live') return err(portError('gone', `${input.terminal} has finished; nothing was typed`))
      const program = this.programOf(terminal)
      if (!program) {
        return err(
          portError('refused', `${input.terminal} runs a program this release does not know; nothing was typed`),
        )
      }
      const prompt = await this.apiErrorPrompt(program, input.terminal, budget)
      if (prompt === 'none') return ok('busy')
      try {
        if (prompt === 'draft') {
          // A send would append to the draft: it is submitted instead, which starts the turn the agent was about to run.
          await this.rpc('terminal.keys', { terminal: input.terminal, keys: [...program.submitKeys] }, Empty, budget)
          return ok('draft')
        }
        await this.rpc('terminal.send', { terminal: input.terminal, text: input.text, force: true }, Empty, budget)
        return ok('continued')
      } catch (error) {
        if (!(error instanceof HcError)) throw error
        if (error.refusal?.kind === 'status_mismatch') return ok('busy')
        return err(
          portError(
            error.refusal ? 'refused' : 'timeout',
            error.refusal ? error.message : `uncertain: ${error.message}`,
          ),
        )
      }
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async screen(terminal: string, options: { whole?: boolean } = {}): Promise<Result<string>> {
    try {
      const { text } = await this.rpc('terminal.read', { terminal }, Screen, this.budget())
      if (options.whole) return ok(text)
      // told by its shape and not by the terminal's program, which would cost a second call at every look
      return ok(this.programs.get(DEFAULT_PROGRAM)?.withoutStatus?.(text) ?? text)
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async interrupt(terminal: string, options: { watchMs?: number } = {}): Promise<Result<'stopped' | 'still_working'>> {
    try {
      // The core answers a turn that goes on only when its watch ends: the process limit covers the watch, or
      // `still_working` can never arrive and the caller never gets to close the terminal.
      const watchMs = options.watchMs ?? this.options.interruptWatchMs ?? DEFAULT_INTERRUPT_WATCH_MS
      const params = { terminal, timeout: watchMs / 1000 }
      const { outcome } = await this.rpc('terminal.interrupt', params, Interrupted, this.budget(), watchMs)
      // `unknown` (a program that reports no status) is no stop that was seen: the caller treats it as one that went on.
      return ok(outcome === 'stopped' || outcome === 'exited' ? 'stopped' : 'still_working')
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async put(input: { terminal: string; name: string; text: string }): Promise<Result<string>> {
    const budget = this.budget()
    try {
      const data = Buffer.from(input.text, 'utf8').toString('base64')
      const { path } = await this.rpc('terminal.put', { terminal: input.terminal, name: input.name, data }, Put, budget)
      return ok(path)
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async holdsDraft(key: string, options: { owner?: boolean; ours?: RegExp } = {}): Promise<Result<boolean>> {
    const { owner = false, ours } = options
    const budget = this.budget()
    try {
      const live = await this.liveAgent(key, budget)
      const program = live ? this.programOf(live) : undefined
      const readsBox = program?.inputText !== undefined || (owner && program?.boxText !== undefined)
      if (!live || !program || !readsBox) return ok(false)
      const { text } = await this.rpc('terminal.read', { terminal: live.address }, Screen, budget)
      const held = (program.inputText?.(text) ?? program.boxText?.(text) ?? '').trim().replaceAll(/\s+/g, ' ')
      return ok(held !== '' && !ours?.test(held))
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async planErrors(): Promise<Result<string[]>> {
    const budget = this.budget()
    try {
      const listed = await this.rpc('terminal.list', {}, TerminalList, budget)
      const plans = listed.terminals.filter((t) => t.state === 'live' && t.name?.startsWith('plan-'))
      const hit: string[] = []
      for (const terminal of plans) {
        const program = this.programOf(terminal)
        if (program && (await this.apiErrorPrompt(program, terminal.address, budget)) !== 'none')
          hit.push(terminal.name ?? terminal.address)
      }
      return ok(hit)
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async resumePlan(input: { name: string; text: string }): Promise<Result<'continued' | 'busy'>> {
    const budget = this.budget()
    try {
      const listed = await this.rpc('terminal.list', {}, TerminalList, budget)
      const terminal = listed.terminals.find((t) => t.state === 'live' && t.name === input.name)
      const program = terminal ? this.programOf(terminal) : undefined
      if (!terminal || !program) return ok('busy')
      // Only the lost line, above an empty prompt: any other error is the owner's to answer, and a draft in the box is his too, which a send would join to this text.
      const screen = (await this.rpc('terminal.read', { terminal: terminal.address }, Screen, budget)).text
      if (program.apiErrorPrompt(screen) !== 'empty') return ok('busy')
      const said = program.apiErrorLine?.(screen)
      if (!said || kindOfApiError({ text: said }).offline !== true) return ok('busy')
      try {
        await this.rpc('terminal.send', { terminal: terminal.address, text: input.text, force: true }, Empty, budget)
        return ok('continued')
      } catch (error) {
        if (!(error instanceof HcError)) throw error
        if (error.refusal?.kind === 'status_mismatch') return ok('busy')
        return err(
          portError(
            error.refusal ? 'refused' : 'timeout',
            error.refusal ? error.message : `uncertain: ${error.message}`,
          ),
        )
      }
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async close(key: string, on?: string): Promise<Result<void>> {
    const budget = this.budget()
    try {
      const host = on ?? (await this.placed()).get(key)
      if (host !== undefined) {
        const removed = await this.removeContainer(host, key)
        if (!removed.ok) return removed
        await this.reach(host, budget)
      }
      for (const terminal of await this.findAll(key, budget, host)) {
        if (terminal.state === 'live') await this.kill(terminal.address, budget)
        await this.rpc('terminal.rm', { terminal: terminal.address }, Empty, budget).catch((error: unknown) => {
          if (!(error instanceof HcError && error.refusal?.kind === 'not_found')) throw error
        })
      }
      return ok(undefined)
    } catch (error) {
      return err(asPortError(error))
    }
  }

  async nameTab({ tab, name }: { tab: string; name: string }): Promise<void> {
    if (this.settled.has(tab)) return
    try {
      if (await nameTabInDoc(this.docRpc(this.budget()), tab, name)) this.settled.add(tab)
    } catch {
      // the name is a courtesy
    }
  }

  // --- steps -----------------------------------------------------------------------------------------------------

  private async findOrRun(
    input: StartTerminal,
    budget: Budget,
    resume?: string,
  ): Promise<{ terminal: Terminal; proven: boolean; wasRunning: boolean }> {
    const found = await this.findAll(input.key, budget)
    const standing = this.standing(found, input, resume)
    if (standing) return standing
    const program = this.programFor(input, resume ? found : [])
    if (input.member) await this.checkMember(program, input.member, input.cwd)
    const env = await this.environment(program, input)

    const space = await this.place(input.space, budget)
    await this.prepare(program, input, budget)
    await this.clear(found, budget)
    const argv = resume
      ? program.resume({ ...input, session: resume, earlier: found.map((t) => t.argv) })
      : program.start(input)
    const created = await this.run(input, program, space, { argv, cwd: input.cwd, env }, budget)
    return { terminal: created, proven: false, wasRunning: false }
  }

  /** `findOrRun` for a lead on a lead host: the program runs in a container, in a terminal of the host's core. */
  private async findOrRunOn(
    host: string,
    input: StartTerminal,
    budget: Budget,
    resume?: string,
  ): Promise<{ terminal: Terminal; proven: boolean; wasRunning: boolean }> {
    const lead = parseLeadKey(input.key)
    if (!lead || input.member) throw new Permanent(`${input.key} is no lead: only a lead runs on a lead host`)
    const machine = await this.reach(host, budget)
    const found = await this.findAll(input.key, budget, host)
    const standing = this.standing(found, input, resume)
    if (standing) return standing
    const program = this.programFor(input, resume ? found : [])
    const contained = program.container
    if (!contained) throw new HostAway(`${program.id} does not run on a lead host`)
    const own = await contained.environment(input.account)
    if (!own.ok) throw new Permanent(own.error.detail)
    const prepared = await this.hosts().containers.prepare({
      host,
      issue: issueNumber(lead.issue),
      attempt: lead.attempt,
      repo: input.space,
      account: input.account,
      prompt: input.prompt,
    })
    if (!prepared.ok) throw new HostAway(prepared.error.detail)
    const { prompt, env } = prepared.value
    const argv = resume
      ? contained.resume({
          ...input,
          prompt,
          session: resume,
          earlier: found.map((t) => programOfContainer(t.argv) ?? []),
        })
      : contained.start({ ...input, prompt })
    // the app's document is the mini's: its spaces are made one at a time across every host
    const space = await this.serialized(() => this.place(input.space, budget))
    await this.clear(found, budget)
    const created = await this.run(
      input,
      program,
      space,
      {
        argv: prepared.value.command(argv, this.leadVariables(input, own.value)),
        cwd: LEAD_HOST_ROOT,
        env,
        on: machine.name,
      },
      budget,
    )
    return { terminal: created, proven: false, wasRunning: false }
  }

  /** The key's terminal that needs no start: its agent runs, or it did its work. */
  private standing(found: readonly Terminal[], input: StartTerminal, resume?: string) {
    // A kept terminal whose program was killed lives on as the shell the core put in its place, under the same label: that is no agent.
    const live = found.find((t) => t.state === 'live' && this.isAgent(t))
    if (live) return { terminal: live, proven: false, wasRunning: true }
    // A terminal that did its work and ended ran the prompt: a second run would do the same work twice.
    // A dormant lead's finished terminal did its work too, and is exactly what a resume replaces.
    // A member's session repeats nothing by a second run (a chat's prompt only points at a message): a finished one is replaced by a fresh session.
    const worked = found.find((t) => t.state === 'finished' && (t.reported || t.status !== null || t.turn >= 1))
    if (worked && !resume && !input.member && !input.fresh) return { terminal: worked, proven: true, wasRunning: false }
    return null
  }

  /** The id of the app's space for the folder, its entry made where the app has none. */
  private async place(folder: string, budget: Budget): Promise<string> {
    const root = real(folder)
    const space = await this.spaceId(root, budget)
    if (space.seed) await seedSpace(this.docRpc(budget), { id: space.id, folder: root })
    return space.id
  }

  private async clear(stale: readonly Terminal[], budget: Budget): Promise<void> {
    for (const terminal of stale) {
      if (terminal.state === 'live') await this.kill(terminal.address, budget)
      await this.rpc('terminal.rm', { terminal: terminal.address }, Empty, budget)
    }
  }

  private run(
    input: StartTerminal,
    program: LeadProgram,
    space: string,
    command: { argv: string[]; cwd: string; env: Record<string, string>; on?: string },
    budget: Budget,
  ): Promise<Terminal> {
    return this.rpc(
      'terminal.run',
      {
        ...command,
        labels: {
          'factory.key': input.key,
          [PROGRAM_LABEL]: program.id,
          'herdr.space': space,
          'herdr.tab': tabId(input.key),
          'factory.tab_name': input.tabName,
        },
        keep: true,
        no_parent: true,
        name: terminalName(input.key),
      },
      Terminal,
      budget,
    )
  }

  // --- lead hosts ------------------------------------------------------------------------------------------------

  private hosts(): LeadHosts {
    if (!this.options.hosts) throw new HostAway('no lead host is set up')
    return this.options.hosts
  }

  private async placed(): Promise<ReadonlyMap<string, string>> {
    if (!this.options.hosts) return new Map()
    const placed = await this.options.hosts.placed()
    if (!placed.ok) throw new HostAway(`where the leads run could not be read: ${placed.error.detail}`)
    return placed.value
  }

  /** The host among the core's machines; undefined: the core does not know it. */
  private machineOf(host: string, machines: readonly Machine[]): Machine | undefined {
    const target = this.hosts().target(host)
    return machines.find((machine) => !machine.via && machine.target === target)
  }

  /** Whether a list the core gave says anything of the host's terminals. */
  private answers(host: string, machine: Machine | undefined): machine is Machine {
    return machine?.state === 'connected' && this.hosts().containers.upSince(host) !== null
  }

  /** Whether the terminal lies where its lead runs: a label is the word of whoever runs there. */
  private isOf(terminal: Terminal, host: string | undefined, machines: readonly Machine[]): boolean {
    if (host === undefined) return !terminal.address.includes('/')
    const machine = this.machineOf(host, machines)
    return machine !== undefined && terminal.address.startsWith(`${machine.name}/`)
  }

  /** The host as a connected machine of the core, added where it is missing. */
  private async reach(host: string, budget: Budget): Promise<Machine> {
    const target = this.hosts().target(host)
    if (!target) throw new HostAway(`no lead host is named ${host}`)
    if (this.hosts().containers.upSince(host) === null) throw new HostAway(`the link to lead host ${host} is down`)
    const { machines } = await this.rpc('machine.list', {}, MachineList, budget)
    const known = this.machineOf(host, machines)
    if (known?.state === 'connected') return known
    const machine = known
      ? await this.rpc('machine.connect', { machine: known.name }, Machine, budget)
      : await this.rpc('machine.add', { target, name: host }, Machine, budget)
    if (machine.state !== 'connected') throw new HostAway(`lead host ${host} is ${machine.state} to herdr-core`)
    return machine
  }

  private async removeContainer(host: string, key: string): Promise<Result<void>> {
    const lead = parseLeadKey(key)
    if (!lead) return ok(undefined)
    return this.hosts().containers.remove({ host, issue: issueNumber(lead.issue), attempt: lead.attempt })
  }

  /** What a lead's container is started with beside the names of the layout: its line is its credential, so no token and no address of the API. */
  private leadVariables(input: StartTerminal, own: Record<string, string>): Record<string, string> {
    const { FACTORY_TOKEN: _token, FACTORY_URL: _url, ...project } = input.env ?? {}
    return { ...BUILD_FAN_OUT, ...project, ...own, ...this.sessionVariables(input) }
  }

  /** The variables that switch the hooks on and tell the usage record who it is. */
  private sessionVariables(input: StartTerminal): Record<string, string> {
    return {
      USAGE_LANE: input.member?.usageLane ?? this.options.usageLane ?? 'wave',
      // FACTORY_SESSION switches the hooks on: they report this session's events under the key.
      FACTORY_SESSION: input.key,
      FACTORY_ROLE: input.member?.role ?? 'lead',
    }
  }

  /**
   * A member runs only where its refusals hold: on a program that puts the charter and the refused tools in its arguments,
   * with the charter on disk, in a folder of no checkout (its shell may write where it starts), except a session that says
   * `inCheckout`. Anything else is no start, for good: a member without them would act outside its policy.
   */
  private async checkMember(program: LeadProgram, member: MemberSession, cwd: string): Promise<void> {
    const checkout = checkoutOf(real(cwd))
    if (checkout && !member.inCheckout) throw new Permanent(`a team member cannot start in the checkout ${checkout}`)
    if (!program.members)
      throw new Permanent(`${program.id} cannot run a team member: it takes no charter or refused tools`)
    if (!(await Bun.file(member.charter).exists())) throw new Permanent(`no charter at ${member.charter}`)
  }

  /**
   * The profile a start runs: the one the input names. A resume goes on with the program the session ran on, read off the
   * key's earlier terminals, so a session is never handed to another program; one this release does not know is refused.
   */
  private programFor(input: StartTerminal, earlier: readonly Terminal[]): LeadProgram {
    const [last] = earlier
    const id = last ? (last.labels[PROGRAM_LABEL] ?? DEFAULT_PROGRAM) : (input.program ?? DEFAULT_PROGRAM)
    const program = this.programs.get(id)
    if (!program) throw new Permanent(`no lead program ${id} in this release`)
    return program
  }

  /** The key's terminals, on the host its lead runs on: `host` where the caller knows it. */
  private async findAll(key: string, budget: Budget, host?: string): Promise<Terminal[]> {
    const on = host ?? (await this.placed()).get(key)
    const list = await this.rpc('terminal.list', { all: true, labels: { 'factory.key': key } }, TerminalList, budget)
    if (on !== undefined && !this.answers(on, this.machineOf(on, list.machines)))
      throw new HostAway(`lead host ${on} cannot be asked now: nothing is known of ${key}`)
    return list.terminals.filter((terminal) => this.isOf(terminal, on, list.machines))
  }

  private async kill(address: string, budget: Budget): Promise<void> {
    try {
      await this.rpc('terminal.kill', { terminal: address }, Empty, budget)
    } catch (error) {
      // Already gone or already finished is what was wanted.
      if (!(error instanceof HcError && error.refusal)) throw error
    }
  }

  /** The app's own entry for the folder, else a stable id the app adopts; `seed`: the id is ours, so the document may have no entry yet. */
  private async spaceId(root: string, budget: Budget): Promise<{ id: string; seed: boolean }> {
    const known = (await appSpaces(this.docRpc(budget))).find(
      (space) => space.folder !== undefined && real(space.folder) === root,
    )
    return { id: known?.id ?? defaultSpaceId(root), seed: known === undefined }
  }

  /**
   * What the screen shows of an agent whose turn may have ended on an API error: `empty` (the error line above an empty
   * prompt), `draft` (the same with text waiting in the box), or `none` (anything else: a dialog, a running turn, no error).
   */
  private async apiErrorPrompt(
    program: LeadProgram,
    terminal: string,
    budget: Budget,
  ): Promise<'empty' | 'draft' | 'none'> {
    try {
      return program.apiErrorPrompt((await this.rpc('terminal.read', { terminal }, Screen, budget)).text)
    } catch (error) {
      if (error instanceof HcError) return 'none'
      throw error
    }
  }

  /**
   * Whether text just sent has left the input box, for a program that has one to read: the box is read after a poll, and while
   * it holds text the program's submit keys are pressed again, up to `MAX_SUBMIT_PRESSES`. True at once for a program that does not read it.
   */
  private async submitted(program: LeadProgram, terminal: string, budget: Budget): Promise<boolean> {
    if (!program.inputText) return true
    const pollMs = this.options.pollMs ?? DELIVER_POLL_MS
    for (let presses = 0; ; presses++) {
      await Bun.sleep(pollMs)
      const { text } = await this.rpc('terminal.read', { terminal }, Screen, budget)
      if (program.inputText(text).trim() === '') return true
      if (presses >= MAX_SUBMIT_PRESSES) return false
      await this.rpc('terminal.keys', { terminal, keys: [...program.submitKeys] }, Empty, budget)
    }
  }

  private async showsPrompt(
    program: LeadProgram,
    terminal: string,
    budget: Budget,
    options: { pressOnly?: boolean } = {},
  ): Promise<boolean> {
    try {
      return program.atPrompt((await this.rpc('terminal.read', { terminal }, Screen, budget)).text, options)
    } catch (error) {
      if (error instanceof HcError) return false
      throw error
    }
  }

  /** The program's step before a start, inside the budget; a refusal no retry fixes loses the lead for good. */
  private async prepare(program: LeadProgram, input: StartTerminal, budget: Budget): Promise<void> {
    const prepared = await program.prepare({
      cwd: input.cwd,
      account: input.account,
      timeoutMs: budget.limit(this.options.processTimeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS),
    })
    if (prepared.ok) return
    throw prepared.error.kind === 'refused' ? new Permanent(prepared.error.detail) : new HcError(prepared.error.detail)
  }

  /**
   * Answers a question the program asks before it runs, when the screen shows one (Claude Code: a session resumed under another
   * account): the agent does not run, and its hooks say nothing, until it is answered (a lead moved off a spent account sat
   * there for the hour of its wake). True when keys were pressed.
   */
  private async answerStartQuestion(program: LeadProgram, address: string, budget: Budget): Promise<boolean> {
    try {
      return await this.pressStartKeys(program, address, budget)
    } catch (error) {
      if (error instanceof HcError) return false
      throw error
    }
  }

  private async pressStartKeys(program: LeadProgram, address: string, budget: Budget): Promise<boolean> {
    const { text } = await this.rpc('terminal.read', { terminal: address }, Screen, budget)
    const keys = program.startAnswer(text)
    if (!keys) return false
    await this.rpc('terminal.keys', { terminal: address, keys }, Empty, budget)
    return true
  }

  private async liveAgent(key: string, budget: Budget): Promise<Terminal | undefined> {
    return (await this.findAll(key, budget)).find((terminal) => terminal.state === 'live' && this.isAgent(terminal))
  }

  /**
   * The start question of the live agent under `key`, answered when its screen shows one, however long ago it started: true
   * when keys were pressed. A screen that is no question gets no key.
   */
  async answerStart(key: string): Promise<Result<boolean>> {
    const budget = this.budget()
    try {
      const live = await this.liveAgent(key, budget)
      const program = live ? this.programOf(live) : undefined
      return ok(live && program ? await this.pressStartKeys(program, live.address, budget) : false)
    } catch (error) {
      return err(asPortError(error))
    }
  }

  /** The agent started when its terminal reports within the window, or is live but silent (unconfirmed: the hooks confirm it later); else an error. */
  private async prove(address: string, budget: Budget): Promise<void> {
    const waitMs = this.options.deliverWaitMs ?? DEFAULT_DELIVER_WAIT_MS
    const pollMs = this.options.pollMs ?? DELIVER_POLL_MS
    const polls = Math.max(1, Math.ceil(waitMs / pollMs))
    let observed = false
    let answers = 0
    for (let i = 0; i < polls; i++) {
      const terminal = await this.rpc('terminal.get', { terminal: address }, Terminal, budget).catch(
        (error: unknown) => {
          if (error instanceof HcError) return undefined
          throw error
        },
      )
      if (terminal) {
        observed = true
        if (terminal.state !== 'live') {
          throw new HcError(`${address} ended before the agent reported (exit ${terminal.exit_code ?? 'unknown'})`)
        }
        // The core calls that question a blocked program, which counts as a report below: the screen is looked at first. Once one
        // question is answered the next may be drawn later, past a report: every poll looks until the agent runs.
        const asking = terminal.turn < 1 && (answers > 0 || terminal.status?.state === 'blocked' || !terminal.reported)
        const program = this.programOf(terminal)
        if (
          asking &&
          program &&
          answers < MAX_START_ANSWERS &&
          (await this.answerStartQuestion(program, address, budget))
        ) {
          answers++
          if (i < polls - 1) await Bun.sleep(pollMs)
          continue
        }
        const running = ['working', 'idle', 'done'].includes(terminal.status?.state ?? '') || terminal.turn >= 1
        if (answers > 0 ? running : terminal.reported || terminal.status !== null || terminal.turn >= 1) return
      }
      if (i < polls - 1) await Bun.sleep(pollMs)
    }
    // A live terminal that is slow to report (a loaded machine) is started, unconfirmed. Only one that cannot be read or ended is a failed start.
    if (observed) return
    throw new HcError(`${address}'s state is unreadable; the agent is unconfirmed`)
  }

  /**
   * The environment a lead's program runs with: the project's `env`, the profile's variables for the account, and the
   * variables that switch the hooks on and tell the usage record who it is.
   */
  private async environment(program: LeadProgram, input: StartTerminal): Promise<Record<string, string>> {
    const own = await program.environment(input.account)
    if (!own.ok) throw new Permanent(own.error.detail)
    // A member calls the API as itself and is counted in its own usage lane; a lead as a lead, under a token of its own.
    const leads = parseLeadKey(input.key) ? this.options.leadToken?.(input.key) : undefined
    const token = input.member?.token ?? leads ?? this.options.agentToken
    return {
      // Before the project's switches, so a project may say otherwise.
      ...(parseLeadKey(input.key) ? BUILD_FAN_OUT : {}),
      // The project's own switches next: every variable below is the factory's and wins over a name of the same spelling.
      ...input.env,
      ...own.value,
      ...this.sessionVariables(input),
      // `factory --help` lists a member its own verbs, not a lead's; a chat is told by FACTORY_THREAD first.
      ...(input.member ? { FACTORY_CALLER: 'member' } : {}),
      ...(token ? { FACTORY_TOKEN: token } : {}),
      ...(this.options.apiUrl ? { FACTORY_URL: this.options.apiUrl } : {}),
    }
  }

  private docRpc(budget: Budget): Rpc {
    return (method, params, schema) => this.rpc(method, params, schema, budget)
  }

  /**
   * One call, inside the budget and the process timeout. `HcError` passes through for the caller to read. `holdMs` is time
   * the core may wait before it answers (a send held for the owner's draft, a stop key's watch), on top of the process timeout.
   */
  private rpc<S extends z.ZodType>(
    method: string,
    params: object,
    schema: S,
    budget: Budget,
    holdMs = 0,
  ): Promise<z.output<S>> {
    const limit = budget.limit((this.options.processTimeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS) + holdMs)
    return this.hc.call(method, params, schema, limit)
  }
}
