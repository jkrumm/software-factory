/**
 * What held the factory back in one hour, by a fixed rule, no model (plan row see-ground/sg-limit-hour). Pure: the hour's
 * samples of the reasons, its merge windows and its minutes at the CI cap are passed in. A change of a mark below raises
 * `RULE_VERSION`, which every stored verdict carries.
 */

import type { LimitKind, LimitParts } from '@software-factory/contract'
import type { ProjectLine } from './limit-now.ts'

const RULE_VERSION = 3
const HOUR_MS = 3_600_000
/** An hour is judged this long after it ends, so the CI runs and merge windows that reach into it are stored. */
export const JUDGE_AFTER_MS = 90 * 60_000
/** Under this many sets of samples an hour is `unknown`. */
const MIN_SETS = 6
const MEMORY_SETS = 3
const MERGE_HELD_SHARE = 0.9
const CI_MINUTES = 10

const HOST_KINDS = ['boot', 'load', 'memory', 'disk', 'tests', 'aim'] as const

/** One set of `factory.wait_samples`. */
export interface SampleSet {
  at: Date
  /** every Issue a capacity rule holds */
  total: number
  quiet: boolean
  rows: readonly { kind: string; project: string; first: number; any: number }[]
  /** the host's load was over its ceiling at this set (`factory.host_samples`); absent: no sample says so */
  loadOver?: boolean
}

export interface MergeSpan {
  project: string
  requestedAt: Date
  /** null: the land gave up before it got the window */
  acquiredAt: Date | null
  releasedAt: Date
}

export interface HourInput {
  hour: Date
  sets: readonly SampleSet[]
  windows: readonly MergeSpan[]
  ci: { minutesAtCap: number; capJobs: number; unreadRuns: number }
  lanes: readonly string[]
  /** the projects whose places the owner's cap set in the hour: their `factory.machine_changes` rows (source queue places, by him or his delegate) */
  ownCaps: readonly string[]
  /** the verdict of the hour before, whose `since` an unchanged kind keeps */
  before: { kind: LimitKind; since: Date | null } | null
}

export interface HourVerdict {
  kind: LimitKind
  figure: number
  unit: 'sets' | 'min'
  threshold: number | null
  since: Date | null
  share: number
  second: LimitKind | null
  parts: LimitParts
  ruleVersion: number
}

export interface Fit {
  kind: LimitKind
  figure: number
  unit: 'sets' | 'min'
  threshold: number | null
  share: number
  since: Date | null
}

type Interval = readonly [number, number]

const count = (set: SampleSet, kind: string, field: 'first' | 'any'): number =>
  set.rows.reduce((sum, row) => (row.kind === kind ? sum + row[field] : sum), 0)

/**
 * The Issues of a set `claim` or `lane` holds. A sample counts per kind and project, so the two are joined per project:
 * the Issues each holds first are others, and either kind's count is a floor. Never above the true number.
 */
const places = (set: SampleSet): number =>
  [...new Set(set.rows.map((row) => row.project))].reduce((sum, project) => sum + placesOfProject(set, project), 0)

/** One project's share of `places`: an Issue both `claim` and `lane` hold counts once. */
export function placesOfProject(set: SampleSet, project: string): number {
  const own = { ...set, rows: set.rows.filter((row) => row.project === project) }
  const first = count(own, 'claim', 'first') + count(own, 'lane', 'first')
  return Math.max(count(own, 'claim', 'any'), count(own, 'lane', 'any'), first)
}

/** The project whose places hold the most waiting Issues over the sets, with their count; null: no set names one. */
export function placesTop(sets: readonly SampleSet[]): { project: string; held: number } | null {
  const rows = sets.flatMap((set) => set.rows).filter((row) => row.kind === 'claim' || row.kind === 'lane')
  const [top] = [...new Set(rows.map((row) => row.project))]
    .map((project) => ({ project, held: sets.reduce((sum, set) => sum + placesOfProject(set, project), 0) }))
    .toSorted((a, b) => b.held - a.held || a.project.localeCompare(b.project))
  return top ?? null
}

/**
 * The Issues of a set that wait for room: its total less those a drain holds first. A drain is the owner's word, not a
 * limit of the factory, so a drained queue reads as nothing waiting (its count stays in the parts, `kinds.drain`).
 */
export function waitingOf(set: SampleSet): number {
  const drained = set.rows.reduce((sum, row) => (row.kind === 'drain' ? sum + row.first : sum), 0)
  return Math.max(0, set.total - drained)
}

/** "Most": more than half of the set's waiting Issues. */
const most = (held: number, set: SampleSet): boolean => held * 2 > waitingOf(set)

const union = (spans: readonly Interval[]): Interval[] => {
  const out: [number, number][] = []
  for (const [s, e] of spans.toSorted((a, b) => a[0] - b[0])) {
    const last = out.at(-1)
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

const both = (a: readonly Interval[], b: readonly Interval[]): Interval[] =>
  a.flatMap(([s, e]) =>
    b.flatMap(([from, to]): Interval[] =>
      Math.max(s, from) < Math.min(e, to) ? [[Math.max(s, from), Math.min(e, to)]] : [],
    ),
  )

/** Per project, the time of the hour its window was held while another land of it waited; the longest of them. */
function mergeHeld(input: HourInput): { project: string; ms: number; since: number } | null {
  const start = input.hour.getTime()
  const clip = (from: Date, to: Date): Interval[] => {
    const span: Interval = [Math.max(from.getTime(), start), Math.min(to.getTime(), start + HOUR_MS)]
    return span[0] < span[1] ? [span] : []
  }
  let longest: { project: string; ms: number; since: number } | null = null
  for (const project of [...new Set(input.windows.map((w) => w.project))].toSorted()) {
    const own = input.windows.filter((w) => w.project === project)
    const held = union(own.flatMap((w) => (w.acquiredAt ? clip(w.acquiredAt, w.releasedAt) : [])))
    const waited = union(own.flatMap((w) => clip(w.requestedAt, w.acquiredAt ?? w.releasedAt)))
    const spans = both(held, waited)
    const ms = spans.reduce((sum, [s, e]) => sum + e - s, 0)
    if (ms > 0 && ms > (longest?.ms ?? 0)) longest = { project, ms, since: spans[0]?.[0] ?? start }
  }
  return longest
}

/**
 * The live merge line as the windows it stands for, ending now: the holder's window is held since it took it, and its wait
 * counts from when it asked; the lands in line wait since the oldest of them asked. `mergeHeld` counts their minutes
 * beside the finished windows, once each.
 */
export function liveWindows(lines: readonly ProjectLine[], now: Date): MergeSpan[] {
  return lines.flatMap((line) => [
    ...(line.holder
      ? [
          {
            project: line.project,
            requestedAt: line.holder.askedAt ?? line.holder.since,
            acquiredAt: line.holder.since,
            releasedAt: now,
          },
        ]
      : []),
    ...(line.inLine > 0 && line.oldestAt
      ? [{ project: line.project, requestedAt: line.oldestAt, acquiredAt: null, releasedAt: now }]
      : []),
  ])
}

const medianOf = (values: readonly number[]): number => {
  const sorted = values.toSorted((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length === 0
    ? 0
    : sorted.length % 2
      ? (sorted[mid] ?? 0)
      : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

function partsOf(input: HourInput, merge: ReturnType<typeof mergeHeld>): LimitParts {
  const kinds: LimitParts['kinds'] = {}
  const projects: LimitParts['projects'] = {}
  for (const row of input.sets.flatMap((set) => set.rows)) {
    const kind = (kinds[row.kind] ??= { first: 0, any: 0 })
    kind.first += row.first
    kind.any += row.any
    if (row.first > 0 && row.kind !== 'drain') projects[row.project] = (projects[row.project] ?? 0) + row.first
  }
  // a drain is no leading kind: its Issues are the owner's word, and they are no part of the waiting either
  const leading = Object.entries(kinds)
    .filter(([kind]) => kind !== 'drain')
    .toSorted((a, b) => b[1].first - a[1].first || a[0].localeCompare(b[0]))[0]
  return {
    sets: input.sets.length,
    waiting: medianOf(input.sets.map(waitingOf)),
    kinds,
    projects,
    lanes: [...new Set(input.lanes)].toSorted(),
    leading: leading && leading[1].first > 0 ? leading[0] : null,
    merge: merge && { project: merge.project, minutes: Math.round(merge.ms / 600) / 100 },
    ci: { minutesAtCap: input.ci.minutesAtCap, cap: input.ci.capJobs, unreadRuns: input.ci.unreadRuns },
  }
}

/**
 * The kinds the sets alone say, in the rule's order: those looked at before the merge line and CI, and those after.
 * The limit of this minute (`limit-now.ts`) shares them over its own window.
 */
export function setFits(sets: readonly SampleSet[], memorySets: number): { before: Fit[]; after: Fit[] } {
  const n = sets.length
  const half = Math.ceil(n / 2)
  let found: Fit[] = []
  const bySets = (kind: LimitKind, threshold: number, holds: (set: SampleSet) => boolean): void => {
    const held = sets.filter(holds)
    if (held.length >= threshold)
      found.push({
        kind,
        figure: held.length,
        unit: 'sets',
        threshold,
        share: held.length / n,
        since: held[0]?.at ?? null,
      })
  }
  const firstMost =
    (...kinds: string[]) =>
    (set: SampleSet): boolean =>
      most(
        kinds.reduce((sum, kind) => sum + count(set, kind, 'first'), 0),
        set,
      )

  bySets('quiet', half, (set) => set.quiet)
  bySets('idle', half, (set) => waitingOf(set) === 0)
  bySets('memory', memorySets, (set) => count(set, 'memory', 'first') > 0)
  bySets('accounts', half, firstMost('window'))
  if (sets.filter(firstMost(...HOST_KINDS)).length < half) bySets('places', half, (set) => most(places(set), set))
  const before = found
  found = []
  // The lead aim steps down on load, and its refusal is then the first reason: with the load over its ceiling the
  // processor holds those Issues, not the pace of starts.
  const busy = (set: SampleSet): boolean =>
    firstMost('load', 'tests')(set) || (set.loadOver === true && firstMost('load', 'tests', 'aim')(set))
  bySets('processor', half, busy)
  bySets('ramp', half, (set) => !busy(set) && firstMost('aim', 'boot')(set))
  return { before, after: found }
}

/** Every kind that fits the hour, in the rule's order. */
function fits(input: HourInput, merge: ReturnType<typeof mergeHeld>): Fit[] {
  const { before, after } = setFits(input.sets, MEMORY_SETS)
  const found: Fit[] = [...before]
  if (merge && merge.ms > MERGE_HELD_SHARE * HOUR_MS)
    found.push({
      kind: 'merge',
      figure: Math.round(merge.ms / 600) / 100,
      unit: 'min',
      threshold: (MERGE_HELD_SHARE * HOUR_MS) / 60_000,
      share: merge.ms / HOUR_MS,
      since: new Date(merge.since),
    })
  if (input.ci.minutesAtCap >= CI_MINUTES)
    found.push({
      kind: 'ci',
      figure: input.ci.minutesAtCap,
      unit: 'min',
      threshold: CI_MINUTES,
      share: input.ci.minutesAtCap / 60,
      since: input.hour,
    })
  return [...found, ...after]
}

export function judgeHour(input: HourInput): HourVerdict {
  const merge = mergeHeld(input)
  const parts = partsOf(input, merge)
  const n = input.sets.length
  const enough = n >= MIN_SETS
  const [first, second] = enough ? fits(input, merge) : []
  const fit: Fit =
    first ??
    (enough
      ? { kind: 'other', figure: n, unit: 'sets', threshold: null, share: 1, since: input.hour }
      : { kind: 'unknown', figure: n, unit: 'sets', threshold: MIN_SETS, share: 0, since: null })
  const top = fit.kind === 'places' ? placesTop(input.sets) : null
  return {
    ...fit,
    since: input.before?.kind === fit.kind && input.before.since ? input.before.since : fit.since,
    second: second?.kind ?? null,
    parts: { ...parts, places: top && { project: top.project, ruled: input.ownCaps.includes(top.project) } },
    ruleVersion: RULE_VERSION,
  }
}

/** The stored hours: written once by the rule, corrected by hand beside it. */
export interface LimitStore {
  /** stores the rule's verdict; an hour the rule judged already is left as it is, a correction on it stays */
  storeVerdict(hour: Date, verdict: HourVerdict): Promise<void>
  /** an hour with no row gets one of kind `unknown` */
  correct(hour: Date, correction: { kind: LimitKind; why: string; by: string; at: Date }): Promise<void>
  /** takes a correction off; an hour the rule never judged is left with no row, so its pass judges it */
  uncorrect(hour: Date): Promise<void>
}
