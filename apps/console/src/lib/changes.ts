import type { ChangeView, ChangeWord } from '@software-factory/contract'
import { CHANGE_WORDS } from '@software-factory/contract'
import { format } from './format.ts'

// The changes to the machine (`GET /v1/changes`) as words, ids and points on the clock, as pure functions.

const HOUR_MS = 3_600_000

const issueNumber = (issue: string): string => issue.replace(/^issue_/, '')

/** The address of a change: `act-<n>` for an act written by a verb, `loop-<n>` for a finding of a loop. */
export const changeId = (change: ChangeView): string =>
  change.origin === 'loop' ? `loop-${change.issue ? issueNumber(change.issue) : change.key}` : `act-${change.id}`

export const changeById = (changes: readonly ChangeView[], id: string): ChangeView | null =>
  changes.find((change) => changeId(change) === id) ?? null

export const VERDICT_WORDS: Record<ChangeWord, string> = {
  worked: 'It worked',
  'no effect': 'No effect',
  worse: 'Worse',
  'taken back': 'Taken back',
  waiting: 'Waiting for proof',
  'never measured': 'Never measured',
}

const BY_WORDS: Partial<Record<string, string>> = {
  owner: 'you',
  agent: 'an agent',
  orchestrator: 'the orchestrator',
  member: 'a team member',
  'throughput loop': 'the throughput loop',
}

export const byWords = (by: string): string => BY_WORDS[by] ?? by

export const whenWords = (at: string): string =>
  `${format.date(new Date(at), 'day', { weekday: 'short' })}, ${format.time(new Date(at), { hour: '2-digit', minute: '2-digit' })}`

/** The figure it was meant to move; an order has none. */
export const figureWords = (change: ChangeView): string => (change.figure === '' ? 'no figure' : change.figure)

export const valueWords = (value: ChangeView['before']): string => value?.text ?? 'not measured'

/** The window of `GET /v1/changes` for a clock that starts at `start`. */
export const changeDays = (start: number, now: number): number =>
  Math.min(365, Math.max(1, Math.ceil((now - start) / (24 * HOUR_MS)) + 1))

export interface Point {
  /** 0 at the clock's start, 1 at its end */
  at: number
  /** one change, or neighbours merged into one with a count */
  changes: ChangeView[]
  /** its number on the clock; null: an order, or a merged point */
  number: number | null
}

/** More numbered points than this in a window: neighbours become one point with a count. */
export const POINTS_MAX = 9

const meanAt = (a: Point, b: Point): number =>
  (a.at * a.changes.length + b.at * b.changes.length) / (a.changes.length + b.changes.length)

const merge = (a: Point, b: Point): Point => ({ at: meanAt(a, b), changes: [...a.changes, ...b.changes], number: null })

/** Merges the closest two neighbours until at most `max` are left and no two lie nearer than `gap`; `keep` stays alone. */
function cluster(points: Point[], max: number, gap: number, keep?: string): Point[] {
  const out = [...points]
  while (out.length > 1) {
    let closest = -1
    let distance = Infinity
    for (let i = 1; i < out.length; i += 1) {
      if (keep && [out[i - 1], out[i]].some((p) => p?.changes.some((change) => changeId(change) === keep))) continue
      const next = (out[i]?.at ?? 0) - (out[i - 1]?.at ?? 0)
      if (next < distance) [closest, distance] = [i - 1, next]
    }
    if (out.length <= max && distance >= gap) break
    const [a, b] = [out[closest], out[closest + 1]]
    if (!a || !b) break
    out.splice(closest, 2, merge(a, b))
  }
  return out
}

/**
 * The points above the bars: the tunings numbered in the order of their time, the orders small and without a number.
 * `gap` is the least distance of two points, as a share of the clock.
 */
export function pointsOf(
  changes: readonly ChangeView[],
  clock: { start: Date; end: Date },
  gap: number,
  keep?: string,
): { numbered: Point[]; orders: Point[] } {
  const [start, end] = [clock.start.getTime(), clock.end.getTime()]
  const inside = changes
    .filter((change) => Date.parse(change.at) >= start && Date.parse(change.at) < end)
    .toSorted((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key))
  const point = (change: ChangeView, number: number | null): Point => ({
    at: (Date.parse(change.at) - start) / (end - start),
    changes: [change],
    number,
  })
  const tunings = inside.filter((change) => change.kind !== 'order').map((change, i) => point(change, i + 1))
  const orders = inside.filter((change) => change.kind === 'order').map((change) => point(change, null))
  return { numbered: cluster(tunings, POINTS_MAX, gap, keep), orders: cluster(orders, POINTS_MAX * 2, gap, keep) }
}

/** The verdict a merged point shows: the one that asks for the most, so a worse change never hides among others. */
const LOUDEST: readonly ChangeWord[] = ['worse', 'waiting', 'worked', 'never measured', 'no effect', 'taken back']

export const loudest = (changes: readonly ChangeView[]): ChangeWord =>
  LOUDEST.find((verdict) => changes.some((change) => change.verdict === verdict)) ?? 'no effect'

export const verdictCounts = (changes: readonly ChangeView[]): { verdict: ChangeWord; count: number }[] =>
  CHANGE_WORDS.map((verdict) => ({ verdict, count: changes.filter((change) => change.verdict === verdict).length }))

export const limitsNamed = (changes: readonly ChangeView[]): string[] =>
  [...new Set(changes.flatMap((change) => change.limit ?? []))].toSorted()

/** The clock beside a change: from six hours before it to twelve after. */
export const AROUND = { before: 6 * HOUR_MS, after: 12 * HOUR_MS } as const

/** The window of the Overview's read that still holds the stretch around a change; null: it is older than 30 days. */
export function windowAround(at: string, now: number): '24h' | '7d' | '30d' | null {
  const from = Date.parse(at) - AROUND.before
  const age = (now - from) / (24 * HOUR_MS)
  return age <= 1 ? '24h' : age <= 7 ? '7d' : age <= 30 ? '30d' : null
}

export interface Undo {
  /** the button and the toast say what the call does: not every order is gone after it */
  label: string
  done: string
  method: 'DELETE' | 'PUT' | 'POST'
  path: string
  body?: { on: boolean; project: string | null; why: null } | { mode: string }
}

const UNDONE = { label: 'Undo', done: 'Taken back' } as const

/** How an order that still stands is taken back; null: it is no order, has ended, or has no way. */
export function undoOf(change: ChangeView): Undo | null {
  if (change.kind !== 'order' || change.endedAt !== null) return null
  if (change.source === 'queue next' && change.issue)
    return { ...UNDONE, method: 'DELETE', path: `/v1/queue/next/${encodeURIComponent(issueNumber(change.issue))}` }
  if (change.source === 'queue places' && change.project)
    return { ...UNDONE, method: 'DELETE', path: `/v1/queue/places/${encodeURIComponent(change.project)}` }
  if (change.source === 'macbook mode' && change.before)
    return {
      ...UNDONE,
      done: `The MacBook is ${change.before.text} again`,
      method: 'POST',
      path: '/v1/machines/macbook/mode',
      body: { mode: change.before.text },
    }
  if (change.source === 'queue lend')
    // switches lending off; an agent that holds a lent place keeps it until it ends
    return {
      label: 'Stop lending',
      done: `No further places are lent${change.project ? ` to ${change.project}` : ''}. An agent on a lent place finishes.`,
      method: 'PUT',
      path: '/v1/queue/lend',
      body: { on: false, project: change.project, why: null },
    }
  return null
}
