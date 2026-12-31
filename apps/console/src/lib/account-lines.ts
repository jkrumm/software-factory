import type { AccountLines, AccountsPool } from '@software-factory/contract'

// The Subscriptions chart's points: the package's hourly lines and their resets, as rows a chart draws. Pure.

export const ALL = '*'
const HOUR = 3_600_000
/** As far as the chart looks back, it looks ahead. */
const AHEAD_DAYS = 14

/** The lines on the chart: what was picked and still exists, else all together alone. */
export function shownLines(picked: readonly string[], ids: readonly string[]): string[] {
  const known = [ALL, ...ids].filter((id) => picked.includes(id))
  return known.length === 0 ? [ALL] : known
}

/** The stored pick for these lines; all together alone is the rest and stores nothing. */
export const onlyPick = (lines: readonly string[]): string[] =>
  lines.length === 1 && lines[0] === ALL ? [] : [...lines]

/** The pick after one box is clicked. */
export function toggledLine(shown: readonly string[], id: string): string[] {
  const next = shown.includes(id) ? shown.filter((other) => other !== id) : [...shown, id]
  return onlyPick(next)
}

export interface LineRow {
  at: Date
  /** percent used by line id; null: not known, or on the other side of now */
  past: Record<string, number | null>
  usual: Record<string, number | null>
  low: number | null
  high: number | null
}

type Point = readonly [at: number, used: number | null]

/** One line's own points: a value an hour, and each reset as its fall at that time. */
function pointsOf(lines: AccountLines, id: string): Point[] {
  const line = id === ALL ? lines.all : lines.accounts.find((a) => a.id === id)
  if (!line) return []
  const start = Date.parse(lines.start)
  const hourly = line.used.map((used, i): Point => [start + i * lines.step_h * HOUR, used])
  const falls = line.resets.flatMap((reset): Point[] => {
    const at = Date.parse(reset.at)
    return [
      [at, reset.before],
      [at + 1, 'after' in reset ? reset.after : 0],
    ]
  })
  return [...hourly, ...falls].toSorted((a, b) => a[0] - b[0])
}

/** The value of a line at rising times, straight between its points; null outside them or beside an unknown one. */
function reader(points: readonly Point[]) {
  let next = 0
  return (at: number): number | null => {
    while ((points[next]?.[0] ?? Infinity) < at) next++
    const to = points[next]
    if (!to) return null
    if (to[0] === at) return to[1]
    const from = points[next - 1]
    if (!from || from[1] === null || to[1] === null) return null
    return from[1] + ((to[1] - from[1]) * (at - from[0])) / (to[0] - from[0])
  }
}

/** Quiet to busy for all together, as percent used, from now on. */
function bandOf(pool: AccountsPool, now: number, used: number) {
  const share = (left: number) => (pool.units === 0 ? 0 : 100 - (left * 100) / pool.units)
  const days = pool.days.slice(0, AHEAD_DAYS)
  const low: Point[] = [[now, used], ...days.map((d): Point => [Date.parse(d.at), share(d.left.high)])]
  const high: Point[] = [[now, used], ...days.map((d): Point => [Date.parse(d.at), share(d.left.low)])]
  return { low: reader(low), high: reader(high) }
}

/**
 * The rows of the shown lines. `figures` are what the rows under the chart say now, which the chart says too at now.
 * An `old` reading ends at the time it was read; the band is all together's, and only with a forecast.
 */
export function lineRows(
  lines: AccountLines,
  shown: readonly string[],
  figures: Readonly<Record<string, number | null>>,
  { pool, old }: { pool: AccountsPool | null; old: boolean },
): LineRow[] {
  const now = Date.parse(lines.at)
  const own = shown.map((id) => {
    const points = pointsOf(lines, id).filter(([at]) => !old || at <= now)
    const figure = figures[id]
    return {
      id,
      points:
        figure === undefined || figure === null ? points : points.map((p): Point => (p[0] === now ? [now, figure] : p)),
    }
  })
  const times = [...new Set(own.flatMap((line) => line.points.map(([at]) => at)))].toSorted((a, b) => a - b)
  const read = own.map((line) => ({ id: line.id, at: reader(line.points) }))
  const here = shown.includes(ALL) && !old && pool ? (figures[ALL] ?? null) : null
  const band = here === null || !pool ? null : bandOf(pool, now, here)
  return times.map((at) => {
    const values = read.map((line) => [line.id, line.at(at)] as const)
    return {
      at: new Date(at),
      past: Object.fromEntries(values.map(([id, used]) => [id, at <= now ? used : null])),
      usual: Object.fromEntries(values.map(([id, used]) => [id, at >= now ? used : null])),
      low: band && at >= now ? band.low(at) : null,
      high: band && at >= now ? band.high(at) : null,
    }
  })
}

/** A line of text on the chart, px: what two names stand apart at least, and one stands off the plot's edges by half. */
const NAME_HEIGHT = 14

/**
 * Where each line's name stands, px from the plot's top: at its value, moved only as far as keeps it inside the plot and
 * off the name above. Every shown line is named, which a placer that drops what does not fit would not hold to.
 */
export function standApart(at: readonly number[], height: number): number[] {
  const order = at.map((y, i) => ({ y, i })).toSorted((a, b) => a.y - b.y)
  const placed: number[] = []
  let floor = NAME_HEIGHT / 2
  for (const { y, i } of order) {
    placed[i] = Math.max(y, floor)
    floor = placed[i] + NAME_HEIGHT
  }
  let ceiling = height - NAME_HEIGHT / 2
  for (const { i } of order.toReversed()) {
    placed[i] = Math.min(placed[i] ?? ceiling, ceiling)
    ceiling = placed[i] - NAME_HEIGHT
  }
  return placed
}
