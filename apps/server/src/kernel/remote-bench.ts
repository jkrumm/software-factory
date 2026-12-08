/**
 * The bench a step loses its place off the mini for (issue 2028). A run off the mini that was red where the mini was green
 * is a disagreement. A step's bench is derived from its ledger rows alone (facts stored, state derived): the first
 * disagreement benches it for `FIRST_BENCH_MS`, each further one within `WINDOW_MS` of the end of the last bench doubles the bench up to
 * `MAX_BENCH_MS`, and a green run off the mini after a bench (so it took the place back) halves it.
 *
 * A hold ends with what it judged: a red recorded on an older revision of the factory's step image benches the step off
 * no host and counts for no mini-only hold (issue 4854). A learned step still shows its green runs again after it.
 */
import { STEP_IMAGE_REVISION } from '@software-factory/contract'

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
    .filter((e) => e.kind !== 'disagreed' || !onOldImage(e))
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
 * with nothing else running while the mini makes it wait, and never ahead of a proven step.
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
  /** as in `BenchEvent` */
  imageRevision?: number | undefined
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
  const disagreed = events.filter((e) => e.kind === 'disagreed')
  const atOnce = (e: LedgerEvent): boolean => (e.wrote?.length ?? 0) > 0 || e.offline !== undefined
  // a red of an older image holds nothing; a run that only wrote files judged no image
  const single = disagreed
    .filter((e) => atOnce(e) && !(e.offline !== undefined && onOldImage(e)))
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0]
  const red = disagreed.filter((e) => !atOnce(e) && !onOldImage(e)).sort((a, b) => a.at.getTime() - b.at.getTime())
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
  const until = `held on the mini until ${held.until.toISOString()}`
  if (held.wrote)
    return `it wrote files off the mini (${held.wrote.slice(0, 3).join(', ')}${held.wrote.length > 3 ? ', …' : ''}), which a step host does not return; ${until} (remote: true in project.yaml overrides it)`
  if (held.offline !== undefined)
    return `it needed the network off the mini (${held.offline}), which a step host gives only with needs: [network]; ${until} (remote: true with that need in project.yaml overrides it)`
  return `it disagreed ${MINI_ONLY_DISAGREEMENTS} times within a week (red off the mini, green on it); ${until}`
}

export type StepState = 'proven' | 'trial' | 'benched' | 'mini-only'

/**
 * Where a step stands off the mini, from its ledger alone. A step the project declares remote is proven by that word
 * (its bench still holds it off a host); a learned one is mini-only while its 30 days run, proven once it has
 * `PROVEN_GREENS` green runs off the mini since its last disagreement, else on trial. Benched: a bench of a host runs
 * (the step may still go to another).
 */
export function standingOf(input: { declared: boolean; events: readonly LedgerEvent[]; now: Date }): {
  state: StepState
  why: string
} {
  const { declared, events, now } = input
  if (!declared) {
    const held = miniOnlyOf(events)
    if (held && held.until.getTime() > now.getTime()) return { state: 'mini-only', why: miniOnlyWhy(held) }
  }
  const hosts = [...new Set(events.map((e) => e.host))]
  const benches = hosts.flatMap((host) => {
    const active = activeBench(benchOf(events.filter((e) => e.host === host)), now)
    return active === null ? [] : [{ host, ...active }]
  })
  const bench = benches.sort((a, b) => b.until.getTime() - a.until.getTime())[0]
  if (bench)
    return {
      state: 'benched',
      why: `red on ${bench.host} and green on the mini; held off it until ${bench.until.toISOString()}`,
    }
  if (declared) return { state: 'proven', why: 'the project declares it remote: true' }
  const { greens, sinceRed } = showedOf(events)
  const since = sinceRed ? ' since its last disagreement' : ''
  return greens >= PROVEN_GREENS
    ? { state: 'proven', why: `${greens} green runs off the mini${since}` }
    : { state: 'trial', why: `${greens} of ${PROVEN_GREENS} green runs off the mini${since}` }
}

/** The green runs off the mini a learned step has shown since its last disagreement (all of them when it has none). */
function showedOf(events: readonly LedgerEvent[]): { greens: number; sinceRed: boolean } {
  const lastRed = events
    .filter((e) => e.kind === 'disagreed')
    .reduce<Date | null>((newest, e) => (newest === null || e.at > newest ? e.at : newest), null)
  return {
    greens: events.filter((e) => e.kind === 'green' && (lastRed === null || e.at > lastRed)).length,
    sinceRed: lastRed !== null,
  }
}

/** Whether a learned step has shown enough to rank with the declared ones. */
export const provenOf = (events: readonly LedgerEvent[]): boolean => showedOf(events).greens >= PROVEN_GREENS
