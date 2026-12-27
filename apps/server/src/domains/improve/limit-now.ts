/**
 * What holds the factory back this minute (plan row overview/ov-now-limit): the hour's kinds and order (`limit-hour.ts`)
 * over the last 30 minutes of samples, with the live merge line in place of finished windows. `ci` is left to the hour's
 * verdict: runs are stored when they finish. Pure.
 */

import { LIMIT_NOW_STALE_MS, type LimitKind } from '@software-factory/contract'
import { placesOfProject, type SampleSet, setFits } from './limit-hour.ts'

const MINUTE_MS = 60_000
/** Another kind takes over when it fits in two looks this far apart. */
const TAKEOVER_MS = 5 * MINUTE_MS
/** A held merge window is the limit with this many lands in line, or with the oldest there this long. */
const MERGE_LINE_LANDS = 3
const MERGE_LINE_WAIT_MS = 15 * MINUTE_MS
/** The sets that find the memory held: the hour's 3 of its 12, over a window half as long. */
const MEMORY_SETS = 2
/** The stretches are kept this long. */
export const STRETCH_KEEP_MS = 90 * 86_400_000

/** A project's merge line as it stands: the call that holds the window, and the lands that wait behind it. */
export interface ProjectLine {
  project: string
  holder: { pid: number; since: Date } | null
  inLine: number
  oldestAt: Date | null
}

/** The places admission takes in a project; `ruled`: the owner's override set them. */
export interface PlaceCount {
  places: number
  ruled: boolean
}

export interface ProofLine {
  words: string
  value: number
  unit: string | null
}

export interface NowInput {
  now: Date
  /** the sets of the last `NOW_WINDOW_MS`, oldest first */
  sets: readonly SampleSet[]
  /** the newest set there is, however old; null: none */
  lastSample: Date | null
  /** null: the merge line did not answer */
  lines: readonly ProjectLine[] | null
  places: ReadonlyMap<string, PlaceCount>
}

export interface Judged {
  kind: LimitKind
  /** the project whose merge line or places it is; null for every other kind */
  project: string | null
  places: PlaceCount | null
  proof: ProofLine[]
}

/** Every kind that fits this minute, in the rule's order; never empty. */
export interface Look {
  fits: [Judged, ...Judged[]]
  /** kind `unknown`: since the last set */
  unknownSince: Date | null
}

const minutesSince = (from: Date, now: Date): number => Math.floor((now.getTime() - from.getTime()) / MINUTE_MS)

const plain = (kind: LimitKind, proof: ProofLine[]): Judged => ({ kind, project: null, places: null, proof })

/** The merge line that holds: the most lands in line, then the oldest of them. */
function mergeFit(lines: readonly ProjectLine[], now: Date): Judged | null {
  const waited = (line: ProjectLine): number => (line.oldestAt ? now.getTime() - line.oldestAt.getTime() : 0)
  const [worst] = lines
    .filter((line) => line.holder && (line.inLine >= MERGE_LINE_LANDS || waited(line) >= MERGE_LINE_WAIT_MS))
    .toSorted((a, b) => b.inLine - a.inLine || waited(b) - waited(a) || a.project.localeCompare(b.project))
  if (!worst?.holder) return null
  return {
    kind: 'merge',
    project: worst.project,
    places: null,
    proof: [
      { words: 'lands in line', value: worst.inLine, unit: 'lands' },
      { words: 'the oldest has waited', value: Math.floor(waited(worst) / MINUTE_MS), unit: 'min' },
      { words: 'the window has been held', value: minutesSince(worst.holder.since, now), unit: 'min' },
    ],
  }
}

/**
 * The project whose places hold the most waiting Issues over the sets; `byClaim`: its places count is what holds them,
 * not a full lane, so the count may be said.
 */
export function placesProject(sets: readonly SampleSet[]): { project: string; held: number; byClaim: boolean } | null {
  const rows = sets.flatMap((set) => set.rows).filter((row) => row.kind === 'claim' || row.kind === 'lane')
  const [top] = [...new Set(rows.map((row) => row.project))]
    .map((project) => ({ project, held: sets.reduce((sum, set) => sum + placesOfProject(set, project), 0) }))
    .toSorted((a, b) => b.held - a.held || a.project.localeCompare(b.project))
  if (!top) return null
  const any = (kind: string): number =>
    rows.reduce((sum, row) => (row.project === top.project && row.kind === kind ? sum + row.any : sum), 0)
  return { project: top.project, held: top.held, byClaim: any('claim') >= any('lane') }
}

export function limitNow({ now, sets, lastSample, lines, places }: NowInput): Look {
  if (!lastSample || now.getTime() - lastSample.getTime() > LIMIT_NOW_STALE_MS) {
    const proof = lastSample
      ? [{ words: 'since the last sample', value: minutesSince(lastSample, now), unit: 'min' }]
      : []
    return { fits: [plain('unknown', proof)], unknownSince: lastSample ?? now }
  }
  const { before, after } = setFits(sets, MEMORY_SETS)
  const waiting: ProofLine = { words: 'Issues waiting for room', value: sets.at(-1)?.total ?? 0, unit: 'Issues' }
  const unread: ProofLine[] = lines ? [] : [{ words: 'merge lines not read in this look', value: 1, unit: 'looks' }]
  const bySets = (fit: (typeof before)[number]): Judged => {
    const proof = [
      { words: 'looks of the last 30 minutes that found it', value: fit.figure, unit: 'looks' },
      { words: 'looks taken', value: sets.length, unit: 'looks' },
      waiting,
      ...unread,
    ]
    if (fit.kind !== 'places') return plain(fit.kind, proof)
    const top = placesProject(sets)
    const count = (top?.byClaim && places.get(top.project)) || null
    return {
      kind: 'places',
      project: top?.project ?? null,
      places: count,
      proof: count ? [{ words: 'places', value: count.places, unit: 'places' }, ...proof] : proof,
    }
  }
  const merge = lines && mergeFit(lines, now)
  const [first, ...rest] = [...before.map(bySets), ...(merge ? [merge] : []), ...after.map(bySets)]
  return {
    fits: first
      ? [first, ...rest]
      : [plain('other', [{ words: 'looks taken', value: sets.length, unit: 'looks' }, waiting, ...unread])],
    unknownSince: null,
  }
}

/** The open stretch: what the page says now, and the kind that waits to take over. */
export interface OpenStretch {
  kind: LimitKind
  project: string | null
  since: Date
  places: PlaceCount | null
  proof: ProofLine[]
  candidate: { kind: LimitKind; project: string | null; at: Date } | null
}

export interface Stretch extends OpenStretch {
  second: { kind: LimitKind; project: string | null; places: PlaceCount | null } | null
  seenAt: Date
}

const same = (a: { kind: string; project: string | null }, b: { kind: string; project: string | null }): boolean =>
  a.kind === b.kind && a.project === b.project

/**
 * What is stored after a look: the open stretch as it goes on, or a new one that closes it. Another kind takes over only
 * when it fits in two looks `TAKEOVER_MS` apart; `unknown` is no judgment and takes over, and gives way, at once.
 */
export function nextStretch(open: OpenStretch | null, look: Look, now: Date): { takeover: boolean; stretch: Stretch } {
  const [top] = look.fits
  const secondTo = (shown: Judged | OpenStretch): Stretch['second'] => {
    const next = look.fits.find((fit) => !same(fit, shown))
    return next ? { kind: next.kind, project: next.project, places: next.places } : null
  }
  const opened = (since: Date): { takeover: boolean; stretch: Stretch } => ({
    takeover: true,
    stretch: { ...top, since, candidate: null, second: secondTo(top), seenAt: now },
  })
  if (!open) return opened(look.unknownSince ?? now)
  const still = look.fits.find((fit) => same(fit, open))
  if (same(top, open))
    return { takeover: false, stretch: { ...open, ...top, candidate: null, second: secondTo(top), seenAt: now } }
  // never before the stretch it closes: no minute counts twice
  if (look.unknownSince) return opened(look.unknownSince > open.since ? look.unknownSince : open.since)
  if (open.kind === 'unknown') return opened(now)
  const candidate =
    open.candidate && same(open.candidate, top) ? open.candidate : { kind: top.kind, project: top.project, at: now }
  if (now.getTime() - candidate.at.getTime() >= TAKEOVER_MS) return opened(candidate.at)
  return {
    takeover: false,
    stretch: {
      ...open,
      ...(still && { places: still.places, proof: still.proof }),
      candidate,
      second: secondTo(open),
      seenAt: now,
    },
  }
}

/** The stretches as stored: one open row is the present. */
export interface LimitNowStore {
  /** the open stretch, held for this transaction; null: none */
  openStretch(): Promise<OpenStretch | null>
  /** writes the open stretch, or closes it at `seenAt` and opens this one; drops the closed ones ended before `keepFrom` */
  saveStretch(stretch: Stretch, options: { takeover: boolean; keepFrom: Date }): Promise<void>
}
