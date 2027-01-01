/**
 * The bench a step loses its place off the mini for (issue 2028). A run off the mini that was red where the mini was green
 * is a disagreement. A step's bench is derived from its ledger rows alone (facts stored, state derived): the first
 * disagreement benches it for `FIRST_BENCH_MS`, each further one within `WINDOW_MS` of the end of the last bench doubles the bench up to
 * `MAX_BENCH_MS`, and a green run off the mini after a bench (so it took the place back) halves it.
 *
 * A hold ends with what it judged: a red recorded on an older revision of the factory's step image benches the step off
 * no host and counts for no mini-only hold (issue 4854). A learned step still shows its green runs again after it.
 *
 * A red on one branch is most often that branch's own change (issue 9888): until a second branch is red of the same
 * test within a day (of anything, when this red names no test), or the red is the default branch's, it holds the step for that branch only (`scopedOf`; a host
 * red on several branches within hours holds for all, whatever failed). Only the others, the repo-wide ones, make the chain, the mini-only hold and the count of green runs.
 */
import { STEP_IMAGE_REVISION, TRUST_AGREEMENTS, whenWords } from '@software-factory/contract'

export const FIRST_BENCH_MS = 3_600_000
export const MAX_BENCH_MS = 7 * 86_400_000
/** A disagreement more than this after the previous bench ended starts again at the first bench. */
const WINDOW_MS = 7 * 86_400_000
/**
 * The ledger is read this far back: a chain that doubles to the cap spans nine disagreements, each up to a week after the
 * last bench, so a shorter read would restart a long chain at its oldest visible event and shorten the bench.
 */
export const BENCH_LOOKBACK_MS = 90 * 86_400_000

/** One ledger fact of a step: a disagreement on the mini, or a green run on the step host. */
export interface BenchEvent {
  at: Date
  kind: 'disagreed' | 'green'
  /** with `disagreed`: the factory's step image the red ran on; absent: none recorded, so no image change ends its hold */
  imageRevision?: number | undefined
  /** with `disagreed`: set by `scopedOf`: it holds its own branch only, so no chain counts it */
  branchOnly?: boolean | undefined
}

const onOldImage = (event: { imageRevision?: number | undefined }): boolean =>
  event.imageRevision !== undefined && event.imageRevision < STEP_IMAGE_REVISION

export interface BenchState {
  /** the length of the bench the newest disagreement set, after the greens since (0: none left) */
  benchMs: number
  /** when the newest disagreement happened; null: none in the ledger */
  lastDisagreementAt: Date | null
  /** when the bench ends; null: no bench at all */
  until: Date | null
  /** disagreements in a chain: each within a week of the end of the bench before */
  disagreements: number
  /** a green run off the mini after the newest bench already halved it: one halving per bench */
  eased: boolean
}

export const NO_BENCH: BenchState = {
  benchMs: 0,
  lastDisagreementAt: null,
  until: null,
  disagreements: 0,
  eased: false,
}

/** The bench a step is under at the end of `events`. A bench that has ended still stands for the next doubling. */
export function benchOf(events: readonly BenchEvent[]): BenchState {
  let state = NO_BENCH
  const ordered = events
    .filter((e) => e.kind !== 'disagreed' || (!onOldImage(e) && e.branchOnly !== true))
    .sort((a, b) => a.at.getTime() - b.at.getTime())
  for (const event of ordered) {
    if (event.kind === 'disagreed') {
      // measured from the end of the bench: a disagreement can only come after it, so the seven-day bench stays reachable
      // a bench halved away by green runs starts a new chain
      const chained =
        state.until !== null && state.benchMs > 0 && event.at.getTime() - state.until.getTime() <= WINDOW_MS
      const benchMs = chained ? Math.min(MAX_BENCH_MS, state.benchMs * 2) : FIRST_BENCH_MS
      state = {
        benchMs,
        lastDisagreementAt: event.at,
        until: new Date(event.at.getTime() + benchMs),
        disagreements: chained ? state.disagreements + 1 : 1,
        eased: false,
      }
    } else if (state.until !== null && !state.eased && event.at.getTime() >= state.until.getTime()) {
      // a green run after the bench took the place back: the next bench starts from half
      const half = state.benchMs / 2
      state = { ...state, benchMs: half < FIRST_BENCH_MS ? 0 : half, eased: true }
    }
  }
  return state
}

/** The bench now, or null when the step may go off the mini. */
export function activeBench(state: BenchState, now: Date): { until: Date; benchMs: number } | null {
  if (state.until === null || state.lastDisagreementAt === null || state.until.getTime() <= now.getTime()) return null
  return { until: state.until, benchMs: state.until.getTime() - state.lastDisagreementAt.getTime() }
}

/** A duration as the wait line says it: "1 h", "2 h", "3 d". */
export function benchWords(ms: number): string {
  if (ms >= 86_400_000 && ms % 86_400_000 === 0) return `${ms / 86_400_000} d`
  const hours = Math.round((ms / 3_600_000) * 10) / 10
  return hours >= 1 ? `${hours} h` : `${Math.round(ms / 60_000)} min`
}

/**
 * What a step the project did not declare remote has to show before it ranks with the declared ones (issue 4653): two
 * green runs off the mini since its last disagreement. Until then it is on trial: it goes off the mini only to a host
 * with nothing else running while the mini makes it wait, and never to a host a proven step waits for.
 */
const PROVEN_GREENS = 2

/** Three disagreements within a week hold a learned step on the mini for 30 days. */
export const MINI_ONLY_DISAGREEMENTS = 3
export const MINI_ONLY_WINDOW_MS = 7 * 86_400_000
const MINI_ONLY_MS = 30 * 86_400_000

/** One ledger fact of a step on any host: the host it was red on (a disagreement) or green on. */
export interface LedgerEvent {
  at: Date
  host: string
  kind: 'disagreed' | 'green'
  /** with `disagreed`: the files a green run off the mini wrote, which no host returns (it was not red) */
  wrote?: readonly string[] | undefined
  /** with `disagreed`: the line of a red that needed a network its container had not (`StepDisagreement.offline`) */
  offline?: string | undefined
  /** with `disagreed`: the failing tests the red named; absent or empty: it named none */
  tests?: readonly string[] | undefined
  /** as in `BenchEvent` */
  imageRevision?: number | undefined
  /** with `disagreed`: the branch the red ran on; absent (detached, not the step's project): it counts as repo-wide */
  branch?: string | undefined
}

const DEFAULT_BRANCHES: readonly string[] = ['master', 'main']
/**
 * How far back a disagreement on another branch makes the next one the step's own. In the week to 27 December 2026 the
 * second branch of a red the host caused came within 6.1 hours (9 of 9); the three further apart (56 to 98 hours) were a
 * test that fails now and then, and each held the step for every branch for an hour or two.
 */
const SECOND_BRANCH_MS = 86_400_000
/**
 * A host broken as a whole must still lose the step quickly, whatever fails there: this many branches red on one host
 * within `BROKEN_HOST_MS`, with no green run there since the first of them, hold it for every branch. Two is what two
 * branches' own changes do; a broken host fails every run, so a repo with many branches reaches three within hours. In
 * the three weeks to 27 December 2026 the one broken spell had no green run between its reds; the six others that reached three
 * branches had 1 to 16, and were flaky tests.
 */
const BROKEN_HOST_BRANCHES = 3
const BROKEN_HOST_MS = 6 * 3_600_000

/** A run that says why the step cannot leave: its red is the step's nature, whatever the branch. */
const atOnce = (e: LedgerEvent): boolean => (e.wrote?.length ?? 0) > 0 || e.offline !== undefined

/**
 * The ledger a project's steps are judged by. A warm box returns the files a step writes, so for a project whose steps run
 * in one, a run that wrote files off the mini holds nothing.
 */
export const ledgerFor = (events: readonly LedgerEvent[], box: boolean): LedgerEvent[] =>
  box ? events.filter((e) => !e.wrote?.length) : [...events]

/**
 * Whether `earlier` shows the failure of `e` on its own branch: they name a test in common, or `e` names none. A red
 * that names none (a lint that did not start) shows nothing about a named test: there is nearly always one in the day.
 */
const sameFailure = (e: LedgerEvent, earlier: LedgerEvent): boolean =>
  !e.tests?.length || e.tests.some((test) => earlier.tests?.includes(test))

/** `earlier` is at most `ms` before `e`, or at it. */
const within = (e: LedgerEvent, earlier: LedgerEvent, ms: number): boolean => {
  const gap = e.at.getTime() - earlier.at.getTime()
  return gap >= 0 && gap <= ms
}

/**
 * The ledger with each disagreement that holds its own branch only marked: a named branch, not the default one, of a run
 * that neither wrote files nor wanted the network, with no red of the same failure on another branch in the day before
 * it (`sameFailure`), on a host whose last runs were not red on `BROKEN_HOST_BRANCHES` branches.
 */
function scopedOf(events: readonly LedgerEvent[]): (LedgerEvent & { branchOnly: boolean })[] {
  const proofs = events.filter((e) => e.kind === 'disagreed' && e.branch !== undefined && !onOldImage(e))
  const redSinceGreen = (e: LedgerEvent): LedgerEvent[] => {
    const reds = proofs.filter((o) => o.host === e.host && within(e, o, BROKEN_HOST_MS))
    const greens = events.filter((o) => o.kind === 'green' && o.host === e.host && within(e, o, BROKEN_HOST_MS))
    return reds.filter((red) => !greens.some((green) => green.at > red.at))
  }
  const sharedOrBroken = (e: LedgerEvent): boolean =>
    proofs.some((other) => other.branch !== e.branch && within(e, other, SECOND_BRANCH_MS) && sameFailure(e, other)) ||
    new Set(redSinceGreen(e).map((o) => o.branch)).size >= BROKEN_HOST_BRANCHES
  return events.map((e) => ({
    ...e,
    branchOnly:
      e.kind === 'disagreed' &&
      e.branch !== undefined &&
      !DEFAULT_BRANCHES.includes(e.branch) &&
      !atOnce(e) &&
      !sharedOrBroken(e),
  }))
}

/**
 * The bench of one host for a run on `branch` (undefined: the caller names none, so any branch's hold counts; null:
 * the repo-wide chain alone, for a question about other runs): the
 * repo-wide chain, or the hold a branch's own red set, whichever ends later. `branch` on the answer: it is such a hold.
 */
export function hostBenchOf(
  events: readonly LedgerEvent[],
  input: { host: string; branch?: string | null | undefined; now: Date },
): BenchState & { branch?: string } {
  const here = scopedOf(events).filter((e) => e.host === input.host)
  const wide = benchOf(here)
  const own = here
    .filter((e) => e.branchOnly && !onOldImage(e) && (input.branch === undefined || e.branch === input.branch))
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0]
  if (own?.branch === undefined) return wide
  const until = new Date(own.at.getTime() + FIRST_BENCH_MS)
  if (wide.until !== null && wide.until >= until) return wide
  return {
    benchMs: FIRST_BENCH_MS,
    lastDisagreementAt: own.at,
    until,
    disagreements: 1,
    eased: false,
    branch: own.branch,
  }
}

/** Why a learned step is held on the mini; neither field: it disagreed too often. */
export interface MiniOnly {
  at: Date
  until: Date
  wrote?: readonly string[]
  offline?: string
}

/**
 * The 30 days a learned step is held on the mini after its third disagreement within a week, any host, or at once after
 * one run that says why it cannot leave: it wrote files off the mini (`wrote`: a host returns no file, so the output a
 * later step reads is not on the mini), or it was red there for want of a network (`offline`). Null when none is in the
 * ledger. A later one moves the hold on.
 */
export function miniOnlyOf(events: readonly LedgerEvent[]): MiniOnly | null {
  const disagreed = scopedOf(events).filter((e) => e.kind === 'disagreed')
  // a red of an older image holds nothing; a run that only wrote files judged no image
  const single = disagreed
    .filter((e) => atOnce(e) && !(e.offline !== undefined && onOldImage(e)))
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0]
  const red = disagreed
    .filter((e) => !atOnce(e) && !onOldImage(e) && !e.branchOnly)
    .sort((a, b) => a.at.getTime() - b.at.getTime())
  let found: MiniOnly | null = null
  for (let i = MINI_ONLY_DISAGREEMENTS - 1; i < red.length; i++) {
    const first = red[i - (MINI_ONLY_DISAGREEMENTS - 1)]
    const third = red[i]
    if (first && third && third.at.getTime() - first.at.getTime() <= MINI_ONLY_WINDOW_MS)
      found = { at: third.at, until: new Date(third.at.getTime() + MINI_ONLY_MS) }
  }
  if (single && (found === null || single.at.getTime() >= found.at.getTime()))
    return {
      at: single.at,
      until: new Date(single.at.getTime() + MINI_ONLY_MS),
      ...(single.wrote?.length ? { wrote: single.wrote } : {}),
      ...(single.offline === undefined ? {} : { offline: single.offline }),
    }
  return found
}

/** The hold as a reader is told it. */
function miniOnlyWhy(held: MiniOnly): string {
  const until = `held on the mini until ${whenWords(held.until)}`
  if (held.wrote)
    return `it wrote files off the mini (${held.wrote.slice(0, 3).join(', ')}${held.wrote.length > 3 ? ', …' : ''}), which a step host does not return; ${until} (remote: true in project.yaml overrides it)`
  if (held.offline !== undefined)
    return `it needed the network off the mini (${held.offline}), which a step host gives only with needs: [network]; ${until} (remote: true with that need in project.yaml overrides it)`
  return `it disagreed ${MINI_ONLY_DISAGREEMENTS} times within a week (red off the mini, green on it); ${until}`
}

export type StepState = 'proven' | 'trial' | 'benched' | 'mini-only'

/**
 * Where a step stands off the mini, from its ledger alone. A step the project declares remote is proven by that word
 * (its bench still holds it off a host), and so is a native one (`isNativeStep`): placement sends it untried and never
 * holds it for 30 days; a learned one is mini-only while its 30 days run, proven once it has
 * `PROVEN_GREENS` green runs off the mini since its last disagreement, else on trial. Benched: a bench of a host runs
 * (the step may still go to another). `branch`: the run's own, as in `hostBenchOf`.
 */
export function standingOf(input: {
  declared: boolean
  native?: boolean
  events: readonly LedgerEvent[]
  now: Date
  branch?: string | null | undefined
}): {
  state: StepState
  why: string
} {
  const { declared, events, now } = input
  if (!declared && !input.native) {
    const held = miniOnlyOf(events)
    if (held && held.until.getTime() > now.getTime()) return { state: 'mini-only', why: miniOnlyWhy(held) }
  }
  const hosts = [...new Set(events.map((e) => e.host))]
  const benches = hosts.flatMap((host) => {
    const held = hostBenchOf(events, { host, branch: input.branch, now })
    const active = activeBench(held, now)
    return active === null ? [] : [{ host, ...active, branch: held.branch }]
  })
  const bench = benches.sort((a, b) => b.until.getTime() - a.until.getTime())[0]
  if (bench)
    return {
      state: 'benched',
      why: `red on ${bench.host} and green on the mini; ${bench.branch === undefined ? '' : `branch ${bench.branch} is `}held off it until ${whenWords(bench.until)}`,
    }
  if (declared) return { state: 'proven', why: 'the project declares it remote: true' }
  if (input.native) return { state: 'proven', why: 'it runs natively on a MacBook, where only a bench holds it off' }
  const { greens, sinceRed } = showedOf(events)
  const since = sinceRed ? ' since its last disagreement' : ''
  return greens >= PROVEN_GREENS
    ? { state: 'proven', why: `${greens} green runs off the mini${since}` }
    : { state: 'trial', why: `${greens} of ${PROVEN_GREENS} green runs off the mini${since}` }
}

/** The green runs off the mini a learned step has shown since its last repo-wide disagreement (all when it has none). */
function showedOf(events: readonly LedgerEvent[]): { greens: number; sinceRed: boolean } {
  const lastRed = scopedOf(events)
    .filter((e) => e.kind === 'disagreed' && !e.branchOnly)
    .reduce<Date | null>((newest, e) => (newest === null || e.at > newest ? e.at : newest), null)
  return {
    greens: events.filter((e) => e.kind === 'green' && (lastRed === null || e.at > lastRed)).length,
    sinceRed: lastRed !== null,
  }
}

/** Whether a learned step has shown enough to rank with the declared ones. */
export const provenOf = (events: readonly LedgerEvent[]): boolean => showedOf(events).greens >= PROVEN_GREENS

/** How old a judged red may be to count towards the trust. */
export const TRUST_WINDOW_MS = 14 * 86_400_000
/** Every this many reds of a trusted step is still run again on the mini, so the record stays alive. */
const TRUST_CONFIRM_EVERY = 10

/** A step's judged reds on one host. */
export interface RedRecord {
  /** the newest judged reds within the window, newest first: true where the mini was red too */
  agreed: readonly boolean[]
  /** reds taken as the answer since the newest judged one */
  unconfirmed: number
}

/** Whether the next red of the step on that host is the answer: one disagreement ends it until enough new ones agree. */
export const redTrusted = ({ agreed, unconfirmed }: RedRecord): boolean =>
  agreed.length >= TRUST_AGREEMENTS &&
  agreed.slice(0, TRUST_AGREEMENTS).every(Boolean) &&
  unconfirmed < TRUST_CONFIRM_EVERY - 1
