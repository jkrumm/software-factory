import type { LoopName, LoopView } from '@software-factory/contract'
import type { HungPass } from '../../domains/improve/selfwatch-model.ts'
import type { Clock } from '../../kernel/clock.ts'
import { PassStopped, stopping, withPassStop } from '../../kernel/pass-stop.ts'
import { countedMs, passTime, type PassTime, withPassTime } from '../../kernel/pass-time.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { errorAttrs, localLine, logEvent, markActive, reportLine, tracePass } from '../../kernel/telemetry.ts'

/**
 * A loop (`docs/language.md`): a named tick with a trigger (an interval, or a kick when something changed), a budget (the
 * items its pass takes, one pass at a time) and one way to act. `run` is one pass and answers a line saying what it did.
 */
export interface LoopSpec {
  name: LoopName
  /** the clock trigger in ms; 0 turns the loop off: it runs only when asked (`runNow`), and no kick starts it */
  intervalMs: number
  /** an event (`changed`) kicks it besides the clock */
  onChange: boolean
  /** passes that may run at once; 1 (single-flight) unless a pass can take minutes and must not hold the next back */
  maxPasses?: number
  /** the watchdog's limit for one pass (`kernel/pass-time.ts` says what it counts), where a pass runs longer than the default by design */
  hangMs?: number
  /** `asked`: somebody asked for this pass (`runNow`), so a loop that would skip it by its own schedule acts */
  run(asked?: boolean): Promise<Result<string, PortError>>
}

/** What a pass the stop ended says it did. */
export const STOPPED_SUMMARY = 'stopped with the server'

/** What the drill's switch (`adapters/loops/stall-switch.ts`) says of a loop: held, and against which limit; null: not held. */
export type StallOf = (loop: string) => { limitMs: number | null } | null

/** How often a held pass looks at its switch again. */
const STALL_POLL_MS = 250

/** Ends a hung server (`LoopRunner.start`): a pass has no time limit of its own, and launchd restarts only a process that exits. */
export interface Watchdog {
  /** the limit of a loop whose spec states none */
  hangMs: number
  /** true while a deploy holds its lock: nothing is ended then, the deploy restarts the server itself */
  deploying(): boolean
  /** a pass is past its limit: called once, the watchdog is done after it */
  onHang(hung: HungPass): void
}

/** How often the watchdog looks; sooner where a limit is shorter than four of these. */
const WATCHDOG_EVERY_MS = 30_000

/** The causes a problem is told apart by in telemetry, fixed words: its own words stay in the local line. */
export type ProblemCode =
  | 'other'
  | 'ci_ledger_read'
  | 'ci_ledger_refused'
  | 'claim_stall'
  | 'desk_macbook_unreachable'
  | 'desk_push_failed'
  | 'errand_check_broken'
  | 'errand_check_unrunnable'
  | 'main_checkout_read'
  | 'shift_session'
  | 'shift_waiting'
  | 'throughput_filing'

/**
 * A problem a loop says. A bare string is an error of the code `other`; a warning is one nothing here has to fix, such as a
 * wait for the owner's machine or a lead.
 */
export type Problem = string | { level: 'warn' | 'error'; code: ProblemCode; line: string }

/** A problem's words, for a summary that joins them. */
export const problemText = (problem: Problem): string => (typeof problem === 'string' ? problem : problem.line)

/**
 * Says a problem that stands once, not on every pass: `said(loop, problems)` logs one record per level and code, when its
 * lines differ from the last time.
 */
export type Said = (loop: string, problems: readonly Problem[]) => void

export function createSaid(log?: (message: string, level: 'warn' | 'error') => void): Said {
  /** per loop, the text last logged under each level and code */
  const stands = new Map<string, ReadonlyMap<string, string>>()
  return (loop, problems) => {
    // each level and code stands for itself: a problem that comes or goes never says another one again
    const groups = new Map<string, { level: 'warn' | 'error'; code: ProblemCode; lines: string[] }>()
    for (const problem of problems) {
      const { level, code, line } =
        typeof problem === 'string' ? { level: 'error' as const, code: 'other' as const, line: problem } : problem
      const at = `${level} ${code}`
      const group = groups.get(at) ?? { level, code, lines: [] }
      group.lines.push(line)
      groups.set(at, group)
    }
    const before = stands.get(loop)
    const now = new Map<string, string>()
    for (const [at, { level, code, lines }] of groups) {
      const text = lines.join('\n')
      now.set(at, text)
      if (text === before?.get(at)) continue
      const line = `${loop} loop: ${text}`
      if (log) log(line, level)
      // an attribute is one word: `desk sync` would be dropped from the record
      else reportLine(level, line, 'loops.problem', { loop: loop.replaceAll(' ', '-'), problem: code })
    }
    stands.set(loop, now)
  }
}

/**
 * What a loop is, declared once beside its pass: its name, how often it runs, whether a change kicks it, how many passes may
 * run at once and its own hang limit. The cadence table of `settings.ts`, the loops table of docs/architecture.md and the
 * runner's spec are all read from it. Adding or removing a loop is its declaration, its entry in `declared.ts` and its name
 * in the contract's `LOOP_NAMES`.
 */
export interface LoopDeclaration {
  readonly name: LoopName
  /** runs on this interval whatever `FACTORY_TICK_MS` is (a tick of 0 still turns it off) */
  readonly fixedMs?: number
  /** runs on the tick but never more often than this (a sweep runs `make check`, the Judge and GitHub are asked for) */
  readonly leastMs?: number
  /** an event (`changed`) kicks it besides the clock */
  readonly onChange?: boolean
  /** passes that may run at once; 1 (single-flight) unless a pass can take minutes and must not hold the next back */
  readonly maxPasses?: number
  /** the watchdog's limit for one pass (`kernel/pass-time.ts` says what it counts), where a pass runs longer than the default by design */
  readonly hangMs?: number
  /** source files, under `apps/server/src/` (globs allowed), that ask the agw workflows for this loop besides `app/loops/<name>.ts`: for the loops table */
  readonly askedIn?: readonly string[]
}

export const declareLoop = (loop: LoopDeclaration): LoopDeclaration => loop

/** The spec of a declared loop: its `run` is one pass and answers a line saying what it did. */
export function loopSpec(wiring: LoopWiring, loop: LoopDeclaration, run: LoopSpec['run']): LoopSpec {
  return {
    name: loop.name,
    intervalMs: wiring.intervalMs,
    onChange: loop.onChange ?? false,
    ...(loop.maxPasses === undefined ? {} : { maxPasses: loop.maxPasses }),
    ...(loop.hangMs === undefined ? {} : { hangMs: loop.hangMs }),
    run,
  }
}

/** What the composition hands every loop: its interval (`loopSettings.intervalMs`) and the shared `said`. */
export interface LoopWiring {
  intervalMs: number
  said: Said
}

/**
 * A loop whose pass answers a record: the pass runs, a failed one is the loop's failure, the problems the record names are
 * said once (`null`: nothing to say this time, the last saying stands; a pass that ends after the server's stop says
 * none), and the summary is the line the runner keeps.
 */
export function passLoop<P>(
  wiring: LoopWiring,
  spec: {
    loop: LoopDeclaration
    pass(asked: boolean): Promise<Result<P, PortError>>
    /** whether the pass did something worth a span (its counts above zero); a pass that only looked records nothing */
    active?(pass: P): boolean
    problems?(pass: P): readonly Problem[] | null
    summary(pass: P): string
  },
): LoopSpec {
  return loopSpec(wiring, spec.loop, async (asked) => {
    const pass = await spec.pass(asked ?? false)
    if (!pass.ok) return pass
    if (spec.active?.(pass.value)) markActive()
    // the stop itself ends calls of a pass: the next boot runs it again and says a problem that stands
    const problems = stopping() ? null : spec.problems?.(pass.value)
    if (problems) wiring.said(spec.loop.name, problems)
    return ok(spec.summary(pass.value))
  })
}

export interface LoopRunner {
  /**
   * Starts the clocks; a loop with no interval has none. With `passes` each loop is scheduled from its last recorded pass
   * (the first one after the time left of its interval, at once when it never ran); without, from now. With a watchdog,
   * a pass in flight past its loop's limit (`countedMs`) is reported to it.
   */
  start(watchdog?: Watchdog): Promise<void>
  /**
   * Stops the clocks and waits for the passes in flight, at most `graceMs`. A pass inside an agw call is not killed and not
   * waited out: its call is recorded in `loop_calls` and the next boot takes it up again under the same key.
   */
  stop(graceMs?: number): Promise<void>
  /**
   * One pass now, for `loop run` and the scenarios. A pass already running is not started again (single-flight): the
   * answer says so and waits for it.
   */
  runNow(name: LoopName): Promise<{ started: boolean; summary: string | null; error: string | null } | null>
  /**
   * Something changed. Every loop that listens for change, but the one that made it, starts a pass (or is marked to run once
   * more when it is in one). The loop guard: a change a loop made never fires that loop again.
   */
  changed(by: LoopName | null): void
  view(): LoopView[]
  /** the last time a pass of the loop ended ok */
  lastOkAt(name: LoopName): Date | null
}

interface State {
  spec: LoopSpec
  timer: ReturnType<typeof setInterval> | null
  inFlight: Set<Promise<void>>
  /** when each pass in flight began and what of it the hang limit counts: one entry per pass, removed when it ends */
  begun: Set<Begun>
  again: boolean
  runs: number
  kicks: number
  droppedKicks: number
  lastStartedAt: Date | null
  lastPassAt: Date | null
  lastOkAt: Date | null
  lastError: string | null
  lastSummary: string | null
}

/** One pass in flight: when it began, what of it the limit counts, the limit the drill's switch gave it, and whether the switch holds it. */
interface Begun {
  at: Date
  time: PassTime
  limitMs: number | null
  held: boolean
}

/** When each loop's pass last ended, kept across restarts (`migrations/1000_loop_passes.sql`). */
export interface LoopPasses {
  load(): Promise<ReadonlyMap<LoopName, Date>>
  /** `ok`: the pass also worked */
  record(name: LoopName, at: Date, ok: boolean): Promise<void>
}

export function createLoopRunner(input: {
  loops: readonly LoopSpec[]
  clock: Clock
  passes?: LoopPasses
  /** the drill's stall switch: a loop it names holds its next pass (the watchdog counts the hold) until the switch is gone */
  stall?: StallOf
  /** the server's drain: once aborted no pass starts, and every pass in flight sees it (`kernel/pass-stop.ts`) */
  draining?: AbortSignal
  log?: (message: string) => void
}): LoopRunner {
  const log = input.log ?? ((message: string) => localLine('error', message))
  const states = new Map<LoopName, State>(
    input.loops.map((spec) => [
      spec.name,
      {
        spec,
        timer: null,
        inFlight: new Set<Promise<void>>(),
        begun: new Set<Begun>(),
        again: false,
        runs: 0,
        kicks: 0,
        droppedKicks: 0,
        lastStartedAt: null,
        lastPassAt: null,
        lastOkAt: null,
        lastError: null,
        lastSummary: null,
      },
    ]),
  )

  /** The drill's switch holds the pass while its file exists; a stop ends the hold, and so does the file's removal (the pass then runs on its own limit). */
  async function holdWhileStalled(state: State, begun: Begun): Promise<boolean> {
    let held = input.stall?.(state.spec.name)
    const was = Boolean(held)
    for (; held && !halted(); held = input.stall?.(state.spec.name)) {
      begun.held = true
      begun.limitMs = held.limitMs
      await Bun.sleep(STALL_POLL_MS)
    }
    if (!halted()) {
      begun.held = false
      begun.limitMs = null
    }
    return was
  }

  /** One pass; never throws. A problem that stands is logged once, not on every pass. */
  async function pass(state: State, asked: boolean): Promise<void> {
    state.runs++
    const begun: Begun = {
      at: input.clock.now(),
      time: passTime(() => input.clock.now().getTime()),
      limitMs: null,
      held: false,
    }
    state.lastStartedAt = begun.at
    state.begun.add(begun)
    const before = state.lastError
    const wasHeld = await holdWhileStalled(state, begun)
    if (halted() && wasHeld) {
      state.begun.delete(begun)
      return
    }
    let cut = false
    let worked = false
    try {
      const result = (await withPassStop(input.draining, () =>
        withPassTime(begun.time, () => tracePass(state.spec.name, () => state.spec.run(asked))),
      )) as Result<string, PortError>
      if (result.ok) {
        worked = true
        state.lastOkAt = input.clock.now()
        state.lastError = null
        state.lastSummary = result.value
      } else {
        state.lastError = `${result.error.kind}: ${result.error.detail}`
      }
    } catch (error) {
      if (error instanceof PassStopped) {
        cut = true
        state.lastError = null
        state.lastSummary = STOPPED_SUMMARY
      } else state.lastError = `crashed: ${error instanceof Error ? error.message : String(error)}`
    }
    if (state.lastError !== null && state.lastError !== before) log(`loop ${state.spec.name}: ${state.lastError}`)
    // a pass the stop ended is not recorded: the next boot finds it due
    if (cut) {
      state.begun.delete(begun)
      return
    }
    const at = input.clock.now()
    state.lastPassAt = at
    try {
      await input.passes?.record(state.spec.name, at, worked)
    } catch (error) {
      log(`loop ${state.spec.name}: pass not recorded: ${error instanceof Error ? error.message : String(error)}`)
      logEvent('error', 'loop.pass_not_recorded', { loop: state.spec.name, ...errorAttrs(error) })
    }
    state.begun.delete(begun)
  }

  /** When the oldest pass in flight began; a pass that never ends keeps it standing. */
  const passSince = (state: State): string | null => {
    const [oldest] = [...state.begun].map((pass) => pass.at.getTime()).sort((a, b) => a - b)
    return oldest === undefined ? null : new Date(oldest).toISOString()
  }

  /** What the watchdog holds against the limit, of the pass in flight the longest by it (see `countedMs`); null with none in flight. */
  const passCountedMs = (state: State): number | null => {
    const counted = [...state.begun].map((pass) => countedMs(pass.time))
    return counted.length === 0 ? null : Math.max(...counted)
  }

  const busy = (state: State): boolean => state.inFlight.size >= (state.spec.maxPasses ?? 1)

  /** Starts a pass unless the loop is at its limit (then waits for those); once more after it if something changed meanwhile. */
  function start(state: State, asked = false): Promise<void> {
    if (busy(state)) return Promise.all(state.inFlight).then(() => undefined)
    if (input.draining?.aborted) return Promise.resolve()
    const running: Promise<void> = (async () => {
      do {
        state.again = false
        await pass(state, asked)
        asked = false
      } while (state.again && !input.draining?.aborted)
    })().finally(() => {
      state.inFlight.delete(running)
    })
    state.inFlight.add(running)
    return running
  }

  let stopped = false
  const halted = (): boolean => stopped || input.draining?.aborted === true
  let watching: ReturnType<typeof setInterval> | null = null

  function unwatch(): void {
    if (watching) clearInterval(watching)
    watching = null
  }

  /** The first pass in flight past its loop's limit, or null. */
  function hungPass(hangMs: number): HungPass | null {
    const now = input.clock.now()
    for (const state of states.values()) {
      for (const pass of state.begun) {
        if (countedMs(pass.time) < (pass.limitMs ?? state.spec.hangMs ?? hangMs)) continue
        return {
          loop: state.spec.name,
          since: pass.at.toISOString(),
          at: now.toISOString(),
          ...(pass.held ? { drill: true as const } : {}),
        }
      }
    }
    return null
  }

  function watch(watchdog: Watchdog): void {
    const shortest = Math.min(...[...states.values()].map((state) => state.spec.hangMs ?? watchdog.hangMs))
    watching = setInterval(
      () => {
        if (watchdog.deploying()) return
        const hung = hungPass(watchdog.hangMs)
        if (!hung) return
        unwatch()
        watchdog.onHang(hung)
      },
      Math.max(10, Math.min(WATCHDOG_EVERY_MS, shortest / 4)),
    )
  }
  /** false when the record could not be read: no loop is then known to be due, so each waits one interval from now */
  let recordRead = true

  /** Seeds each loop's last pass from the record; a record that cannot be read schedules every loop from boot. */
  async function loadPasses(passes: LoopPasses): Promise<void> {
    try {
      for (const [name, at] of await passes.load()) {
        const state = states.get(name)
        if (state) state.lastPassAt = at
      }
    } catch (error) {
      recordRead = false
      logEvent('error', 'loops.passes_not_loaded', errorAttrs(error))
      log(
        `loops: last passes not loaded, scheduling from boot: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /** The clock of one loop: from now without a record, else the first pass after what is left of the interval since the last. */
  function arm(state: State): void {
    const { intervalMs } = state.spec
    const tick = () => {
      if (!busy(state)) void start(state)
    }
    if (!input.passes) {
      state.timer = setInterval(tick, intervalMs)
      return
    }
    const left = !recordRead
      ? intervalMs
      : state.lastPassAt
        ? state.lastPassAt.getTime() + intervalMs - input.clock.now().getTime()
        : 0
    state.timer = setTimeout(
      () => {
        tick()
        state.timer = setInterval(tick, intervalMs)
      },
      Math.max(0, left),
    )
  }

  return {
    async start(watchdog) {
      if (input.passes) await loadPasses(input.passes)
      if (stopped) return
      if (watchdog && !watching) watch(watchdog)
      for (const state of states.values()) if (state.spec.intervalMs > 0 && !state.timer) arm(state)
    },

    async stop(graceMs = Number.POSITIVE_INFINITY) {
      stopped = true
      unwatch()
      for (const state of states.values()) {
        if (state.timer) clearTimeout(state.timer)
        state.timer = null
      }
      const passes = Promise.all([...states.values()].flatMap((state) => [...state.inFlight]))
      if (graceMs === Number.POSITIVE_INFINITY) await passes
      else await Promise.race([passes, Bun.sleep(graceMs)])
    },

    async runNow(name) {
      const state = states.get(name)
      if (!state) return null
      const started = !busy(state)
      await start(state, true)
      return { started, summary: state.lastSummary, error: state.lastError }
    },

    changed(by) {
      for (const state of states.values()) {
        if (!state.spec.onChange || state.spec.intervalMs <= 0) continue
        if (state.spec.name === by) {
          state.droppedKicks++
          continue
        }
        state.kicks++
        if (busy(state)) state.again = true
        else void start(state)
      }
    },

    view() {
      return [...states.values()].map((state) => ({
        name: state.spec.name,
        intervalMs: state.spec.intervalMs,
        onChange: state.spec.onChange,
        running: state.inFlight.size > 0,
        passSince: passSince(state),
        passCountedMs: passCountedMs(state),
        hangMs: state.spec.hangMs ?? null,
        runs: state.runs,
        kicks: state.kicks,
        droppedKicks: state.droppedKicks,
        lastStartedAt: state.lastStartedAt?.toISOString() ?? null,
        lastPassAt: state.lastPassAt?.toISOString() ?? null,
        lastOkAt: state.lastOkAt?.toISOString() ?? null,
        lastError: state.lastError,
        lastSummary: state.lastSummary,
      }))
    },

    lastOkAt: (name) => states.get(name)?.lastOkAt ?? null,
  }
}
