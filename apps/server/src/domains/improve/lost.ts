import { LOST_CAUSES, type LostCause, type SpanKind } from '@software-factory/contract'
import { GITHUB_SAMPLE_EVERY_MS } from '../../kernel/github-cadence.ts'

/**
 * Which minutes of a change were for nothing (plan row `ov-ship-lost`), and where each minute of it went. Pure: the spans of
 * `GET /v1/issues/:id/spans` and the facts beside them come in, at most one cause per stretch comes out. Waiting that belongs
 * to the order of things (a queue, a line that moves) is no cause.
 */

export interface LostSpan {
  kind: SpanKind
  from: Date
  /** null while it runs */
  to: Date | null
}

/** One run of the change: a test-slot step, a CI run or a held merge window. */
export interface LostRun {
  from: Date
  to: Date
  /** the commit it ran on; null where none is stored */
  head: string | null
  /** the name a red of it has (a window's refusal step, `ci` for a CI run); null: only the head can say it is the same red */
  cause: string | null
  /** a held merge window: the one run a cause's name alone makes the same red, and whose red end its agent hears */
  window: boolean
  /** a test-slot step the agent ran: outside a land, an open turn has its result when it returns */
  step: boolean
  red: boolean
}

export interface LostFacts {
  now: Date
  runs: readonly LostRun[]
  /** the finished CI runs of the change that say something of the code (not skipped or cancelled), of every workflow */
  checks: readonly { head: string; workflow: string; at: Date; passed: boolean }[]
  /** when the hour's GitHub reads were used up: from the reading that said so to the window's reset */
  exhausted: readonly { from: Date; to: Date }[]
  /** waits of a check in line on the mini, with why its run stayed there (`step_placements.reason`) */
  waits: readonly { from: Date; to: Date; placement: string | null }[]
  /** when a step host answered that it offers slots */
  hostsFree: readonly Date[]
}

export interface Stretch {
  from: Date
  to: Date
  cause: LostCause
}

export const CAUSE_WORDS: Readonly<Record<LostCause, string>> = {
  same_red: 'the same red ran again',
  known_red: 'a known red waited for its agent',
  no_answer: 'a green CI was not read, the GitHub reads of the hour were used up',
  beside_free: 'a check stood in line on the mini while a step host had room',
}

/** The placements that say a host had room and the step was not barred from it: nothing else is a step that stood beside one. */
const COULD_LEAVE: readonly string[] = ['free', 'not_sooner']

type Range = readonly [number, number]

/** The ranges as disjoint ones, in order. */
function union(ranges: readonly Range[]): Range[] {
  const out: [number, number][] = []
  for (const [from, to] of ranges.filter(([a, b]) => b > a).toSorted((a, b) => a[0] - b[0])) {
    const last = out.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else out.push([from, to])
  }
  return out
}

const intersect = (a: readonly Range[], b: readonly Range[]): Range[] =>
  a.flatMap(([from, to]) =>
    b.flatMap(([f, t]): Range[] => (Math.min(to, t) > Math.max(from, f) ? [[Math.max(from, f), Math.min(to, t)]] : [])),
  )

const subtract = (a: readonly Range[], taken: readonly Range[]): Range[] =>
  taken.reduce<readonly Range[]>(
    (left, [f, t]) =>
      left.flatMap(([from, to]): Range[] => {
        if (t <= from || f >= to) return [[from, to]]
        return [...(f > from ? ([[from, f]] as Range[]) : []), ...(t < to ? ([[t, to]] as Range[]) : [])]
      }),
    a,
  ) as Range[]

const endOf = (span: LostSpan, now: Date): number => span.to?.getTime() ?? now.getTime()

const rangesOf = (spans: readonly LostSpan[], kinds: readonly SpanKind[], now: Date): Range[] =>
  union(spans.filter((s) => kinds.includes(s.kind)).map((s) => [s.from.getTime(), endOf(s, now)]))

/** When a turn of the agent next started after `at`; null where none did. */
function nextTurn(spans: readonly LostSpan[], at: number): number | null {
  const later = spans.flatMap((s) => (s.kind === 'agent' && s.from.getTime() > at ? [s.from.getTime()] : []))
  return later.length > 0 ? Math.min(...later) : null
}

/** The same red: the head of an earlier red, or, for a held window, a red CI both times (the one name a land refuses a red CI with is `ci`). */
const sameRed = (earlier: LostRun, run: LostRun): boolean =>
  (run.head !== null && run.head === earlier.head) || (run.window && run.cause === 'ci' && earlier.cause === 'ci')

function sameRedRanges(runs: readonly LostRun[]): Range[] {
  const reds = runs.filter((r) => r.red).toSorted((a, b) => a.to.getTime() - b.to.getTime())
  return reds
    .filter((run) => reds.some((earlier) => earlier !== run && earlier.to <= run.from && sameRed(earlier, run)))
    .map((run) => [run.from.getTime(), run.to.getTime()])
}

/**
 * From the first red of each head until its agent heard of it, where the change stood in the merge line or held the window.
 * A turn that starts hears it, and so do a window that comes back red and a new place in the line. An open turn has the result of its own step, save
 * while the change stands in a land: then, as with CI, it waits on the land and hears nothing.
 */
function knownRedRanges(spans: readonly LostSpan[], facts: LostFacts): Range[] {
  const first = new Map<string, LostRun>()
  for (const [i, run] of facts.runs.entries()) {
    if (!run.red) continue
    const key = run.head ?? `run ${i}`
    if (run.to.getTime() < (first.get(key)?.to.getTime() ?? Infinity)) first.set(key, run)
  }
  const merging = rangesOf(spans, ['merge_line', 'merge_window'], facts.now)
  const returned = facts.runs.filter((r) => r.window && r.red).map((r) => r.to.getTime())
  const inTurn = rangesOf(spans, ['agent'], facts.now)
  return [...first.values()].flatMap((run) => {
    const at = run.to.getTime()
    const within = ([from, to]: Range) => from <= at && at < to
    if (run.step && inTurn.some(within) && !merging.some(within)) return []
    // a later place in the line is an act on the red too: a land refused before the window leaves no window to hear
    const heard = [
      nextTurn(spans, at),
      ...returned.filter((to) => to >= at),
      ...spans.filter((s) => s.kind === 'merge_line' && s.from.getTime() > at).map((s) => s.from.getTime()),
    ].filter((act) => act !== null)
    return intersect([[at, heard.length > 0 ? Math.min(...heard) : facts.now.getTime()]], merging)
  })
}

/**
 * When each head went green at GitHub: the end of its last pass, where the latest run of every workflow on it passed. A quick
 * workflow passing before CI ends is so no green of its own, and one passing after a red CI makes none.
 */
function greensOf(checks: LostFacts['checks']): Date[] {
  return [...Map.groupBy(checks, (check) => check.head).values()].flatMap((runs) => {
    const latest = new Map(runs.toSorted((a, b) => a.at.getTime() - b.at.getTime()).map((run) => [run.workflow, run]))
    const own = [...latest.values()]
    return own.every((run) => run.passed) ? [new Date(Math.max(...own.map((run) => run.at.getTime())))] : []
  })
}

/**
 * From a green CI to the next act (a turn or a place in the merge line), where the reads were used up when it went green.
 * It ends with that window: reads that run out later, or an act that never came, are no time lost to them. A reading can
 * say the reads ran out up to a sample after they did, and a poll can come that long after the reset.
 */
function noAnswerRanges(spans: readonly LostSpan[], facts: LostFacts): Range[] {
  return greensOf(facts.checks).flatMap((green): Range[] => {
    const at = green.getTime()
    const out = facts.exhausted.filter((e) => e.from.getTime() - GITHUB_SAMPLE_EVERY_MS <= at && e.to.getTime() > at)
    const acts = [
      nextTurn(spans, at),
      ...spans.filter((s) => s.kind === 'merge_line' && s.from.getTime() >= at).map((s) => s.from.getTime()),
    ].filter((act) => act !== null)
    if (out.length === 0 || acts.length === 0) return []
    const end = Math.min(...acts, Math.max(...out.map((e) => e.to.getTime())) + GITHUB_SAMPLE_EVERY_MS)
    return end > at ? [[at, end]] : []
  })
}

function besideFreeRanges(facts: LostFacts): Range[] {
  return facts.waits
    .filter(
      (wait) =>
        wait.placement !== null &&
        COULD_LEAVE.includes(wait.placement) &&
        facts.hostsFree.some((at) => at >= wait.from && at <= wait.to),
    )
    .map((wait) => [wait.from.getTime(), wait.to.getTime()])
}

/** The lost stretches in order, one cause each: a stretch two causes claim goes to the earlier of `LOST_CAUSES`. */
export function lostOf(spans: readonly LostSpan[], facts: LostFacts): Stretch[] {
  const claimed: Record<LostCause, () => Range[]> = {
    same_red: () => sameRedRanges(facts.runs),
    known_red: () => knownRedRanges(spans, facts),
    no_answer: () => noAnswerRanges(spans, facts),
    beside_free: () => besideFreeRanges(facts),
  }
  let taken: Range[] = []
  const found: Stretch[] = []
  for (const cause of LOST_CAUSES) {
    const own = subtract(union(claimed[cause]()), taken)
    for (const [from, to] of own) found.push({ from: new Date(from), to: new Date(to), cause })
    taken = union([...taken, ...own])
  }
  return found.toSorted((a, b) => a.from.getTime() - b.from.getTime())
}

/** Who takes a minute two spans cover, first wins; `watch` takes none: it is after the change. */
const SPLIT_ORDER = [
  'wait_start',
  'owner',
  'merge_window',
  'merge_line',
  'ci',
  'slot_wait',
  'check',
  'review',
  'live',
  'agent',
] as const satisfies readonly SpanKind[]

/** The seconds of each kind with the spans made exclusive; a kind that took none is left out. */
export function splitOf(spans: readonly LostSpan[], now: Date): Partial<Record<SpanKind, number>> {
  const split: Partial<Record<SpanKind, number>> = {}
  let taken: Range[] = []
  for (const kind of SPLIT_ORDER) {
    const own = subtract(rangesOf(spans, [kind], now), taken)
    const ms = own.reduce((sum, [from, to]) => sum + (to - from), 0)
    if (ms > 0) split[kind] = Math.round(ms / 1000)
    taken = union([...taken, ...own])
  }
  return split
}

/** Under this many closed changes there is no usual time: one slow ship would set it. */
const USUAL_FROM = 3

const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

/** What a change of a product usually takes, from the splits of its closed ones (`factory.way_time`). */
export function usualOf(splits: readonly Partial<Record<SpanKind, number>>[]): {
  changes: number
  minutes: number | null
  kinds: Partial<Record<SpanKind, number>>
} {
  const changes = splits.length
  if (changes < USUAL_FROM) return { changes, minutes: null, kinds: {} }
  const total = (split: Partial<Record<SpanKind, number>>) => Object.values(split).reduce((sum, s) => sum + s, 0)
  const kinds: Partial<Record<SpanKind, number>> = {}
  for (const kind of SPLIT_ORDER) {
    const own = splits.map((split) => split[kind]).filter((s) => s !== undefined)
    if (own.length > 0) kinds[kind] = Math.round(median(own))
  }
  return { changes, minutes: Math.round(median(splits.map(total)) / 60), kinds }
}

/** Seconds lost per cause; a cause that lost none is left out. */
export function lostSeconds(stretches: readonly Stretch[]): Partial<Record<LostCause, number>> {
  const out: Partial<Record<LostCause, number>> = {}
  for (const s of stretches) out[s.cause] = (out[s.cause] ?? 0) + (s.to.getTime() - s.from.getTime()) / 1000
  for (const cause of LOST_CAUSES) if (out[cause] !== undefined) out[cause] = Math.round(out[cause])
  return out
}

const minutesAndSeconds = (seconds: number): string => `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`

/** The sentence for the largest cause; null where nothing was lost. */
export function lostSentence(stretches: readonly Stretch[]): string | null {
  const top = Object.entries(lostSeconds(stretches)).toSorted(([, a], [, b]) => b - a)[0]
  if (!top) return null
  const [cause, seconds] = top as [LostCause, number]
  return `${minutesAndSeconds(seconds)} were lost because ${CAUSE_WORDS[cause]}.`
}
