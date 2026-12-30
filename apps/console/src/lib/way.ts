import type { IssueSpans, SpanKind } from '@software-factory/contract'
import { format } from './format.ts'
import { CAUSE_NAMES, checkName, STATE_LABELS } from '@software-factory/contract'

/**
 * The model of "Its way" (`GET /v1/issues/:id/spans`): one lane per kind that occurs on one clock, the stretches that were
 * for nothing cut out of their lane and ringed, what is still to come on a running change, and the figures of the head. Pure.
 */

const LANES = [
  'Waited for a start',
  'With you',
  'Agent',
  'Review',
  'Checks',
  CAUSE_NAMES.landing,
  'Checks at GitHub',
  'Going live',
  STATE_LABELS.proving,
] as const
export type Lane = (typeof LANES)[number]

const LANE_OF: Record<SpanKind, Lane> = {
  wait_start: 'Waited for a start',
  owner: 'With you',
  agent: 'Agent',
  review: 'Review',
  external: 'Review',
  check: 'Checks',
  slot_wait: 'Checks',
  merge_line: CAUSE_NAMES.landing,
  merge_window: CAUSE_NAMES.landing,
  ci: 'Checks at GitHub',
  live: 'Going live',
  watch: STATE_LABELS.proving,
}

/** The order a change passes through, which is not the order the lanes are listed in: CI runs before the merge window. */
const FLOW: readonly Lane[] = [
  'Waited for a start',
  'Agent',
  'Checks',
  'Review',
  'Checks at GitHub',
  CAUSE_NAMES.landing,
  'Going live',
  STATE_LABELS.proving,
]

/** The kinds a lane's usual time is the sum of; a lane without one here is never announced as still to come. */
const USUAL_KINDS: Partial<Record<Lane, readonly SpanKind[]>> = {
  Agent: ['agent'],
  Review: ['review'],
  Checks: ['check'],
  [CAUSE_NAMES.landing]: ['merge_line', 'merge_window'],
  'Checks at GitHub': ['ci'],
  'Going live': ['live'],
}

export type Fill = 'work' | 'wait' | 'next' | 'failed'

export interface Piece {
  id: string
  lane: Lane
  from: Date
  to: Date
  fill: Fill
  /** for nothing */
  mark: 'warn' | null
  kind: SpanKind
  why: string | null
  name: string | null
  machine: string | null
  /** why it was for nothing, on a ringed piece */
  lost: string | null
}

export interface Card {
  id: string
  seconds: number
  words: string
  repair: IssueSpans['lost'][number]['repair']
}

export interface Way {
  pieces: Piece[]
  lanes: Lane[]
  /** seconds per lane, with overlaps counted once; what is still to come is not in it */
  sums: Partial<Record<Lane, number>>
  /** wall minutes from the first span to the last */
  minutes: number
  lostMinutes: number
  sentence: string | null
  cards: Card[]
  usual: number | null
  /** still open: the clock has not stopped */
  running: boolean
  /** what this answer has no source for */
  unknown: string | null
}

const UNKNOWN_WORDS: Record<SpanKind, string> = {
  wait_start: 'when it waited for a start',
  owner: 'when it waited for you',
  agent: 'every turn of the agent',
  review: 'when the reviews ran',
  external: "when it waited for someone else's review",
  check: 'when the checks ran',
  slot_wait: 'when it waited for a test slot',
  ci: 'every run of the checks at GitHub',
  merge_line: 'where it waited to land',
  merge_window: 'when it had the merge window',
  live: 'when it went live',
  watch: 'how it was proven',
}

const RED_CI: readonly string[] = ['failure', 'timed_out', 'startup_failure']

const WAIT_KINDS: readonly SpanKind[] = ['wait_start', 'owner', 'external', 'slot_wait', 'merge_line']

function fillOf(kind: SpanKind, why: string | null): Fill {
  if (WAIT_KINDS.includes(kind)) return 'wait'
  if (kind === 'check') return why?.startsWith('failed') ? 'failed' : 'work'
  if (kind === 'ci') return why !== null && RED_CI.includes(why) ? 'failed' : 'work'
  if (kind === 'merge_window') return why?.includes('(exit ') ? 'failed' : 'work'
  if (kind === 'watch') return why === 'regressed' ? 'failed' : 'work'
  return 'work'
}

/** Which lanes a lost cause is looked for in, the likeliest first. */
const CAUSE_LANES: Record<IssueSpans['lost'][number]['cause'], readonly Lane[]> = {
  same_red: ['Checks at GitHub', 'Checks', CAUSE_NAMES.landing],
  known_red: [CAUSE_NAMES.landing, 'Checks at GitHub'],
  no_answer: [CAUSE_NAMES.landing, 'Checks at GitHub'],
  beside_free: ['Checks'],
}

const ms = (d: Date): number => d.getTime()
const overlap = (piece: Piece, from: number, to: number): number =>
  Math.max(0, Math.min(ms(piece.to), to) - Math.max(ms(piece.from), from))

/** Cuts the lost stretch out of the piece that covers most of it and rings it; where none covers half, it is its own wait. */
function ring(pieces: Piece[], lost: IssueSpans['lost'][number], index: number): void {
  const from = Date.parse(lost.from)
  const to = Date.parse(lost.to)
  const lanes = CAUSE_LANES[lost.cause]
  let best: Piece | undefined
  for (const lane of lanes)
    for (const piece of pieces)
      if (piece.lane === lane && !piece.mark && overlap(piece, from, to) > (best ? overlap(best, from, to) : 0))
        best = piece
  const own = { mark: 'warn' as const, lost: lost.words }
  if (!best || overlap(best, from, to) * 2 < to - from) {
    pieces.push({
      id: `lost-${index}`,
      lane: lanes[0] ?? CAUSE_NAMES.landing,
      from: new Date(from),
      to: new Date(to),
      fill: 'wait',
      kind: lanes[0] === 'Checks' ? 'slot_wait' : 'merge_line',
      why: null,
      name: null,
      machine: null,
      ...own,
    })
    return
  }
  const whole = best
  const start = Math.max(ms(whole.from), from)
  const end = Math.min(ms(whole.to), to)
  const parts: Piece[] = [{ ...whole, id: `${whole.id}-lost`, from: new Date(start), to: new Date(end), ...own }]
  if (ms(whole.from) < start) parts.push({ ...whole, id: `${whole.id}-before`, to: new Date(start) })
  if (ms(whole.to) > end) parts.push({ ...whole, id: `${whole.id}-after`, from: new Date(end) })
  pieces.splice(pieces.indexOf(whole), 1, ...parts)
}

/** Milliseconds the ranges cover, an overlap once. */
function covered(pieces: readonly Piece[]): number {
  let total = 0
  let until = -Infinity
  for (const piece of pieces.toSorted((a, b) => ms(a.from) - ms(b.from))) {
    total += Math.max(0, ms(piece.to) - Math.max(ms(piece.from), until))
    until = Math.max(until, ms(piece.to))
  }
  return total
}

const sentenceCase = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

/** What a running change still has ahead: the next lane after the one it stands in, at its usual time. */
function ahead(spans: IssueSpans, now: number): Piece | null {
  const station = spans.station
  if (!station || station.kind === 'unknown' || station.kind === 'owner') return null
  // what comes right after where it stands, never a later step: that would draw it as starting now
  const lane = FLOW[FLOW.indexOf(LANE_OF[station.kind]) + 1]
  const kinds = lane && USUAL_KINDS[lane]
  const seconds = kinds?.reduce((sum, kind) => sum + (spans.usual.kinds[kind] ?? 0), 0) ?? 0
  if (!lane || !kinds || seconds <= 0) return null
  return {
    id: 'next',
    lane,
    from: new Date(now),
    to: new Date(now + seconds * 1000),
    fill: 'next',
    mark: null,
    kind: kinds[0] ?? 'ci',
    why: null,
    name: null,
    machine: null,
    lost: null,
  }
}

export function wayOf(spans: IssueSpans): Way | null {
  const now = Date.parse(spans.at)
  const pieces: Piece[] = spans.attempts.flatMap((attempt) =>
    attempt.spans.map((span, i): Piece => ({
      id: `${attempt.attempt}-${i}`,
      lane: LANE_OF[span.kind],
      from: new Date(span.from),
      to: new Date(span.to ?? now),
      fill: fillOf(span.kind, span.why),
      mark: null,
      kind: span.kind,
      why: span.why,
      name: span.name === null ? null : checkName(span.name),
      machine: span.machine,
      lost: null,
    })),
  )
  if (pieces.length === 0) return null
  const start = Math.min(...pieces.map((p) => ms(p.from)))
  const end = Math.max(...pieces.map((p) => ms(p.to)))
  for (const [i, lost] of spans.lost.entries()) ring(pieces, lost, i)
  const running = spans.station !== null
  const next = running ? ahead(spans, now) : null
  if (next) pieces.push(next)
  const lanes = LANES.filter((lane) => pieces.some((p) => p.lane === lane))
  const sums: Way['sums'] = {}
  for (const lane of lanes) {
    const seconds = Math.round(covered(pieces.filter((p) => p.lane === lane && p.fill !== 'next')) / 1000)
    if (seconds > 0 || !next || next.lane !== lane) sums[lane] = seconds
  }
  const cards = spans.lost
    .map((lost, i): Card => ({
      id: `${i}-${lost.from}`,
      seconds: Math.round((Date.parse(lost.to) - Date.parse(lost.from)) / 1000),
      words: `${sentenceCase(lost.words)}.`,
      repair: lost.repair,
    }))
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 3)
  const unknown = [...new Set(spans.unknown.map((u) => UNKNOWN_WORDS[u.kind]))]
  return {
    pieces,
    lanes,
    sums,
    minutes: Math.round((end - start) / 60_000),
    lostMinutes: Math.round(spans.lostMinutes),
    sentence: spans.lostSentence,
    cards,
    usual: spans.usual.minutes,
    running,
    unknown: unknown.length > 0 ? `Not known: ${unknown.join(', ')}.` : null,
  }
}

/** "11:36": minutes and seconds, as the lanes and cards say a length. */
export const span = (seconds: number): string => {
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** A time of day in the reader's own zone, as the axis and the words say it. */
export const clock = (date: Date): string => format.time(date, { hour12: false, hour: '2-digit', minute: '2-digit' })

/** A part of the phone's one bar: a lane's plain time, then what of it failed, then what of it was for nothing. */
export interface BarPart {
  id: string
  lane: Lane
  from: number
  to: number
  fill: Fill
  mark: 'warn' | null
}

/** The lanes end to end, in seconds, with the failed and the lost time of each still told apart. */
export function barOf(way: Way): BarPart[] {
  const parts: BarPart[] = []
  let at = 0
  for (const lane of way.lanes) {
    const own = way.pieces.filter((p) => p.lane === lane && p.fill !== 'next')
    const lost = covered(own.filter((p) => p.mark)) / 1000
    const failed = Math.min(
      covered(own.filter((p) => !p.mark && p.fill === 'failed')) / 1000,
      (way.sums[lane] ?? 0) - lost,
    )
    const plain = (way.sums[lane] ?? 0) - lost - failed
    const waits = own.every((p) => p.fill === 'wait')
    for (const [name, seconds, fill, mark] of [
      ['plain', plain, waits ? 'wait' : 'work', null],
      ['failed', failed, 'failed', null],
      ['lost', lost, own.find((p) => p.mark)?.fill ?? 'wait', 'warn'],
    ] as const) {
      if (seconds < 1) continue
      parts.push({ id: `${lane}-${name}`, lane, from: at, to: at + seconds, fill, mark })
      at += seconds
    }
  }
  return parts
}

/** A piece's label: its length, none on what is left beside a ringed stretch (it would read as the ring's own). */
export function labelOf(piece: Piece): string | null {
  const seconds = (ms(piece.to) - ms(piece.from)) / 1000
  if (piece.fill === 'next') return `about ${Math.round(seconds / 60)} min`
  return /-(before|after)$/.test(piece.id) ? null : span(seconds)
}

/** What a click on a piece says: its lane, when, how long and why. */
export function pieceWords(piece: Piece): string {
  if (piece.fill === 'next')
    return `${piece.lane}: still to come, about ${Math.round((ms(piece.to) - ms(piece.from)) / 60_000)} min.`
  // a wait for a start names its reason in words; its `why` is a code
  const why = piece.kind === 'wait_start' ? piece.name : [piece.name, piece.why === 'turn_started' ? null : piece.why]
  const parts = [
    `${piece.lane}, ${clock(piece.from)} to ${clock(piece.to)} (${span((ms(piece.to) - ms(piece.from)) / 1000)})`,
    piece.machine ? `on ${piece.machine}` : null,
    Array.isArray(why) ? why.filter(Boolean).join(', ') : why,
    piece.lost ? `For nothing: ${piece.lost}` : null,
  ]
  return `${parts.filter(Boolean).join('. ')}.`
}
