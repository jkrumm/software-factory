import { SAMPLE_MAX_AGE_MS } from '../../kernel/step-hosts.ts'

/** How many of a step's newest peaks its learned peak is taken from. */
export const LEARNED_RUNS = 8

/**
 * The p80 (nearest rank) of the newest measured peaks, newest first: a step usually peaks near it, and one inflated run
 * (a peak measured while the host thrashed) does not reserve its size for the next eight. Null when none was measured.
 */
export function learnedPeakMib(peaksNewestFirst: readonly (number | null)[]): number | null {
  const peaks = peaksNewestFirst
    .slice(0, LEARNED_RUNS)
    .filter((peak): peak is number => peak !== null)
    .sort((a, b) => a - b)
  return peaks.length === 0 ? null : (peaks[Math.ceil(peaks.length * 0.8) - 1] ?? null)
}

/** A measured run as its peak is learned: `ok` when it exited 0. */
export interface PeakRun {
  peakRssMib: number | null
  ok: boolean
}

/**
 * The peaks of the runs that measured their step, newest first. A failed run stopped early (a lint error in seconds, a
 * kill at the ceiling) and shows only a lower bound: it counts where it reached what the green runs take, or
 * `DEFAULT_PRIOR_MIB` with no green run. A step host records a kill at the ceiling as the ceiling. Issue 10161: seven early reds among eight runs sized
 * a 1.8 GiB gate at 505 MiB, and it was killed at the 2 GiB floor. */
export function measuringPeaks(runsNewestFirst: readonly PeakRun[]): (number | null)[] {
  const green = learnedPeakMib(runsNewestFirst.filter((run) => run.ok).map((run) => run.peakRssMib))
  const bound = green ?? DEFAULT_PRIOR_MIB
  return runsNewestFirst.filter((run) => run.ok || (run.peakRssMib ?? 0) >= bound).map((run) => run.peakRssMib)
}

const nearestRank = (values: readonly number[], share: number): number | null => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length === 0 ? null : (sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? null)
}

/** The cores a step is learned to take: the p80 (nearest rank) of its newest measured runs, as its peak. Null: none measured. */
export function learnedCores(runsNewestFirst: readonly { cores: number | null }[]): number | null {
  const cores = runsNewestFirst
    .slice(0, LEARNED_RUNS)
    .map((run) => run.cores)
    .filter((c): c is number => c !== null)
  const p80 = nearestRank(cores, 0.8)
  return p80 === null ? null : Math.round(p80 * 100) / 100
}

/** How long a step is learned to run: the median (nearest rank) of its newest runs. Null: none ran. */
export const learnedRunMs = (runsNewestFirst: readonly { durationMs: number }[]): number | null =>
  nearestRank(
    runsNewestFirst.slice(0, LEARNED_RUNS).map((run) => run.durationMs),
    0.5,
  )

/** The memory the running steps will still take on: what each is learned to peak at, less what it holds now. */
export function growthMib(
  holders: readonly { name: string; rssMib: number | null }[],
  learned: ReadonlyMap<string, number | null>,
): number {
  return holders.reduce((sum, h) => sum + Math.max(0, (learned.get(h.name) ?? 0) - (h.rssMib ?? 0)), 0)
}

/** A step that holds less than this once it runs is parked: its processes are shells and a lock wait, not a compiler or a test. */
const PARKED_MIB = 32
/** From this age on a small resident size says a step is parked; before, it is still starting. */
const PARKED_AFTER_MS = 60_000

/**
 * Whether a running step only waits for something outside its slot. On 22 December 2026 six wrapped `make check` and
 * `swift test` runs each held a slot at 1 MiB while they waited for the host's Apple lock; what they are learned to take
 * filled the 12 cores, so the step that held that lock waited for cores, at load 5, until a 30 minute timeout freed one.
 */
export const isParked = (holder: { grantedAt: Date | null; rssMib: number | null }, now: Date): boolean =>
  holder.rssMib !== null &&
  holder.rssMib < PARKED_MIB &&
  holder.grantedAt !== null &&
  now.getTime() - holder.grantedAt.getTime() >= PARKED_AFTER_MS

/** What one running step is held to need: its learned cores and the memory it is still to take on. */
export interface HeldStep {
  id: string
  cores: number
  growthMib: number
  parked: boolean
}

/**
 * The running steps with what each is held to need: a working one all of it, and of the parked ones only the largest, each
 * figure on its own. What parks a step is a lock most of the time, and a lock wakes one of them at a time.
 */
export function heldNeeds(steps: readonly HeldStep[]): HeldStep[] {
  const parked = steps.filter((step) => step.parked)
  const most = (of: 'cores' | 'growthMib') => parked.toSorted((a, b) => b[of] - a[of])[0]?.id
  const [cores, growth] = [most('cores'), most('growthMib')]
  return steps.map((step) =>
    step.parked
      ? { ...step, cores: step.id === cores ? step.cores : 0, growthMib: step.id === growth ? step.growthMib : 0 }
      : step,
  )
}

export { SAMPLE_MAX_AGE_MS }
const MIB_HEADROOM_FLOOR = 2048
const HEADROOM_SHARE = 0.08

/** The memory kept free for the host itself: 2 GiB, or 8 % of RAM when that is more. */
export const headroomMib = (ramMib: number | null): number =>
  Math.max(MIB_HEADROOM_FLOOR, Math.round((ramMib ?? 0) * HEADROOM_SHARE))

/**
 * The memory free by the newest host sample (not older than five minutes) and the machine's RAM; null when either is unknown.
 * The kernel's own figure (`kern.memorystatus_level`: what it counts as available before it signals pressure) is taken when the
 * sample has it; the factory's sum (anonymous pageable memory less purgeable, plus wired and compressed) is the fallback, and
 * it overstates what is in use: on 2026-11-18 it left 7.5 GiB of 32 while the kernel said 57 % free at pressure normal.
 */
export function freeMibOf(
  sample: { at: Date; memoryUsedPct: number | null; kernelFreePct?: number | null | undefined } | null,
  ramMib: number | null,
  now: Date,
): number | null {
  if (!sample || ramMib === null) return null
  if (now.getTime() - sample.at.getTime() > SAMPLE_MAX_AGE_MS) return null
  if (sample.kernelFreePct != null) return Math.round((ramMib * sample.kernelFreePct) / 100)
  if (sample.memoryUsedPct === null) return null
  return Math.round(ramMib * (1 - sample.memoryUsedPct / 100))
}

/** The peak a step with nothing learned and nothing like it in its project is sized at: about the p85 of every step peak on 2026-11-14 (p50 0.3 GiB, p80 1.7, p90 2.5). */
export const DEFAULT_PRIOR_MIB = 2048

/**
 * The name a step is learned and stored under. A caller in a linked worktree (`<repo>/.claude/worktrees/<dir>`) may name its step
 * after the worktree directory (`factory-1146-1 unit`): every lead's step would be new to the server, so the directory word is
 * replaced by the project's name (`basalt-ui unit`), the way a repo is always stored as its project name. A run the caller
 * left unnamed around `make` arrives as `make <targets>` and takes the project's name in front, so one project's targets are
 * not learned as another's. A bare name the project declares as a step (`check-fast`, or its quick run `check-fast quick`) takes
 * the project's name too, the name the declared step is stored and placed under.
 *
 * Any other label is read for one declared step: where exactly one step of the project of `cwd` is named among its words, by
 * its name or its make target (`sf unit`, `p check-fast rerun`), that is the step, whatever the other words say. Two found
 * or none: the label keeps its words behind the project's name (`bun` is `p bun`), so it is learned and placed as the
 * project's own step (`stepRuleOf`). A typed run of several make targets stays as it is. `looseStepName` says whether the
 * name differs from what its words say.
 */
export function stepNameOf(
  name: string,
  cwd: string | null | undefined,
  project: string | null | undefined,
  declared: DeclaredSteps = {},
): string {
  if (!cwd || !project) return name
  const exact = exactStepName(name, cwd, project, declared)
  const quick = name.endsWith(QUICK) ? QUICK : ''
  const bare = name.slice(0, name.length - quick.length)
  const known = (step: string): boolean => Object.hasOwn(declared, step)
  if (exact.startsWith(`${project} `) && known(exact.slice(project.length + 1, exact.length - quick.length)))
    return exact
  const words = bare.split(/[\s+]+/)
  const make = words.indexOf('make')
  // several typed make targets are no one step, whatever step one of them names
  const several = make !== -1 && words.length - make > 2 && bare.includes('+')
  const found = several
    ? []
    : Object.entries(declared).filter(([step, entry]) => words.includes(step) || words.includes(entry.make ?? step))
  const [only, ...others] = found
  if (only !== undefined && others.length === 0) return `${project} ${only[0]}${quick}`
  // a label of no declared step is the project's unnamed step under its own words, so a step host can try it
  return exact === project || exact.startsWith(`${project} `) ? exact : `${project} ${exact}`
}

/**
 * Whether `stepNameOf` found the step among the label's words. Such a run is one somebody typed: it takes the step's needs
 * and its `remote: false`, never a `remote: true` (`stepRuleOf`).
 */
export const looseStepName = (
  name: string,
  cwd: string | null | undefined,
  project: string | null | undefined,
  declared: DeclaredSteps = {},
): boolean =>
  !!cwd && !!project && stepNameOf(name, cwd, project, declared) !== exactStepName(name, cwd, project, declared)

/**
 * The name a `make <target>` call takes as the declared step of that target, in full (`remote`, `returns`, `vars` and its
 * ledger): the step the label names when that step's make target is the one called, or, where the label names none, the one
 * declared step with it. Every assigned variable is one the step names. A label naming a declared step that runs another
 * target, with no declared step running this one, names the call by its own target (`<project> make <target>`), so that
 * step's name and rule never stand for it. Undefined: the call is judged by its label alone.
 */
export function declaredMakeStep(
  name: string,
  cwd: string | null | undefined,
  project: string | null | undefined,
  declared: Readonly<Record<string, { make?: string | undefined; vars?: readonly string[] | undefined }>>,
  make: { target: string; vars: readonly string[] } | undefined,
): string | undefined {
  if (!make || !cwd || !project) return undefined
  const quick = name.endsWith(QUICK) ? QUICK : ''
  const read = stepNameOf(name, cwd, project, declared)
  const labelled = read.startsWith(`${project} `) ? read.slice(project.length + 1, read.length - quick.length) : ''
  const runs = (step: string): boolean => (declared[step]?.make ?? step) === make.target
  const matching = Object.hasOwn(declared, labelled) && runs(labelled) ? [labelled] : Object.keys(declared).filter(runs)
  const [step, ...others] = matching
  if (step !== undefined && others.length === 0) {
    const named = declared[step]?.vars ?? []
    if (make.vars.every((variable) => named.includes(variable))) return `${project} ${step}${quick}`
  }
  const labelsOtherStep = Object.hasOwn(declared, labelled) && !runs(labelled)
  return labelsOtherStep ? `${project} make ${make.target}${quick}` : undefined
}

/** A project's declared steps as far as a name needs them. */
type DeclaredSteps = Readonly<Record<string, { make?: string | undefined }>>

const QUICK = ' quick'

/** The name as its own words say it, before any step is looked for among them. */
function exactStepName(name: string, cwd: string, project: string, declared: DeclaredSteps): string {
  if (name.startsWith('make ')) return `${project} ${name}`
  const bare = name.endsWith(QUICK) ? name.slice(0, -QUICK.length) : name
  if (!bare.includes(' ') && Object.hasOwn(declared, bare)) return `${project} ${name}`
  const space = name.indexOf(' ')
  const first = space === -1 ? name : name.slice(0, space)
  const parts = cwd.split('/')
  const at = parts.lastIndexOf('worktrees')
  if (at === -1 || parts[at + 1] !== first) return name
  return `${project}${space === -1 ? '' : name.slice(space)}`
}

/** The names the test-slot hook gives a run by the directory it executes in, make's `-C` included. */
const DIRECTORY_STEP = /^(\S+) (?:make \S+|static)(?: quick)?$/

/**
 * The project a step's own name names: `dotfiles make check` run with `make -C` from another checkout is dotfiles' step,
 * though the caller's directory is where its session stands. Undefined for any other shape (`paper tests` in another repo
 * is that repo's own step), for a directory of that name inside the caller's own project (`held`) or that project's own
 * name, and for a name two projects share.
 */
export function namedProjectOf<P extends { repo: string }>(
  projects: readonly P[],
  name: string,
  cwd: string | null | undefined,
  held: P | undefined,
): P | undefined {
  const named = DIRECTORY_STEP.exec(name)?.[1]
  if (named === undefined) return undefined
  const directoryOf = (project: P): string | undefined => project.repo.split('/').at(-1)
  if (held && (directoryOf(held) === named || cwd?.slice(held.repo.length).split('/').includes(named))) return undefined
  const [only, ...others] = projects.filter((project) => directoryOf(project) === named)
  return others.length === 0 ? only : undefined
}

/** The last word of a step's name: what it runs (`unit`, `make check-fast`'s `check-fast`). */
export const stepKindOf = (name: string): string => name.slice(name.lastIndexOf(' ') + 1)

/**
 * The size an unknown step is given, as the largest learned peak of a step with the same last word in its project, else the
 * project's largest learned peak, else `DEFAULT_PRIOR_MIB`.
 */
export function stepPrior(
  name: string,
  projectPeaks: ReadonlyMap<string, number | null>,
): { mib: number; from: 'kind' | 'project' | 'default' } {
  const kind = stepKindOf(name)
  const known = [...projectPeaks].flatMap(([step, peak]) => (peak === null ? [] : [{ step, peak }]))
  const sameKind = known.filter((k) => stepKindOf(k.step) === kind)
  if (sameKind.length > 0) return { mib: Math.max(...sameKind.map((k) => k.peak)), from: 'kind' }
  if (known.length > 0) return { mib: Math.max(...known.map((k) => k.peak)), from: 'project' }
  return { mib: DEFAULT_PRIOR_MIB, from: 'default' }
}
