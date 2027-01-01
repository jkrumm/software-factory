import { hostLabel, isAppleStep, isStepHost, WAITER_TTL_MS } from '../../kernel/step-hosts.ts'

/** A holder that has not renewed within this long has died: its slot is free. It renews well inside it. */
export const SLOT_LEASE_MS = 30_000
export { WAITER_TTL_MS }

/** A waiter that asked lately, or a holder whose lease runs. */
export const rowAlive = (row: SlotRow, now: Date): boolean =>
  row.slot === null
    ? row.seenAt.getTime() >= now.getTime() - WAITER_TTL_MS
    : (row.leasedUntil?.getTime() ?? 0) >= now.getTime()

/** The live holders of slots on step hosts: what a host is running or has had placed on it. */
export const liveAwayHolders = (rows: readonly SlotRow[], now: Date): SlotRow[] =>
  rows.filter((row) => isStepHost(row.host) && row.slot !== null && rowAlive(row, now))

/**
 * The share of a lead host's memory and cores that the steps of its leads may use together: the slice their containers run
 * in holds half the machine (`docs/plan/lh/plan.md`).
 */
export const LEAD_SHARE = 0.5

const LEAD_ROW = 'lead:'

/**
 * The row id of a slot call of a lead on another machine: its attempt is in it, so it neither renews nor gives back
 * another caller's row, and its steps are told apart from the steps sent to the same host.
 */
export const leadRowId = (issue: number, attempt: number, id: string): string => `${LEAD_ROW}${issue}-${attempt}:${id}`

export const isLeadRow = (row: { id: string }): boolean => row.id.startsWith(LEAD_ROW)

export interface SlotRow {
  id: string
  name: string
  requestedAt: Date
  seenAt: Date
  /** the slot number, once granted */
  slot: number | null
  leasedUntil: Date | null
  grantedAt: Date | null
  runMs: number | null
  /** the resident size of the command's process tree at its last renewal, and its peak */
  rssMib: number | null
  peakRssMib: number | null
  /** why a waiter is still waiting, as of its last call */
  why: string | null
  /** the caller's working directory, when it sent one */
  cwd: string | null
  /** when a step behind this waiter was first granted past it, and which one: the start of the passing window */
  passedAt: Date | null
  passedBy: string | null
  /** what the waiter was told it waits for at its last call (`WaitKind`); null once granted */
  whyKind: WaitKind | null
  /** the ms this waiter has spent under each reason so far: the time between two calls counts to the reason of the first */
  waitSplit: Readonly<Partial<Record<WaitKind, number>>>
  /**
   * where the row stands: a holder on a step host counts in that host's fit and never in the mini's; a waiter with a host
   * waits for that one alone (`FACTORY_SLOT_HOST=<name>`). Null is the mini, and a waiter any host may take.
   */
  host?: StepHost | null | undefined
  /** a step of the landing that holds its project's merge window, as the server believed it (`windowStepOf`, NL85) */
  window?: boolean | undefined
  /** granted as a step learned to be short (`isShortStep`): no line, no load gate, and it paces neither */
  short?: boolean | undefined
  /** a serving step host could run this step: it counts toward `slotsMax` and not in the mini's test line */
  mayLeave?: boolean | undefined
  /** the row of the slot run whose command made this call: that holder takes no place while this row lives */
  under?: string | null | undefined
}

/**
 * The holders whose command stands on a slot call under it, waiting or running: such a holder takes no place, so another
 * step may start. Read from the live rows alone, so a killed nested call gives the caller its place back when its row lapses.
 */
export const yieldedIds = (rows: readonly SlotRow[], now: Date): ReadonlySet<string> =>
  new Set(rows.flatMap((row) => (row.under && rowAlive(row, now) ? [row.under] : [])))

/** A host a step runs on: `mini` or a step host's name (the contract's `StepHost`: domains import no contract). */
export type StepHost = string

/**
 * What a wait waits for: every slot taken, the memory fit, swap growing, the load gate (the tripwire under the aim), a step
 * with no size known, the line ahead, the cores fit, an exclusive step of its group held by another step, a step host
 * (a step that may leave the mini, which takes no place on it meanwhile), or `FACTORY_SLOTS_MAX` on such steps.
 */
// `class`: an exclusive step of the same group holds a slot (a stored `capacity_slots.why_kind` value)
export const WAIT_KINDS = [
  'slots',
  'memory',
  'swap',
  'load',
  'unsized',
  'line',
  'cores',
  'class',
  'host',
  'limit',
] as const
export type WaitKind = (typeof WAIT_KINDS)[number]

/**
 * The exclusive group of a step, or null: at most one step of a group holds a slot at a time, whichever repo runs it.
 * `apple` is every step named `<repo>-apple` or `<project> apple`, the name dotfiles `docs/apple-signing.md` gives every
 * xcodebuild, devicectl, archive and notarisation (iris, ntfy-mac, shutterflow and any later Xcode user). One at a time
 * not for memory (the 14 days to 2026-11-16: iris-apple peaked at 2.8 GiB, ntfy-mac-apple 2.7, shutterflow-apple 2.1, so
 * two would fit beside the leads on 32 GiB) but because the simulators and the signing keychain are the host's: iris's
 * `scripts/apple-slot --sim` shuts every simulator down when its job ends. Cargo builds are not exclusive: measured at 5.6 GiB
 * and 3 cores (shutterflow cargo test, p80), they are packed by the memory and cores fit like any other step.
 */
export function exclusiveStepOf(name: string): string | null {
  return isAppleStep(name) ? 'apple' : null
}

/** What a step that may leave the mini is told while it takes no place there. */
const HOST_WAIT_WHY = 'waiting for a step host: the mini keeps its places for the steps only it can run'

/** A step is learned as short from at least this many runs of its name on the mini within `SHORT_STEP_WINDOW_MS`, */
const SHORT_STEP_RUNS = 5
export const SHORT_STEP_WINDOW_MS = 7 * 86_400_000
/** with a 90th percentile of CPU seconds at most this (replay of 9 hours on 24 December 2026 with 30 live: 45 frees 78 more minutes, 60 frees 174, 90 frees 177), */
const SHORT_STEP_CPU_S = 60
/** and no peak over this. */
const SHORT_STEP_PEAK_MIB = 2_048
/** The most short grants held at once; a further one queues as any step. */
const SHORT_STEP_GRANTS = 2

/**
 * Whether the runs of this name say the step is short, so it need not stand behind long builds. Learned, never declared:
 * a long run of the name counts from then on, so a name that grows leaves the rule by itself. An exclusive step never is.
 */
export function isShortStep(
  name: string,
  runs: readonly { cpuSeconds: number | null; peakRssMib: number | null }[],
): boolean {
  if (exclusiveStepOf(name) !== null) return false
  const measured = runs.flatMap((run) =>
    run.cpuSeconds === null || run.peakRssMib === null ? [] : [{ cpu: run.cpuSeconds, mib: run.peakRssMib }],
  )
  if (measured.length < SHORT_STEP_RUNS) return false
  const cpu = measured.map((run) => run.cpu).sort((a, b) => a - b)
  const p90 = cpu[Math.ceil(cpu.length * 0.9) - 1] ?? Infinity
  return p90 <= SHORT_STEP_CPU_S && measured.every((run) => run.mib <= SHORT_STEP_PEAK_MIB)
}

/**
 * The cores a step with none learned is taken to need: the p85 of every step's cores (CPU seconds over its run) on the
 * day to 2026-11-16 was 0.83. That ledger counted only the processes alive at a `ps` sample, so the figure is rounded up
 * to the next core; runs since `factory slot run` reads the exit's resource usage (every reaped descendant) replace it.
 */
export const DEFAULT_STEP_CORES = 1

/**
 * How long a waiter may be passed by smaller steps before its memory is reserved: from then on a
 * step passes it only when it fits now and is learned to end before the reserved start (`reservedStartMs`).
 */
export const DEFAULT_PASS_AFTER_MS = 10 * 60_000

/** For how long a step just granted is not yet in the load reading: the average it is read from covers a minute. */
export const FRESH_STEP_MS = 60_000
/**
 * While the load tripwire holds, one step starts in this time, up to the base slots. A step older than this is part of the
 * load the samples show, not a burst still to come: counting it for its whole run let one compile that crawled for 58
 * minutes on a loaded host keep 17 steps waiting (22 December 2026).
 */
export const TRIPPED_STEP_MS = 5 * 60_000
/**
 * What one running step adds to the load average, in threads: the slope of the mini's minute samples over the steps held a
 * minute before, 7.8 on 11,764 minutes from 29 November to 7 December 2026 (intercept 5.5). Its learned cores are about 1,
 * so the cores fit cannot stand in for it.
 */
const FRESH_STEP_LOAD = 8

/** Whether another short grant may be held beside those in `rows`. */
export const shortPlaceFree = (rows: readonly SlotRow[]): boolean =>
  rows.filter((row) => row.slot !== null && row.short === true).length < SHORT_STEP_GRANTS

/**
 * Whether the mini's load gate would hold a step that asks now. The first step on an empty mini is always granted (`decide`),
 * whatever the load; then the tripwire holds even a base slot for `TRIPPED_STEP_MS` after the last grant, and a slot beyond the base waits while the load is not ok, or
 * the load now with the fresh grants (`FRESH_STEP_LOAD` each) is over the ceiling. The same tests `decide` makes, for the
 * placement to weigh before the step is refused.
 */
export function loadGateOver(input: {
  holders: number
  base: number
  tripped: boolean
  /** the trip is held and the load is back at its release line (`tripEases`) */
  easing?: boolean
  loadOk: boolean
  load: number | null
  ceiling: number
  fresh: number
  /** the holders granted within `TRIPPED_STEP_MS` */
  recent: number
}): boolean {
  if (input.holders === 0) return false
  if (input.easing && input.fresh === 0) return false
  if (input.tripped) return input.holders >= input.base || input.recent > 0
  if (input.holders < input.base) return false
  if (!input.loadOk) return true
  return input.load !== null && input.load + input.fresh * FRESH_STEP_LOAD > input.ceiling
}

/** What the memory rule is given: the learned peak of the caller's step, the host's free memory, and the base the extras are measured from. */
/** Where a step's size comes from: its own learned runs, else a prior from the steps of its project. */
export type PeakFrom = 'learned' | 'kind' | 'project' | 'default'

const PEAK_SOURCE: Record<PeakFrom, string> = {
  learned: 'learned from the last runs',
  kind: 'a guess: the largest step of this kind in the project, none of this one run yet',
  project: "a guess: the project's largest step, none of this one run yet",
  default: 'a guess: nothing of this project learned yet',
}

export interface SlotFit {
  peakMib: number | null
  /** how `peakMib` was known; absent means learned */
  peakFrom?: PeakFrom
  /**
   * the learned peak of each waiter's step by the waiter's id (a missing id is unknown). Never by step name: two repos run a
   * `make check-fast` of different sizes, and callers that disagree on the line order each wait for the other.
   */
  peakById?: ReadonlyMap<string, number | null>
  /** how each of those peaks was known; a missing id reads as learned */
  peakFromById?: ReadonlyMap<string, PeakFrom>
  /** what each holder is held to reach, by its id: its size and the growth `heldNeeds` counts for it (a missing id has none: its growth reads as 0) */
  heldPeakById?: ReadonlyMap<string, number | null>
  freeMib: number | null
  /** what the running steps will still grow by */
  growthMib: number
  /** the most steps at once, whatever the memory */
  max: number
  /** whether the load tripwire (or, with too few samples for it, the reading now) allows a step beyond the base slots */
  loadOk: boolean
  /**
   * The load tripwire is tripped (minutes on end over the ceiling, never one peak): no step starts beside one granted within
   * `TRIPPED_STEP_MS`, a base slot included, and none beyond the base. The first step always starts, so the line moves one
   * step at a time and never stands behind one long step.
   */
  loadTripped?: boolean
  /** the tripwire is only held and the load is back at its release line (`tripEases`): one step starts in any `FRESH_STEP_MS`, beyond the base too (NL91) */
  loadEasing?: boolean
  headroomMib: number
  /** swap in use rose over the newest host samples (`swapGrowing`): a second step would page the first one's memory out */
  swapGrowing?: boolean
  /** the load now and its ceiling: a step beyond the base also needs them, with the fresh grants added (`FRESH_STEP_LOAD`) */
  load?: number | null
  extraLoad?: number
  /** where `extraLoad` comes from, for the message: the setting or the aim's multiple of the cores */
  extraLoadFrom?: string
  /** why `loadOk` is false in words of its own (the tripwire's), in place of `load` and `extraLoad` */
  loadWhy?: string
  /**
   * The cores the steps beyond the base may use together: the host's cores. Null or absent: no cores fit. Steps are
   * packed by what each is learned to take, so several light steps run beside one heavy one.
   */
  cores?: number | null
  /** what the caller's step is learned to take in cores; absent: `DEFAULT_STEP_CORES` */
  stepCores?: number
  /** the cores of each waiter's step ahead of the caller, by id; a missing id takes `DEFAULT_STEP_CORES` */
  coresById?: ReadonlyMap<string, number>
  /** the cores the running steps are learned to take, summed */
  heldCores?: number
  /** how many of the running steps wait on a lock (`isParked`), counted as one in every need; for the message */
  parkedSteps?: number
  /** each waiter's learned run in ms by id, for the order of the line; a missing or null id has none learned */
  runMsById?: ReadonlyMap<string, number | null>
  /** the caller's step's learned run in ms (null or absent: none learned, so it never backfills ahead of a reserved head) */
  stepRunMs?: number | null
  /** each holder's step's learned run in ms by the holder's id; a missing or null id has none learned and reads as ending now */
  heldRunMsById?: ReadonlyMap<string, number | null>
}

/** One step as the grant weighs it: its name (and so its class), its learned memory peak and its cores. */
interface StepSize {
  name: string
  peakMib: number | null
  peakFrom: PeakFrom
  cores: number
  /** believed to be the merge window's step (`windowStepOf`) */
  window: boolean
}

/** The slots taken: how many, how many of them within `FRESH_STEP_MS` and `TRIPPED_STEP_MS`, and how many of each exclusive group. */
interface Taken {
  count: number
  /** every holder, the short ones too: only a host with none has room nobody need check */
  running: number
  fresh: number
  recent: number
  groups: ReadonlyMap<string, number>
}

/** What a granted step waited for: its whole wait and the split of it by reason (the time between two calls counts to the reason given at the first). */
export interface Waited {
  ms: number
  split: Readonly<Partial<Record<WaitKind, number>>>
}

export interface SlotView {
  id: string
  name: string
  granted: boolean
  slot: number | null
  leaseMs: number
  /** callers in line before this one */
  ahead: number
  /** how long the command may run once granted */
  runMs: number
  /** why the caller waits, when it does */
  why: string | null
  /** what kind of wait `why` words (`Slot.kind`) */
  kind?: string
  /** where the granted step runs */
  host: StepHost
  /** an `offMini` call no step host would take */
  never?: boolean
}

const gib = (mib: number): string => `${(mib / 1024).toFixed(1)} GiB`

const cores = (n: number): string => `${Math.round(n * 10) / 10}`

/**
 * Whether a caller that says it runs inside its landing's merge window is believed (NL85): its project's window is held
 * now, or nobody can tell who holds one (`held` null), and no other live step of that project is believed already.
 */
export function windowStepOf(input: {
  id: string
  /** the project of the caller's working directory */
  project: string | undefined
  held: ReadonlySet<string> | null
  /** the live holders and waiters */
  rows: readonly SlotRow[]
  projectOf: (row: SlotRow) => string | undefined
}): boolean {
  const { project, held } = input
  if (project === undefined || (held !== null && !held.has(project))) return false
  return !input.rows.some((row) => row.id !== input.id && row.window === true && input.projectOf(row) === project)
}

/** How many of the holders were granted their slot within the last `ms`; a short grant adds no load to wait for. */
export const grantedWithin = (holders: readonly SlotRow[], ms: number, now: Date): number =>
  holders.filter((row) => row.short !== true && row.grantedAt !== null && now.getTime() - row.grantedAt.getTime() < ms)
    .length

/**
 * The holders of `grantedWithin` the tripwire paces: an exclusive step (NL84) and a merge window's step (NL85) pass it, so
 * their grants restart no wait of the others.
 */
export const pacedWithin = (holders: readonly SlotRow[], ms: number, now: Date): number =>
  grantedWithin(
    holders.filter((row) => exclusiveStepOf(row.name) === null && row.window !== true),
    ms,
    now,
  )

/** Whether `step` gets a slot with `taken` held, and if not why. */
function decide(
  taken: Taken,
  base: number,
  fit: SlotFit,
  step: StepSize,
): { grant: true } | { grant: false; why: string; kind: WaitKind } {
  const holders = taken.count
  const max = Math.max(base, fit.max)
  if (holders >= max) return { grant: false, kind: 'slots', why: `all ${max} slots are busy` }
  const group = exclusiveStepOf(step.name)
  if (group !== null && (taken.groups.get(group) ?? 0) > 0)
    return {
      grant: false,
      kind: 'class',
      why: `an exclusive ${group} step holds a slot: one at a time, whichever repo runs it`,
    }
  if (taken.running === 0) return { grant: true }
  // An exclusive step passes the load gates (NL84): it is one step, its class's whole line waits behind it, and memory, swap
  // and the cores fit still hold it.
  // The step of the landing that holds the merge window keeps its repo's whole merge line waiting, the same way (NL85).
  // A held trip whose load is back at the release line lets one step a minute start, base or not (NL91).
  const loadGated = group === null && !step.window
  const drips = fit.loadEasing === true && taken.fresh === 0
  if (fit.swapGrowing)
    return {
      grant: false,
      kind: 'swap',
      why: 'swap in use is growing: one step at a time until it settles, whatever memory is free',
    }
  const { peakMib } = step
  const { freeMib } = fit
  const known = peakMib !== null && freeMib !== null
  // The base slots are the concurrency the host is sized for: they keep no headroom, only the step's own fit (swap growing
  // is already refused above). The headroom guards the host against the slots beyond the base.
  const room = holders < base ? 0 : fit.headroomMib
  const fits = known && peakMib + fit.growthMib <= freeMib - room
  const memory = (): { grant: false; why: string; kind: WaitKind } => ({
    grant: false,
    kind: 'memory',
    why: `waiting for memory: needs ${gib(peakMib ?? 0)} (${PEAK_SOURCE[step.peakFrom]}), ${gib(Math.max(0, (freeMib ?? 0) - fit.growthMib))} free after ${gib(fit.growthMib)} the running steps still grow${room === 0 ? ', no headroom for a base slot' : `, headroom ${gib(room)}`}`,
  })
  if (loadGated && !drips && holders < base && fit.loadTripped && taken.recent > 0)
    return {
      grant: false,
      kind: 'load',
      why: `${fit.loadWhy ?? 'load is too high'}: one new step every ${TRIPPED_STEP_MS / 60_000} minutes until it settles`,
    }
  if (holders < base) return !known || fits ? { grant: true } : memory()
  if (loadGated && !drips && !fit.loadOk) {
    const over =
      fit.loadWhy ??
      (fit.load != null && fit.extraLoad !== undefined
        ? `the load now is over ${fit.extraLoad}${fit.extraLoadFrom ? ` (${fit.extraLoadFrom})` : ''}`
        : 'load is too high')
    return { grant: false, kind: 'load', why: `${over} for a slot beyond the first ${base}` }
  }
  // The load of a step shows a minute after its grant, so a whole line let in on one low reading arrives at once: on
  // 7 December 2026 six steps went within 3 s of the tripwire clearing and the load ran from 8 to 109.
  const { load, extraLoad } = fit
  if (loadGated && load != null && extraLoad !== undefined && load + taken.fresh * FRESH_STEP_LOAD > extraLoad) {
    // no load figure in the words: the caller prints a line whenever they change
    const unread =
      taken.fresh === 0
        ? ''
        : ` plus ${FRESH_STEP_LOAD} for each of the ${taken.fresh} steps started in the last minute, not in the reading yet,`
    return {
      grant: false,
      kind: 'load',
      why: `the load now${unread} is over ${extraLoad} for a slot beyond the first ${base}`,
    }
  }
  const held = fit.heldCores ?? 0
  if (fit.cores != null && held > 0 && held + step.cores > fit.cores)
    return {
      grant: false,
      kind: 'cores',
      why: `waiting for cores: needs ${cores(step.cores)}, the ${holders} running steps are learned to take ${cores(held)} of the ${fit.cores} cores${(fit.parkedSteps ?? 0) > 1 ? ` (${fit.parkedSteps} wait on a lock and count as one)` : ''}`,
    }
  if (peakMib === null)
    return {
      grant: false,
      kind: 'unsized',
      why: `no learned peak for this step yet, so no slot beyond the first ${base}`,
    }
  if (freeMib === null)
    return { grant: false, kind: 'unsized', why: 'no recent free-memory reading, so no slot beyond the base' }
  return fits ? { grant: true } : memory()
}

/**
 * Whether a step may pass a head that was passed for the whole window anyway: the freeze exists so small steps cannot keep
 * the head out for ever, and a step does not keep it out when the head still fits beside it once the holders granted
 * before the passing began have ended (their resident size is then free again). Both sizes must be learned or guessed and
 * the free memory known; otherwise the freeze holds. The holders granted since the passing began are the passers: they stay
 * and are already in the used memory. `headroomMib` is what the head's slot keeps free: none when both fit in the base.
 */
function headFitsBeside(
  head: SlotRow,
  step: SlotRow,
  held: readonly SlotRow[],
  fit: SlotFit,
  headroomMib: number,
): boolean {
  const headMib = fit.peakById?.get(head.id) ?? null
  const stepMib = fit.peakById?.get(step.id) ?? fit.peakMib
  if (headMib === null || stepMib === null || fit.freeMib === null || head.passedAt === null) return false
  const passedAt = head.passedAt.getTime()
  const before = (row: SlotRow): boolean => row.grantedAt !== null && row.grantedAt.getTime() < passedAt
  const released = held.filter(before).reduce((sum, row) => sum + (row.rssMib ?? 0), 0)
  // what the holders that stay (the passers) will still take on, as the head's own fit counts the growth of every holder
  const staying = held
    .filter((row) => !before(row))
    .reduce((sum, row) => sum + Math.max(0, (fit.heldPeakById?.get(row.id) ?? 0) - (row.rssMib ?? 0)), 0)
  return headMib + stepMib + staying + headroomMib <= fit.freeMib + released
}

/**
 * The reservation of a head that was passed for the whole window: in how many ms its memory is free, counted from the running
 * steps' learned remaining runtime (the learned run less the time they ran). The holders are taken to end in that order, each
 * freeing its resident size, until the head's size, what the holders left still grow by and the headroom fit in the free memory
 * plus what ended. A holder with no learned run reads as ending now, so the reserved start is never later than the true one:
 * a step that ends before it cannot delay the head. A holder that has run past its learned run is still running, so "now" is
 * known to be wrong for it (the head would be reserved a start that never comes and every step behind it would wait, a base
 * slot idle, for as long as the holder runs): it is taken to need as much longer as it has already overrun. Null when the head's size or the free memory is unknown, or when it does
 * not fit even with every holder gone: no step backfills then, and the head keeps the whole line. `base` is the number of
 * base slots: below it the head keeps no headroom.
 */
export function reservedStartMs(
  head: SlotRow,
  held: readonly SlotRow[],
  fit: SlotFit,
  base: number,
  now: Date,
): number | null {
  const headMib = fit.peakById?.get(head.id) ?? null
  if (headMib === null || fit.freeMib === null) return null
  const ending = held
    .map((row) => {
      const learned = fit.heldRunMsById?.get(row.id) ?? null
      const ran = now.getTime() - (row.grantedAt?.getTime() ?? now.getTime())
      return {
        row,
        remainingMs: learned === null ? 0 : Math.abs(learned - ran),
        growMib: Math.max(0, (fit.heldPeakById?.get(row.id) ?? 0) - (row.rssMib ?? 0)),
      }
    })
    .sort((a, b) => a.remainingMs - b.remainingMs)
  let released = 0
  let growing = ending.reduce((sum, h) => sum + h.growMib, 0)
  for (let k = 0; k <= ending.length; k++) {
    const staying = ending.length - k
    const room = staying < base ? 0 : fit.headroomMib
    if (headMib + growing + room <= (fit.freeMib ?? 0) + released) return ending[k - 1]?.remainingMs ?? 0
    const gone = ending[k]
    if (!gone) break
    released += gone.row.rssMib ?? 0
    growing -= gone.growMib
  }
  return null
}

/** The row of a caller first seen: a waiter that holds nothing yet. */
export const newWaiter = (
  input: { id: string; name: string; cwd?: string | undefined; under?: string | undefined },
  now: Date,
): SlotRow => ({
  id: input.id,
  name: input.name,
  requestedAt: now,
  seenAt: now,
  slot: null,
  leasedUntil: null,
  grantedAt: null,
  runMs: null,
  rssMib: null,
  peakRssMib: null,
  why: null,
  cwd: input.cwd ?? null,
  passedAt: null,
  passedBy: null,
  whyKind: null,
  waitSplit: {},
  host: null,
  under: input.under ?? null,
})

/** The row of a live caller seen again: a holder's lease is renewed, a waiter's time since its last call is counted. */
export function seenAgain(
  row: SlotRow,
  input: { rssMib?: number | undefined; peakRssMib?: number | undefined },
  now: Date,
): SlotRow {
  // A waiter's time since its last call was spent under the reason that call gave it.
  const waitSplit = { ...row.waitSplit }
  if (row.slot === null && row.whyKind !== null) {
    const spent = Math.min(Math.max(0, now.getTime() - row.seenAt.getTime()), WAITER_TTL_MS)
    waitSplit[row.whyKind] = (waitSplit[row.whyKind] ?? 0) + spent
  }
  return {
    ...row,
    waitSplit,
    seenAt: now,
    leasedUntil: row.slot === null ? null : new Date(now.getTime() + SLOT_LEASE_MS),
    rssMib: input.rssMib ?? row.rssMib,
    peakRssMib: input.peakRssMib === undefined ? row.peakRssMib : Math.max(input.peakRssMib, row.peakRssMib ?? 0),
  }
}

/**
 * One call of a caller, which is a request for a slot and a renewal of the one it has: the first call makes it a
 * waiter; a call from a waiter first in line, with a slot free, gives it that slot; a call from a holder renews the
 * lease. Slots go to waiters in the line's order (`lineOrder`). Rows past their lease (holders) or their poll window (waiters)
 * are removed first, so an expired lease frees its slot without anything else having to notice.
 */
export function touchSlots(
  rows: readonly SlotRow[],
  input: {
    id: string
    name: string
    slots: number
    runMs: number
    fit: SlotFit
    cwd?: string | undefined
    rssMib?: number | undefined
    peakRssMib?: number | undefined
    /** the caller's command is running under this slot: a lapsed lease is taken back whatever the fit says */
    holding?: boolean | undefined
    /** the caller is believed to be the merge window's step (`windowStepOf`): first in line, no load gate */
    window?: boolean | undefined
    /** the caller's step is learned to be short (`isShortStep`) */
    short?: boolean | undefined
    /** the caller's step may leave the mini and waits for a step host: no place here, and no place in the line */
    awaitsHost?: boolean | undefined
    /** the row of the slot run whose command made this call (`SlotRow.under`) */
    under?: string | undefined
    /** the rows on step hosts: in no line here, but a call that runs there may stand under a holder here */
    away?: readonly SlotRow[] | undefined
    /** a serving step host could run the caller's step; absent: as the row has it */
    mayLeave?: boolean | undefined
    /** the most steps a serving step host could run that the mini runs at once (`FACTORY_SLOTS_MAX`); absent: no limit */
    slotsMax?: number | undefined
    /** how long a waiter may be passed before its memory is reserved for it */
    passAfterMs?: number | undefined
  },
  now: Date,
): { rows: SlotRow[]; view: SlotView; waited?: Waited } {
  const leaseEnd = new Date(now.getTime() + SLOT_LEASE_MS)
  const kept = rows.filter((row) =>
    row.slot === null
      ? row.seenAt.getTime() >= now.getTime() - WAITER_TTL_MS
      : (row.leasedUntil?.getTime() ?? 0) >= now.getTime(),
  )
  const existing = kept.find((row) => row.id === input.id)
  const found: SlotRow = existing ? seenAgain(existing, input, now) : newWaiter(input, now)
  const split = found.waitSplit
  // a holder keeps what it was granted with; a waiter is judged at each call, for the window may be given back meanwhile
  const judged = found.slot === null ? { ...found, window: input.window === true } : found
  const mine: SlotRow = { ...judged, mayLeave: input.mayLeave ?? judged.mayLeave }
  const others = kept.filter((row) => row.id !== input.id)
  const view = (row: SlotRow, ahead: number, why: string | null = null): SlotView => ({
    id: row.id,
    name: row.name,
    granted: row.slot !== null,
    slot: row.slot,
    leaseMs: SLOT_LEASE_MS,
    ahead,
    runMs: row.runMs ?? input.runMs,
    why,
    host: 'mini',
  })
  if (mine.slot !== null) return { rows: [...others, mine], view: view(mine, 0) }

  const taken = new Set(others.flatMap((row) => (row.slot === null ? [] : [row.slot])))
  // A command already running uses the machine whether or not the lease lapsed (the server was out of reach, the host
  // stalled): it gets a slot back at once, past the limit if need be, so the budget keeps counting it.
  if (input.holding) {
    const free = Array.from({ length: taken.size + 1 }, (_, i) => i + 1).find((n) => !taken.has(n)) ?? taken.size + 1
    const reclaimed: SlotRow = {
      ...mine,
      short: input.short === true && shortPlaceFree(others),
      slot: free,
      leasedUntil: leaseEnd,
      grantedAt: now,
      runMs: input.runMs,
      why: null,
      whyKind: null,
    }
    return { rows: [...others, reclaimed], view: view(reclaimed, 0) }
  }
  // A short step stands behind no line, waits for no slot and passes the load gate: it ends before any of them would let
  // it in. Memory and swap hold it as any step, and it marks no waiter as passed.
  const { peakMib, freeMib, growthMib, headroomMib } = input.fit
  const fitsNow = peakMib === null || freeMib === null || peakMib + growthMib <= freeMib - headroomMib
  if (input.short && shortPlaceFree(others) && fitsNow && !input.fit.swapGrowing) {
    const free = Array.from({ length: taken.size + 1 }, (_, i) => i + 1).find((n) => !taken.has(n)) ?? taken.size + 1
    const granted: SlotRow = {
      ...mine,
      short: true,
      slot: free,
      leasedUntil: leaseEnd,
      grantedAt: now,
      runMs: input.runMs,
      why: null,
      whyKind: null,
    }
    const ms = Object.values(split).reduce((sum, v) => sum + v, 0)
    return { rows: [...others, granted], view: view(granted, 0), ...(existing ? { waited: { ms, split } } : {}) }
  }
  if (input.awaitsHost)
    return {
      rows: [...others, { ...mine, why: HOST_WAIT_WHY, whyKind: 'host' }],
      view: { ...view(mine, 0, HOST_WAIT_WHY), kind: 'host' },
    }
  // a step that waits for a step host holds no place, so the steps only the mini can run come first
  const queued = others.filter((row) => row.slot === null && row.whyKind !== 'host')
  const line = lineOrder([...queued, mine], input.fit.runMsById)
  // a caller that stands on a call of its own command takes no place; it goes on without asking when that call ends
  const yielded = yieldedIds([...others, mine, ...(input.away ?? [])], now)
  const takesNone = (row: SlotRow): boolean => row.short === true || yielded.has(row.id)
  const leaving = others.filter((row) => row.slot !== null && row.mayLeave === true && !takesNone(row)).length
  const overLimit = (row: SlotRow): boolean =>
    row.mayLeave === true && input.slotsMax !== undefined && leaving >= input.slotsMax
  const ahead = line.findIndex((row) => row.id === input.id)
  const passAfterMs = input.passAfterMs ?? DEFAULT_PASS_AFTER_MS
  const passedNote = (row: SlotRow): string =>
    row.passedAt === null
      ? ''
      : ` (passed by "${row.passedBy ?? '?'}" since ${Math.floor((now.getTime() - row.passedAt.getTime()) / 60_000)} min; after ${Math.round(passAfterMs / 60_000)} min its memory is reserved and only a step that ends before its start passes it)`
  const held = others.filter((row) => row.slot !== null)
  const groups = new Map<string, number>()
  for (const row of held) {
    const group = exclusiveStepOf(row.name)
    if (group !== null) groups.set(group, (groups.get(group) ?? 0) + 1)
  }
  // a short or yielded holder takes no place from another step: its memory counts, its place does not
  const placeless = held.filter(takesNone).length
  const takenNow: Taken = {
    count: taken.size - placeless,
    running: taken.size,
    fresh: grantedWithin(held, FRESH_STEP_MS, now),
    recent: pacedWithin(held, TRIPPED_STEP_MS, now),
    groups,
  }
  const verdict = decide(takenNow, input.slots, input.fit, {
    name: input.name,
    peakMib: input.fit.peakMib,
    peakFrom: input.fit.peakFrom ?? 'learned',
    cores: input.fit.stepCores ?? DEFAULT_STEP_CORES,
    window: mine.window === true,
  })
  const wait = (why: string, kind: WaitKind): { rows: SlotRow[]; view: SlotView } => ({
    rows: [...others, { ...mine, why, whyKind: kind }],
    view: { ...view(mine, ahead, why), kind },
  })
  if (overLimit(mine)) return wait(`all ${input.slotsMax} places for steps that may leave the mini are busy`, 'limit')
  if (!verdict.grant) return wait(verdict.why + passedNote(mine), verdict.kind)
  // The slot goes to the first waiter in line that fits: a waiter ahead that does not fit is passed, unless it has been
  // passed for the whole window (then its memory is reserved: the caller passes it only when it still fits beside the caller,
  // `headFitsBeside`, or the caller ends before the reserved start, `reservedStartMs`), and
  // one that fits takes the slot on its own next call. A waiter
  // whose exclusive group is held never holds the line: the line standing still frees no class.
  const passed: SlotRow[] = []
  for (const waiter of line.slice(0, ahead)) {
    // a waiter the limit holds would take no slot from the caller
    if (overLimit(waiter)) continue
    const theirs = decide(takenNow, input.slots, input.fit, {
      name: waiter.name,
      peakMib: input.fit.peakById?.get(waiter.id) ?? null,
      peakFrom: input.fit.peakFromById?.get(waiter.id) ?? 'learned',
      cores: input.fit.coresById?.get(waiter.id) ?? DEFAULT_STEP_CORES,
      window: waiter.window === true,
    })
    if (theirs.grant) return wait(`waiting for the ${ahead} ahead in line`, 'line')
    // the load holds the waiter, not a slot an ungated step would take from it: no reservation, no passing to age (NL84, NL85)
    if (theirs.kind === 'load' && (exclusiveStepOf(input.name) !== null || mine.window === true)) continue
    if (
      theirs.kind !== 'class' &&
      waiter.passedAt !== null &&
      now.getTime() - waiter.passedAt.getTime() >= passAfterMs &&
      !headFitsBeside(waiter, mine, held, input.fit, takenNow.count + 2 <= input.slots ? 0 : input.fit.headroomMib)
    ) {
      // Backfill: the reservation is the memory the head waits for; the caller fits now (its own verdict) and passes when it is
      // learned to end before that memory is free, so the head's start is not delayed. Any other reason the head waits holds.
      const reservedMs = theirs.kind === 'memory' ? reservedStartMs(waiter, held, input.fit, input.slots, now) : null
      const runMs = input.fit.stepRunMs ?? null
      if (reservedMs === null || runMs === null || runMs > reservedMs)
        return wait(
          `"${waiter.name}" ahead was passed for ${Math.round(passAfterMs / 60_000)} min and its memory is reserved${reservedMs === null ? '' : ` (free in ~${Math.ceil(reservedMs / 60_000)} min`}${reservedMs === null ? '' : runMs === null ? '; this step has no learned run' : `; this step runs ~${Math.ceil(runMs / 60_000)} min`}${reservedMs === null ? '' : ')'}: ${theirs.why}`,
          'line',
        )
    }
    passed.push(waiter)
  }
  const max = Math.max(input.slots, input.fit.max)
  const slot = Array.from({ length: max + placeless }, (_, i) => i + 1).find((n) => !taken.has(n))
  if (slot === undefined) return wait(`all ${max} slots are busy`, 'slots')
  const granted: SlotRow = {
    ...mine,
    slot,
    leasedUntil: leaseEnd,
    grantedAt: now,
    runMs: input.runMs,
    why: null,
    whyKind: null,
  }
  const passedIds = new Set(passed.map((row) => row.id))
  const rest = others.map((row) =>
    passedIds.has(row.id) ? { ...row, passedAt: row.passedAt ?? now, passedBy: row.passedBy ?? mine.name } : row,
  )
  const ms = Object.values(split).reduce((sum, v) => sum + v, 0)
  return { rows: [...rest, granted], view: view(granted, 0), ...(existing ? { waited: { ms, split } } : {}) }
}

/**
 * The line in the order slots go out: the merge windows' steps first (NL85), then by the time a waiter asked plus the
 * time its step is learned to run, so a short step passes a long one that asked a little earlier (the mean wait falls), and the passing has its own ageing: a waiter's
 * place is fixed when it asks, so a step asking later passes it only by being shorter by more than the gap, and once the
 * clock is past its place nothing new passes it. A step with no learned run takes the median of the line's learned ones
 * (none learned: the order is the order of asking).
 */
export function lineOrder(rows: readonly SlotRow[], runMsById?: ReadonlyMap<string, number | null>): SlotRow[] {
  const known = rows
    .map((row) => runMsById?.get(row.id))
    .filter((ms): ms is number => typeof ms === 'number')
    .sort((a, b) => a - b)
  const median = known.length === 0 ? 0 : (known[Math.floor((known.length - 1) / 2)] ?? 0)
  const place = (row: SlotRow): number => row.requestedAt.getTime() + (runMsById?.get(row.id) ?? median)
  return [...rows].sort(
    (a, b) =>
      Number(b.window === true) - Number(a.window === true) ||
      // the steps only the mini can run come first
      Number(a.mayLeave === true) - Number(b.mayLeave === true) ||
      place(a) - place(b) ||
      a.requestedAt.getTime() - b.requestedAt.getTime() ||
      a.id.localeCompare(b.id),
  )
}

/** The steps whose median run is how long a step takes, for the test line (`lineRefusal`): those of the last day. */
export const STEP_WINDOW_MS = 86_400_000

/**
 * The host's test line for the lead admission (`TestLine` of `admission.ts`): the live waiters and holders, and the median
 * of how long the waiters have waited so far. A waiter its exclusive group holds back waits for that group, not for a
 * slot, and is left out: a queue of Apple builds behind one is no reason to hold leads back.
 */
export function testLineOf(
  rows: readonly SlotRow[],
  now: Date,
): { waiters: number; holders: number; medianWaitMs: number } {
  const t = now.getTime()
  const mini = miniRowsOf(rows)
  const waits = mini
    .filter((row) => row.slot === null && waitsForMini(row) && row.seenAt.getTime() >= t - WAITER_TTL_MS)
    .map((row) => Math.max(0, t - row.requestedAt.getTime()))
    .sort((a, b) => a - b)
  const holders = placeHolders(rows, now).length
  const mid = waits.length === 0 ? 0 : (waits[Math.floor((waits.length - 1) / 2)] ?? 0)
  return { waiters: waits.length, holders, medianWaitMs: mid }
}

/** The live holders that take a place: not one whose command stands on a slot call of its own (`yieldedIds`). */
const placeHolders = (rows: readonly SlotRow[], now: Date): SlotRow[] => {
  // a call that runs on a step host yields the place too, so the ids are read before the mini's rows are taken
  const yielded = yieldedIds(rows, now)
  return miniRowsOf(rows).filter((row) => row.slot !== null && rowAlive(row, now) && !yielded.has(row.id))
}

/**
 * The steps holding a live slot and the callers still asking for one a further slot would serve: not the ones that wait for
 * a step host or for `FACTORY_SLOTS_MAX`. `leaving`: those of the `waiters` a step host could run.
 */
export function slotCounts(rows: readonly SlotRow[], now: Date): { holders: number; waiters: number; leaving: number } {
  const t = now.getTime()
  const mini = miniRowsOf(rows)
  const waiting = mini.filter(
    (row) =>
      row.slot === null &&
      row.whyKind !== 'host' &&
      row.whyKind !== 'limit' &&
      row.seenAt.getTime() >= t - WAITER_TTL_MS,
  )
  return {
    holders: placeHolders(rows, now).length,
    waiters: waiting.length,
    leaving: waiting.filter((row) => row.mayLeave === true).length,
  }
}

/** The callers still asking whose exclusive group is held: they wait for that group, not for a slot (`testLineOf` leaves them out too). */
export function classWaiters(rows: readonly SlotRow[], now: Date): number {
  const t = now.getTime()
  return miniRowsOf(rows).filter(
    (row) => row.slot === null && row.whyKind === 'class' && row.seenAt.getTime() >= t - WAITER_TTL_MS,
  ).length
}

/** A waiter whose exclusive group is held, or whom a step host could take, is no sign that the mini's line is long. */
const waitsForMini = (row: SlotRow): boolean => row.whyKind !== 'class' && row.mayLeave !== true

/** The rows of the mini's line: a step host's holders and the waiters pinned to it load that host, not the mini. */
const miniRowsOf = (rows: readonly SlotRow[]): SlotRow[] => rows.filter((row) => !isStepHost(row.host))

/** Gives the slot back (or leaves the line). */
export const releaseSlot = (rows: readonly SlotRow[], id: string): { rows: SlotRow[]; had: boolean } => ({
  rows: rows.filter((row) => row.id !== id),
  had: rows.some((row) => row.id === id),
})

/**
 * `test slot 1 held by "<name>" for 20 min, limit 30 min`: a held slot past half its run limit; and
 * `test slot wait "<name>": <why>` for a waiter that still asks.
 */
export function slotLines(rows: readonly SlotRow[], now: Date): string[] {
  const waits = rows
    .filter((row) => row.slot === null && row.why !== null && row.seenAt.getTime() >= now.getTime() - WAITER_TTL_MS)
    .sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime())
    .map((row) => `test slot wait "${row.name}": ${row.why}`)
  const held = rows
    .filter(
      (row) =>
        row.slot !== null &&
        row.grantedAt &&
        row.runMs !== null &&
        (row.leasedUntil?.getTime() ?? 0) >= now.getTime() &&
        now.getTime() - row.grantedAt.getTime() > row.runMs / 2,
    )
    .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
    .map(
      (row) =>
        `${isStepHost(row.host) ? `${row.host} ` : ''}test slot ${row.slot} held by "${row.name}" for ${Math.floor((now.getTime() - (row.grantedAt?.getTime() ?? 0)) / 60_000)} min, limit ${Math.round((row.runMs ?? 0) / 60_000)} min`,
    )
  return [...held, ...waits]
}

/** One grant of a test slot as the ledger keeps it (`factory.slot_holds`). */
export interface SlotHold {
  name: string
  cwd: string | null
  host: StepHost | null
  grantedAt: Date
  leasedUntil: Date
  /** never after `leasedUntil`; equal to it when the holder stopped renewing; null: not closed yet */
  releasedAt: Date | null
}

/** The most characters of the hold lines: a signal's text is bounded (20 000), and the rest of the evidence needs its share. */
const HOLD_LINES_MAX_CHARS = 8_000
const HOLDS_PER_LINE = 6

/**
 * Every step that held a test slot at any time from `from` to `to`: a heading, then the holds of one step name in one
 * directory together, each as `<grant>-<release>` in UTC, in the order of the first grant. Past `maxChars` the remaining
 * holds are counted, not listed.
 */
export function slotHoldLines(
  holds: readonly SlotHold[],
  from: Date,
  to: Date,
  maxChars: number = HOLD_LINES_MAX_CHARS,
): string[] {
  const day = to.toISOString().slice(0, 10)
  // the date is said only for a time on another day than the window's end
  const time = (at: Date): string => {
    const text = at.toISOString()
    return text.startsWith(day) ? text.slice(11, 19) : `${text.slice(0, 19)}Z`
  }
  const groups = new Map<string, string[]>()
  let count = 0
  for (const hold of [...holds].sort((a, b) => a.grantedAt.getTime() - b.grantedAt.getTime())) {
    const lapsed = (hold.releasedAt ?? to).getTime() >= hold.leasedUntil.getTime()
    const end = lapsed ? hold.leasedUntil : hold.releasedAt
    if (hold.grantedAt.getTime() > to.getTime() || (end !== null && end.getTime() < from.getTime())) continue
    const dir = hold.cwd?.replace(/\/+$/, '').split('/').pop()
    const label = `"${hold.name}"${dir ? ` in ${dir}` : ''}${isStepHost(hold.host) ? ` on ${hostLabel(hold.host)}` : ''}`
    const span = `${time(hold.grantedAt)}-${end === null ? 'still held' : time(end)}${lapsed ? ' (lease ended)' : ''}`
    groups.set(label, [...(groups.get(label) ?? []), span])
    count++
  }
  const lines = [
    `Test slot holds from ${from.toISOString()} to ${to.toISOString()} (grant-release, UTC): ${count === 0 ? 'none' : count}`,
  ]
  let chars = 0
  let listed = 0
  for (const [label, spans] of groups) {
    for (let i = 0; i < spans.length; i += HOLDS_PER_LINE) {
      const part = spans.slice(i, i + HOLDS_PER_LINE)
      // no `:` or `=` after the label: a scrubber would read `…oauth-gateway: 12:00:00` as a secret and its value
      const line = `held ${label} at ${part.join(', ')}`
      if (chars + line.length > maxChars)
        return [...lines, `${count - listed} more holds not listed here (factory.slot_holds has them all)`]
      lines.push(line)
      chars += line.length
      listed += part.length
    }
  }
  return lines
}

/**
 * Whether a slot is held or asked for (the waiter still polls) by a command started in `dir` or below it: the live work
 * of the lead whose worktree `dir` is.
 */
export function slotLiveIn(rows: readonly SlotRow[], dir: string, now: Date): boolean {
  const root = dir.replace(/\/+$/, '')
  return rows.some(
    (row) =>
      row.cwd !== null &&
      (row.cwd === root || row.cwd.startsWith(`${root}/`)) &&
      (row.slot === null
        ? row.seenAt.getTime() >= now.getTime() - WAITER_TTL_MS
        : (row.leasedUntil?.getTime() ?? 0) >= now.getTime()),
  )
}
