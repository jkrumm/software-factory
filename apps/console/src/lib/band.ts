import { LIMIT_KINDS, type LimitHourView, type LimitKind, limitName, limitNowWords } from '@software-factory/contract'
import type tokens from '../basalt.tokens.ts'
import { format } from './format.ts'

// What held each bucket of the clock back, from the hours of `GET /v1/limits`, as pure functions.

const HOUR_MS = 3_600_000

/** A band's state: a kind of limit, or no verdict. */
export const BAND_STATES = [
  'quiet',
  'idle',
  'memory',
  'accounts',
  'places',
  'ruled',
  'merge',
  'ci',
  'processor',
  'ramp',
  'other',
  'none',
] as const
export type BandState = (typeof BAND_STATES)[number]

/** The words inside a stretch, the short one where the long one does not fit. */
export const BAND_LABELS: Record<Exclude<BandState, 'none'>, { label: string; short: string }> = {
  quiet: { label: 'quiet hours', short: 'quiet' },
  idle: { label: 'nothing to do', short: 'idle' },
  memory: { label: 'mini memory', short: 'memory' },
  accounts: { label: 'accounts', short: 'accts' },
  places: { label: 'places', short: 'places' },
  ruled: { label: 'your rule', short: 'your rule' },
  merge: { label: 'merge line', short: 'merge' },
  ci: { label: 'CI runners', short: 'CI' },
  processor: { label: 'mini', short: 'mini' },
  ramp: { label: 'start pace', short: 'pace' },
  other: { label: 'several', short: 'mix' },
}

/** Each state's hue in `series.limit`: the band under the clock and the limit's room draw the same. */
export const LIMIT_HUES: Record<Exclude<BandState, 'none'>, keyof typeof tokens.series.limit> = {
  quiet: 'rest',
  idle: 'rest',
  memory: 'memory',
  accounts: 'accounts',
  places: 'places',
  ruled: 'places',
  merge: 'merge',
  ci: 'ci',
  processor: 'mini',
  ramp: 'pace',
  other: 'rest',
}

/** Why an hour has no verdict. */
export type Absent = 'not judged yet' | 'unknown' | 'no record'

export interface HourCell {
  hour: string
  state: BandState
  absent: Absent | null
  view: LimitHourView | null
}

const stateOfKind = (kind: LimitKind): BandState => (kind === 'unknown' ? 'none' : kind)

/** The verdict that counts: a correction over the rule's. */
export const effectiveKind = (view: LimitHourView): LimitKind | null => view.corrected?.kind ?? view.kind

const judgedAt = (view: LimitHourView): boolean => view.judged || view.corrected !== null

/** The hours by their start, and the first one that has a verdict; null: none has, and there is no band. */
function bandHours(limits: readonly LimitHourView[]): { hours: Map<number, LimitHourView>; first: number } | null {
  const judged = limits.filter(judgedAt).map((view) => Date.parse(view.hour))
  if (judged.length === 0) return null
  return { hours: new Map(limits.map((view) => [Date.parse(view.hour), view])), first: Math.min(...judged) }
}

/** The owner's cap, set by him or his delegate, held the places of the hour: the rule's own verdict says which project. */
const ruledPlaces = (view: LimitHourView, kind: LimitKind): boolean =>
  kind === 'places' && view.kind === 'places' && view.parts?.places?.ruled === true

function hourCell(at: number, record: NonNullable<ReturnType<typeof bandHours>>): HourCell {
  const view = record.hours.get(at) ?? null
  const hour = new Date(at).toISOString()
  const kind = view ? effectiveKind(view) : null
  if (!view || kind === null)
    return { hour, view, state: 'none', absent: at < record.first ? 'no record' : 'not judged yet' }
  const state = ruledPlaces(view, kind) ? 'ruled' : stateOfKind(kind)
  return { hour, view, state, absent: state === 'none' ? 'unknown' : null }
}

export interface BandBucket {
  /** the key of the clock's bucket */
  key: string
  from: Date
  to: Date
  state: BandState
  /** why there is no verdict; null: there is one */
  absent: Absent | null
  /** what the tooltip says of the bucket */
  words: string
  hours: HourCell[]
}

const rank = (state: BandState): number => BAND_STATES.indexOf(state)

export const stateWords = (state: BandState, absent: Absent | null): string =>
  state === 'none' ? (absent ?? 'unknown') : BAND_LABELS[state].label

/** A correction in words: what was said instead, by whom, why, and what the rule had said. */
export function correctionWords(view: LimitHourView): string | null {
  const { corrected, kind } = view
  if (!corrected) return null
  const rule = kind === null ? 'the rule had not judged it' : `the rule said ${limitNowWords(kind)}`
  return `corrected by ${corrected.by}: ${corrected.why} (${rule})`
}

/** A bucket takes the state most of its hours have; with a tie the one with a verdict, in the rule's order. */
function bucketOf(
  key: string,
  from: Date,
  to: Date,
  record: NonNullable<ReturnType<typeof bandHours>>,
  until: number,
): BandBucket {
  const cells: HourCell[] = []
  // the running bucket is judged by the hours that have ended: the ones to come would outvote them
  for (let at = from.getTime(); at < to.getTime(); at += HOUR_MS)
    if (at === from.getTime() || at + HOUR_MS <= until) cells.push(hourCell(at, record))
  const counts = new Map<BandState, number>()
  for (const cell of cells) counts.set(cell.state, (counts.get(cell.state) ?? 0) + 1)
  const [state, held] = [...counts].toSorted((a, b) => b[1] - a[1] || rank(a[0]) - rank(b[0]))[0] ?? ['none', 0]
  const absent = state === 'none' ? (cells.find((cell) => cell.state === 'none')?.absent ?? 'unknown') : null
  const share = cells.length > 1 ? `, ${format.number(held)} of ${format.number(cells.length)} hours` : ''
  const corrections = cells.flatMap((cell) => (cell.view ? (correctionWords(cell.view) ?? []) : []))
  const words = [`${stateWords(state, absent)}${share}`, ...corrections].join('. ')
  return { key, from, to, state, absent, words, hours: cells }
}

export interface Band {
  buckets: BandBucket[]
  /** the word the pale stretches carry: theirs where they all share one */
  absentLabel: string
}

export function bandOf(
  points: readonly { key: string; from: Date; to: Date }[],
  limits: readonly LimitHourView[],
  /** when the clock was read; the hours that had not ended then are not counted */
  until: number,
): Band | null {
  const record = bandHours(limits)
  if (!record) return null
  const buckets = points.map(({ key, from, to }) => bucketOf(key, from, to, record, until))
  const words = new Set(buckets.flatMap((bucket) => bucket.absent ?? []))
  const [only] = words
  return { buckets, absentLabel: words.size === 1 && only ? only : 'not known' }
}

/** The 24 hours that end with the hour of `until`, as the bars of the card in the rail; null: no hour has a verdict yet. */
export function dayBand(limits: readonly LimitHourView[], until: number): BandBucket[] | null {
  const last = Math.floor(until / HOUR_MS) * HOUR_MS
  const hours = Array.from({ length: 24 }, (_, i) => {
    const from = last - (23 - i) * HOUR_MS
    return { key: new Date(from).toISOString(), from: new Date(from), to: new Date(from + HOUR_MS) }
  })
  return bandOf(hours, limits, until)?.buckets ?? null
}

export interface Held {
  state: Exclude<BandState, 'none'>
  hours: number
  /** its name and its hours as the legend says them */
  label: string
  words: string
}

/** The causes that held the window back with their hours, the longest first. An hour with nothing to do held nothing. */
export function heldBack({ buckets }: Band): Held[] {
  const counts = new Map<Held['state'], number>()
  for (const { state } of buckets.flatMap((bucket) => bucket.hours))
    if (state !== 'none' && state !== 'idle') counts.set(state, (counts.get(state) ?? 0) + 1)
  return [...counts]
    .map(([state, hours]) => {
      const { label } = BAND_LABELS[state]
      return { state, hours, label: label.charAt(0).toUpperCase() + label.slice(1), words: `${format.number(hours)} h` }
    })
    .toSorted((a, b) => b.hours - a.hours || rank(a.state) - rank(b.state))
}

/** The stretch that starts at a bucket: it and the neighbours after it of the same state. */
export function stretchAt(band: Band, key: string): BandBucket[] {
  const start = band.buckets.findIndex((bucket) => bucket.key === key)
  const first = band.buckets[start]
  if (!first) return []
  let end = start + 1
  while (band.buckets[end]?.state === first.state) end += 1
  return band.buckets.slice(start, end)
}

/** The states the present limit stands on: they are drawn strong, the others quiet. */
export function presentStates(kind: string | null): readonly BandState[] {
  const known = LIMIT_KINDS.find((candidate) => candidate === kind)
  if (!known || known === 'unknown') return []
  return [known]
}

/** What an hour was judged from, one line per fact. */
export function proofLines(view: LimitHourView): string[] {
  const { parts } = view
  if (!parts) return []
  const n = (value: number) => format.number(value)
  const first = Object.entries(parts.kinds)
    .filter(([, count]) => count.first > 0)
    .toSorted((a, b) => b[1].first - a[1].first)
    .slice(0, 3)
    .map(([kind, count]) => `${kind === 'claim' ? "A repo's places" : limitName(kind)} first for ${n(count.first)}`)
  return [
    `${n(parts.waiting)} in line, the median of ${n(parts.sets)} looks`,
    ...(first.length > 0 ? [first.join(', ')] : []),
    ...(parts.lanes.length > 0 ? [`lanes full: ${parts.lanes.join(', ')}`] : []),
    ...(parts.merge ? [`merge window of ${parts.merge.project} taken for ${n(parts.merge.minutes)} min`] : []),
    ...(parts.ci.minutesAtCap > 0 ? [`CI at ${n(parts.ci.cap)} jobs for ${n(parts.ci.minutesAtCap)} min`] : []),
  ]
}
