import type { StepPlatform } from '@software-factory/contract'
import { MINI_ONLY_NEEDS, type ProjectFile, sizeMib } from '@software-factory/contract/project'

/**
 * A step host: a machine beside the mini that runs declared steps (docs/architecture.md "Steps off the mini"). The list is
 * the owner's setting (`FACTORY_STEP_HOSTS`).
 */
export interface StepHostConfig {
  /** the host's key in every row, reading and view */
  name: string
  /** the ssh target */
  target: string
  /** the docker platforms it runs steps as, the preferred (native) one first; none: its own, taken as linux/amd64 */
  platforms: readonly StepPlatform[]
  /** how many times slower than the mini it is taken to be until its own runs say */
  slowdown: number
  /** the projects whose declared steps it takes (the owner's admission); `*`: every one but a work project (`admits`) */
  projects: readonly string[]
  /** the docker endpoint on that host (its `DOCKER_HOST`); null: its default */
  docker: string | null
  /**
   * `server`: a machine that is always there (the VPS). `runner-mode`: the MacBook, whose `runner-mode status` says whether it
   * serves and how many steps it takes, and whose steps run in its colima `steps` VM (`adapters/remote/runner-mode.ts`).
   * `rented`: a rented InstaBox machine that pauses itself, asked through its provider's API (`adapters/remote/rented.ts`).
   */
  kind: StepHostKind
  /** null: it takes no lead */
  leads: HostLeads | null
}

export type StepHostKind = 'server' | 'runner-mode' | 'rented'

/** The one machine of the rented host, at its provider. */
export const RENTED_MACHINE = 'factory-steps'

/**
 * That a host also takes leads, and how many of which (`docs/plan/lh/plan.md`). `atMost` 0 is the off switch: no new lead,
 * and the link to the host stays for the ones running.
 */
export interface HostLeads {
  atMost: number
  /** the projects whose leads it takes */
  projects: readonly string[]
  /** the account ids its leads run on */
  accounts: readonly string[]
  /** the role names it takes; null: every seat */
  seats: readonly string[] | null
  /** how long the host may be silent before its leads are given up, in minutes */
  silenceMinutes: number
}

/**
 * What a host that is not always there says of itself (the MacBook's runner mode): whether it serves at all now, how many steps
 * it takes at once, and in a word why not. Absent from a reading: the host is always there and the reading alone decides.
 */
export interface RemoteOffer {
  serving: boolean
  offered: number
  /** why it serves nothing, or how many it offers: the words a refusal carries */
  why: string
  /** the host's own reason words (`mode-off`, `lid-closed`, `away`) */
  reasons?: readonly string[]
  /** it takes no step for a while by a limit of its own: the sentence a screen says for it; absent: it does not rest */
  rests?: string
  /** how many native steps (on its own macOS, beside its VM's) it takes at once; absent: none */
  native?: number
}

/**
 * The Mac's own figures, of a MacBook step host alone: the rest of its reading is its steps VM's, which does not see what
 * runs on macOS beside it.
 */
export interface MacReading {
  cores: number
  /** the 1-minute load average */
  load1: number
  /** the share of all cores busy over one second, percent */
  cpuBusyPct: number
  /** the mean of the last served busy shares, as a reading's own `cpuBusyMeanPct`; absent: not enough readings */
  cpuBusyMeanPct?: number
}

/** The native steps a serving MacBook takes at once: one while somebody is at its keyboard. */
export const NATIVE_STEPS = { idle: 2, 'in-use': 1 } as const

/**
 * Under a host's step directory: the bare repositories, copies and caches of its native steps, which no container mounts.
 * Not `native` or `native2`: shutterflow's MacBook runner owns those and sends SIGTERM to every process naming them.
 */
export const NATIVE_DIR = 'mac-native'

/** In a host's `projects`: every followed project but a work one. */
export const EVERY_OWN_PROJECT = '*'

/**
 * Whether a host's list admits a project: by its name, or by `*`, which takes every project with a committed
 * `project.yaml` of its own that does not say `work: true` (the work rule of `read/work.ts`: anything else fails closed).
 */
export function admits(
  listed: readonly string[],
  project: { name: string; source: string; project: { work?: boolean | undefined } },
): boolean {
  return (
    listed.includes(project.name) ||
    (listed.includes(EVERY_OWN_PROJECT) && project.source === 'file' && project.project.work !== true)
  )
}

/** Over this share of its docker disk a step host takes no step, and it is a health line. */
export const DISK_FULL_PCT = 92

/** Under this much free space on its own data volume a MacBook takes no step: its owner works on that disk too. */
export const MAC_DISK_MIN_FREE_BYTES = 50 * 1000 ** 3

/** Why a MacBook's own disk keeps every step away; null: it has room, is no MacBook, or the figure was not read. */
export const macDiskWhy = (reading: { macDiskFreeBytes?: number | null }): string | null => {
  const free = reading.macDiskFreeBytes
  return free == null || free >= MAC_DISK_MIN_FREE_BYTES
    ? null
    : `its own disk has ${Math.floor(free / 1000 ** 3)} GB free, under ${MAC_DISK_MIN_FREE_BYTES / 1000 ** 3} GB: it takes no step`
}

/**
 * A step host's load ceiling, per core: over it threads wait for real whatever the busy mean says, so placement sends no
 * step beside a running one (`decideRemote`), and the machine reads call the host constrained.
 */
export const STEP_LOAD_PER_CORE = 2

/** A holder granted this recently has its learned cores not yet in the host's busy mean, which lags about a minute. */
const GRANT_LAG_MS = 120_000

interface CoreHolder {
  cores: number
  grantedAt?: Date | null
  native?: boolean
}

const coresOf = (holders: readonly CoreHolder[]): number => holders.reduce((sum, holder) => sum + holder.cores, 0)

/** The holders a busy mean does not hold yet. */
const startingOf = (holders: readonly CoreHolder[], now: Date): readonly CoreHolder[] =>
  holders.filter((holder) => {
    const granted = holder.grantedAt?.getTime()
    return granted !== undefined && now.getTime() - granted < GRANT_LAG_MS
  })

/**
 * The cores the Mac under a MacBook's VM has free: its own busy share holds every settled step, native or in the VM.
 * Undefined: the host is no MacBook, or its own figures could not be read.
 */
export function macIdleCores(input: {
  reading: { mac?: MacReading | null }
  holders: readonly CoreHolder[]
  now: Date
}): number | undefined {
  const { mac } = input.reading
  if (!mac) return undefined
  const busyPct = mac.cpuBusyMeanPct ?? mac.cpuBusyPct
  return mac.cores * (1 - busyPct / 100) - coresOf(startingOf(input.holders, input.now))
}

/**
 * The cores a host has free now. Without a busy mean: the cores less the 1-minute load, as before (the load counts the
 * threads waiting for a core too, so it reads busier than the cores are). With one: the cores less their mean busy share,
 * less the learned cores of each holder granted in the last `GRANT_LAG_MS`, which the mean does not hold yet.
 *
 * A MacBook has the fewer of its VM's and its Mac's (`macIdleCores`). A native step runs beside the VM: the Mac's figure
 * holds it, so the VM's is charged with its learned cores only while the Mac's cannot be read.
 */
export function idleCores(input: {
  reading: { cores: number; load1: number; cpuBusyMeanPct?: number; mac?: MacReading | null }
  holders: readonly CoreHolder[]
  now: Date
}): number {
  const { reading, holders, now } = input
  const mac = macIdleCores(input)
  const native = mac === undefined ? coresOf(holders.filter((holder) => holder.native)) : 0
  const vm =
    reading.cpuBusyMeanPct === undefined
      ? reading.cores - reading.load1 - native
      : reading.cores * (1 - reading.cpuBusyMeanPct / 100) -
        coresOf(startingOf(holders, now).filter((holder) => !holder.native)) -
        native
  return mac === undefined ? vm : Math.min(vm, mac)
}

/** The share of a step host's docker disk that is used, percent. */
export const diskPctOf = (reading: { diskUsedBytes: number; diskSizeBytes: number }): number =>
  (reading.diskUsedBytes / reading.diskSizeBytes) * 100

/** Why a host's disk keeps every step away, as `read machines` says it; null: it has room. */
export const diskFullWhy = (reading: {
  diskUsedBytes: number
  diskSizeBytes: number
  macDiskFreeBytes?: number | null
}): string | null => {
  const pct = diskPctOf(reading)
  return pct > DISK_FULL_PCT
    ? `its docker disk is ${Math.round(pct)} % full, over ${DISK_FULL_PCT} %: it takes no step`
    : macDiskWhy(reading)
}

/** A waiter for a test slot that has not asked again within this long has given up and no longer holds up the ones behind it. */
export const WAITER_TTL_MS = 15_000

/** A minute sample of the mini older than this says nothing about it now. */
export const SAMPLE_MAX_AGE_MS = 5 * 60_000

/** A reading older than this says nothing of the host now, and an unreachable host has none newer: no step goes there. */
export const REMOTE_READING_MAX_AGE_MS = 90_000

/** The directory of the step host's bare repositories, slot copies and caches, relative to the remote user's home. */
export const STEP_ROOT = 'factory-steps'

/** The one folder the MacBook's steps VM mounts: nothing else of the MacBook is reachable from a step. */
const RUNNER_MODE_ROOT = '.factory-steps'

/** The step root of a host of this kind. */
export const stepRootOf = (kind: StepHostKind): string => (kind === 'runner-mode' ? RUNNER_MODE_ROOT : STEP_ROOT)

/** The mini's name where a row, a view or a pin names a host. */
export const MINI = 'mini'

/** The entry the two older settings make, and the host of every row written before hosts had names. */
export const LEGACY_HOST = 'vps'

/** The VPS is about 1.7 times slower per step (basalt-ui unit, 701 s against the mini's 412 s p50, 2026-11-17). */
export const DEFAULT_SLOWDOWN = 1.7

/** How long a lead host may be silent before its attempts end, unless its entry says otherwise. */
export const DEFAULT_SILENCE_MINUTES = 20

/** Names a host may not take: the mini's, and the reasons a placement on the mini is stored with. */
export const RESERVED_HOST_NAMES: readonly string[] = [MINI, 'free', 'no_room', 'not_sooner', 'held', 'stays', 'back']

/** The reasons of a placement that stayed on the mini; every other placement reason is the host the step went to. */
/** How a mini placement's `why` begins when the step first waited for a step host (`read machine-use` reads it). */
export const WAITED_FOR_HOST = 'waited for a step host'

export const MINI_PLACEMENT_REASONS: readonly string[] = ['free', 'no_room', 'not_sooner', 'held', 'stays', 'back']

/** A host as a sentence names it. */
export const hostLabel = (name: string): string => (name === LEGACY_HOST ? 'the VPS' : name)

/** Whether a stored or asked-for host is off the mini (null and `mini` are the mini). */
export const isStepHost = (host: string | null | undefined): host is string => host != null && host !== MINI

/** An Apple step (`<repo>-apple`, `<project> apple`): its simulators and signing keychain are the mini's, whatever a file says. */
export const isAppleStep = (name: string): boolean => /(^|[\s-])apple$/.test(name)

/** What a project's step entry says that bears on where it may run. */
export interface StepRule {
  needs: readonly string[]
  remote?: boolean | undefined
  /** why the repo stays on the mini (`steps.defaults` `why`), beside `remote: false` */
  why?: string | undefined
  dockerfile?: string | undefined
  /** with the need `mac`: the step may also run natively on a MacBook step host */
  native?: boolean | undefined
  minMemory?: string | undefined
  /** set by `unnamedStep`: the file does not name the step, and its `mac` and `browser` needs are taken from the other steps */
  unnamed?: boolean | undefined
  /** a typed run of several targets whose steps name different images: no one image runs it */
  mixedImages?: boolean | undefined
}

/**
 * What stands for a step the project does not name. Where the file has `steps.defaults` (`defaults`) it takes those: their
 * image, platforms and bun, and their network and git words; it is learned like a step that says nothing about `remote`, browser
 * steps beside it or not. Without them: nothing carried, nothing declared remote, and the `mac` and `browser` needs of the
 * project's other steps: it names no image of its own, the factory's has no browser, and a Linux run of a Mac project's
 * command can pass by skipping what only a Mac builds.
 */
export function unnamedStep(
  steps: Record<string, StepRule>,
  defaults?: ProjectFile['stepDefaults'],
): ProjectFile['steps'][string] & { unnamed: true } {
  if (defaults !== undefined) {
    return {
      needs: [
        ...(defaults.network === true ? (['network'] as const) : []),
        ...(defaults.git === true ? (['git'] as const) : []),
      ],
      carry: [],
      dockerfile: defaults.image,
      ...(defaults.where === undefined ? {} : { remote: false, why: defaults.why }),
      ...(defaults.platforms === undefined ? {} : { platforms: defaults.platforms }),
      ...(defaults.bun === undefined ? {} : { bun: defaults.bun }),
      unnamed: true,
    }
  }
  const needs = (['mac', 'browser'] as const).filter((need) => Object.values(steps).some((s) => s.needs.includes(need)))
  return { needs, carry: [], unnamed: true }
}

/** The targets of `<project> make <targets>` (joined by a space or a `+`); null for any other name. */
export const typedTargets = (project: string, key: string): string[] | null =>
  key.startsWith(`${project} make `)
    ? key
        .slice(`${project} make `.length)
        .split(/[+\s]+/)
        .filter((word) => word !== '')
    : null

/** The entry a label runs as: the file's own step, or one made of several. */
type DeclaredRule = ProjectFile['steps'][string] & Pick<StepRule, 'mixedImages' | 'why'> & { unnamed?: true }

/**
 * The rule of a step by its name. `<project> <step>` is the entry the file has for it, else what stands for an unnamed one.
 * `<project> make <targets>` is a command somebody typed, which the test-slot hook named: it takes the needs and any
 * `remote: false` of every entry whose make target it runs, never a `remote: true`, so a run that wrote files is noticed.
 * A run of several targets merges their needs and what they carry, and stays on the mini when they name different images.
 * A step found among the words of a typed label (`typed`, `looseStepName`) is taken the same way: never a `remote: true`.
 * A label of several words (`<project> thread tests`) takes the same from every entry its words name, and with none named
 * is an unnamed step.
 * Undefined: a name without the project's in front, which no host is asked for. Placement, the cost ledger and the capacity-loop read ask this one rule.
 */
export function stepRuleOf(
  project: string,
  steps: ProjectFile['steps'],
  key: string,
  typed = false,
  defaults?: ProjectFile['stepDefaults'],
): DeclaredRule | undefined {
  const rule = declaredRuleOf(project, steps, key, typed, defaults)
  // a step held on the mini in a repo that opts out says the repo's reason
  return rule?.remote === false && defaults?.why !== undefined ? { ...rule, why: defaults.why } : rule
}

function declaredRuleOf(
  project: string,
  steps: ProjectFile['steps'],
  key: string,
  typed = false,
  defaults?: ProjectFile['stepDefaults'],
): DeclaredRule | undefined {
  if (!key.startsWith(`${project} `)) return undefined
  const words = key.slice(project.length + 1)
  // the words as `stepNameOf` splits them
  if (!/[\s+]/.test(words)) {
    const entry = steps[words]
    if (entry === undefined) return unnamedStep(steps, defaults)
    if (!typed || entry.remote !== true) return entry
    const { remote: _, ...undeclared } = entry
    return undeclared
  }
  const targets = typedTargets(project, key)
  const entries = Object.entries(steps)
  const running = (word: string) =>
    entries.filter(([name, step]) => (step.make ?? name) === word || (targets === null && name === word))
  const rules = (targets ?? words.split(/[\s+]+/)).flatMap((word) => {
    const found = running(word).map(([, step]) => step)
    // a word of a label that names no step says nothing; a make target that no entry runs is a step of its own
    return found.length === 0 && targets !== null ? [unnamedStep(steps, defaults)] : found
  })
  // a label whose words name no step: the unnamed step whole, with the needs it takes from the others
  const [first] = rules
  if (first === undefined) return unnamedStep(steps, defaults)
  const images = new Set(rules.map((r) => r.dockerfile))
  // a line of several targets is several steps in one: it runs whole
  const { remote: _, split: __, native: ___, ...rule } = first
  // native only where every one of them that needs macOS says so: one that does not is the mini's
  const onMac = rules.filter((r) => r.needs.includes('mac'))
  const native = onMac.length > 0 && onMac.every((r) => r.native === true)
  // of the targets' stated sizes, the largest: one host runs them all
  const [largest] = rules.flatMap((r) => r.minMemory ?? []).sort((a, b) => (sizeMib(b) ?? 0) - (sizeMib(a) ?? 0))
  return {
    ...rule,
    needs: [...new Set(rules.flatMap((r) => r.needs))],
    carry: [...new Set(rules.flatMap((r) => r.carry))],
    vars: [...new Set(rules.flatMap((r) => r.vars ?? []))],
    returns: [...new Set(rules.flatMap((r) => r.returns ?? []))],
    ...(rules.some((r) => r.remote === false) ? { remote: false } : {}),
    ...(native ? { native: true } : {}),
    ...(images.size > 1 ? { mixedImages: true } : {}),
    ...(largest === undefined ? {} : { minMemory: largest }),
  }
}

/** Whether a step off the mini runs on macOS itself: it needs it and its project says it may (`native`). */
export const isNativeStep = (step: StepRule): boolean => step.native === true && step.needs.includes('mac')

/**
 * Why a step stays on the mini whatever a host offers: an Apple step, a need only the mini has, the project's
 * `remote: false` (a pin to the host overrides that one word), a browser with no image that has one (assumed of a step the
 * file does not name beside browser steps, unless its `steps.defaults` name an image). Null: it may try a
 * step host. Placement and the capacity-loop read ask this one rule; `hostKind` asks it of one host.
 */
export function stayReason(input: {
  key: string
  kind: string
  step: StepRule
  pinnedHere: boolean
  hostKind?: StepHostKind | undefined
  /** the caller's command runs a browser test, whatever the step's needs say */
  browser?: boolean | undefined
}): string | null {
  const { key, kind, step, hostKind } = input
  if (isAppleStep(key)) return 'an apple step runs on the mini only'
  const native = isNativeStep(step)
  const held = step.needs.filter(
    (need) => (MINI_ONLY_NEEDS as readonly string[]).includes(need) && !(native && need === 'mac'),
  )
  if (held.length > 0) return `the step "${kind}" needs ${held.join(', ')}, which only the mini has`
  if (step.remote === false && !input.pinnedHere)
    return step.why === undefined
      ? `the step "${kind}" is declared remote: false`
      : `the step "${kind}" stays on the mini: ${step.why}`
  // a pin too: the factory's image and a native step's empty home hold no browser, so the run could only be red there
  if (input.browser === true && step.dockerfile === undefined)
    return `the command runs a browser test and the step "${kind}" names no dockerfile that has a browser`
  if (native)
    return hostKind === undefined || hostKind === 'runner-mode'
      ? null
      : `the step "${kind}" runs natively off the mini, which only a MacBook does`
  if (step.mixedImages) return `the targets "${kind}" belong to steps with different images`
  if (step.unnamed && step.needs.includes('browser'))
    return `the step "${kind}" is not named in project.yaml steps, whose other steps need a browser`
  if (step.needs.includes('browser') && step.dockerfile === undefined)
    return `the step "${kind}" needs a browser and names no dockerfile that has one`
  return null
}
