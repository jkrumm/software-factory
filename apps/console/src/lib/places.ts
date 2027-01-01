import type { Place, PlacesModel } from '@software-factory/contract'
import { format } from './format.ts'
import { capital } from './limit-room.ts'
import type { Load } from './now.ts'
import { timeWords } from './sealed.ts'

// The Machines room's words and figures as pure functions over `GET /v1/places`; the header's status reads the same.

/** A meter ends a quarter past the limit, so the limit is a tick on the track and what is over it shows. */
export const METER_END = 1.25

export const whole = (n: number): string => format.number(n, { maximumFractionDigits: 0 })
const percent = (share: number): string => `${whole(Math.round(share * 100))} %`
export const one = (n: number): string => format.number(n, { maximumFractionDigits: 1 })
const plural = (n: number, word: string): string => `${whole(n)} ${word}${n === 1 ? '' : 's'}`

/** How long a step has run or waited: "under 1 min", "4 min", "3 h". */
export const ageWords = (ms: number): string =>
  ms < 60_000
    ? 'under 1 min'
    : ms < 2 * 3_600_000
      ? `${whole(Math.floor(ms / 60_000))} min`
      : `${whole(Math.floor(ms / 3_600_000))} h`

const UNIT: Record<Place['unit'], string> = { load: 'load', jobs: 'jobs', reads: 'reads this hour' }

export interface PlaceLoad extends Load {
  /** the share as the machine's room draws it: the same words in the room and in the status */
  full: boolean
}

function placeLoad(place: Place, now: number): PlaceLoad {
  const base = { key: place.key, name: place.name, full: place.state === 'full' }
  if (place.silent)
    return {
      ...base,
      share: null,
      words: place.since === null ? 'never heard' : `away since ${timeWords(place.since, now)}`,
    }
  if (place.state === 'off') return { ...base, share: null, words: place.resting ? 'resting' : 'off' }
  const { used, limit } = place
  if (used === null || limit === null || limit <= 0)
    return { ...base, share: null, words: place.key === 'github-reads' ? 'not read this hour' : 'not counted' }
  const share = used / limit
  return { ...base, share, words: share > 1 ? `${percent(share)}, over` : percent(share) }
}

/** The mini, the MacBook, then the others by name: a machine keeps its place, whatever it reads. */
export const machinesInOrder = (model: PlacesModel): Place[] => {
  const rank = (p: Place) => (p.key === 'mini' ? 0 : p.name === 'MacBook' ? 1 : 2)
  return model.places
    .filter((p) => p.kind === 'machine')
    .toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

export interface HourPoint {
  /** the address's `at`: the hour's start */
  key: string
  at: Date
  /** percent of the limit; null: not read */
  pct: number | null
}

const PRODUCT_LINES = 12

export interface LanePoint {
  at: Date
  checks: number | null
  agents: number | null
  /** the products whose checks ran, a line each for the hover; past `PRODUCT_LINES` the last line counts the rest */
  products: string[]
}

export interface RunLine {
  key: string
  words: string
  since: string
  /** the change it checks, as its number; null: none is named */
  issue: number | null
}

export interface PlaceBlock {
  key: string
  name: string
  load: PlaceLoad
  state: Place['state']
  /** "Full", "Has room", "Takes no work", "Not read"; null while it rests: the figure says that */
  stateWords: string | null
  reason: string | null
  /** "27.6 of 36 load", "of 40 jobs at once" */
  usage: string
  memory: string | null
  atLimit: string
  /** the hours nobody read, under `atLimit`; undefined: all were read */
  atLimitWords: string | undefined
  points: HourPoint[]
  /** the top of the chart, percent */
  top: number
  /** the checks and agents under the load bars; empty: an older server or a GitHub column */
  lane: LanePoint[]
  /** the top of their axis */
  laneTop: number
  running: RunLine[]
  waiting: RunLine[]
  /** why the waiting work stands there, from the record */
  waitingWhy: string | null
  runningMore: string | null
  waitingMore: string | null
}

const STATE_WORDS: Record<Place['state'], string> = {
  full: 'Full',
  room: 'Has room',
  off: 'Takes no work',
  unread: 'Not counted',
}
/** How many steps of a list a block names before the rest is a count. */
const LISTED = 2

function linesOf(runs: Place['running'], work: number, now: number) {
  const lines = runs.slice(0, LISTED).map((run, i) => ({
    key: `${i} ${run.product} ${run.step}`,
    words: `${run.product} · ${run.step}`,
    since: run.since === null ? '' : ageWords(now - Date.parse(run.since)),
    issue: run.issue,
  }))
  const rest = runs.length - lines.length
  const more = [rest > 0 ? `${whole(rest)} more` : null, work > 0 ? plural(work, 'work step') : null].filter(
    (words) => words !== null,
  )
  return { lines, more: more.length === 0 ? null : more.join(', ') }
}

function usageOf(place: Place): string {
  const { used, limit, unit } = place
  // a place that takes no work says so in its figure and its mark
  if (limit === null) return place.state === 'off' ? '' : 'not read'
  if (used === null) return `of ${whole(limit)} ${unit === 'jobs' ? 'jobs at once' : UNIT[unit]}`
  return `${unit === 'load' ? one(used) : whole(used)} of ${whole(limit)} ${UNIT[unit]}`
}

export function placeBlock(place: Place, now: number): PlaceBlock {
  const running = linesOf(place.running, place.workRunning, now)
  const waiting = linesOf(place.waiting, place.workWaiting, now)
  const points = place.hours.map((hour) => ({
    key: `${hour.at.slice(0, 16)}Z`,
    at: new Date(hour.at),
    pct: hour.share === null ? null : Math.round(hour.share * 100),
  }))
  const unread = points.filter((p) => p.pct === null).length
  const load = placeLoad(place, now)
  return {
    key: place.key,
    name: place.name.charAt(0).toUpperCase() + place.name.slice(1),
    // the figure of a silent machine is the word; since when stands beside it
    load: place.since === null ? load : { ...load, words: 'away' },
    state: place.state,
    stateWords: place.silent ? 'Does not answer' : place.resting ? null : STATE_WORDS[place.state],
    // the words of a silent machine already say since when
    reason:
      place.silent && place.since !== null
        ? null
        : place.resting && place.reason !== null
          ? capital(place.reason)
          : place.reason,
    usage:
      place.since === null
        ? place.silent
          ? ''
          : usageOf(place)
        : `for ${ageWords(now - Date.parse(place.since))}, since ${timeWords(place.since, now)}`,
    memory:
      place.memoryUsedPct === null
        ? null
        : `memory ${whole(place.memoryUsedPct)} %${place.memoryPressure === null || place.memoryPressure === 'normal' ? '' : `, pressure ${place.memoryPressure}`}`,
    atLimit:
      place.minutesAtLimit === null
        ? '–'
        : place.minutesAtLimit < 120
          ? `${whole(place.minutesAtLimit)} min`
          : `${whole(Math.round(place.minutesAtLimit / 60))} h`,
    atLimitWords:
      place.minutesAtLimit === null ? 'hours not read' : unread === 0 ? undefined : `${whole(unread)} h not read`,
    points,
    top: Math.max(125, ...points.map((p) => p.pct ?? 0)),
    lane: (place.lane ?? []).map((point) => ({
      at: new Date(point.at),
      checks: point.checks,
      agents: point.agents,
      products:
        point.products.length <= PRODUCT_LINES
          ? point.products
          : [...point.products.slice(0, PRODUCT_LINES - 1), `and ${point.products.length - PRODUCT_LINES + 1} more`],
    })),
    laneTop: Math.max(
      1,
      ...(place.lane ?? []).map((point) => Math.ceil(Math.max(point.checks ?? 0, point.agents ?? 0))),
    ),
    running: running.lines,
    runningMore: running.more,
    waiting: waiting.lines,
    waitingWhy: place.waitingWhy,
    waitingMore: waiting.more,
  }
}

export interface PlacesView {
  /** in the order of `machinesInOrder` */
  machines: PlaceBlock[]
  /** one line on GitHub, and a column for what of it is over 80 % */
  github: { line: string; over: PlaceBlock[] }
}

const GITHUB_COLUMN_ABOVE = 0.8

/** The limit is our setting, not GitHub's answer: a peak above it says the setting is low. */
const testsWords = (peak: number, limit: number): string =>
  peak > limit
    ? `our limit of ${whole(limit)} looks too low: ${whole(peak)} jobs at once in 24 h`
    : `tests peak ${whole(peak)} of ${whole(limit)} in 24 h`

function githubView(places: readonly Place[], now: number): PlacesView['github'] {
  const words: string[] = []
  const over: PlaceBlock[] = []
  for (const place of places) {
    if (place.kind !== 'github') continue
    const reads = place.unit === 'reads'
    const top = reads ? place.used : place.peak
    if (top === null || !place.limit) {
      words.push(reads ? 'reads not read this hour' : 'tests not counted')
      continue
    }
    if (top / place.limit > GITHUB_COLUMN_ABOVE) over.push(placeBlock(place, now))
    words.push(reads ? `${percent(top / place.limit)} of its reads this hour` : testsWords(top, place.limit))
  }
  return { line: words.toSorted((a) => (a.includes('reads') ? -1 : 1)).join(' · '), over }
}

export function placesView(model: PlacesModel, now: number): PlacesView {
  return { machines: machinesInOrder(model).map((p) => placeBlock(p, now)), github: githubView(model.places, now) }
}
