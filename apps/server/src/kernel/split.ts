import type { SpanKind } from '@software-factory/contract'

/** Where each minute of a change's spans goes (plan row `ov-ship-lost`): the spans made exclusive by kind, pure, shared by the read and the domain. */
/** A span of a change: its kind, when it began and when it ended, null while it runs. */
export interface SplitSpan {
  kind: SpanKind
  from: Date
  to: Date | null
}

export type Range = readonly [number, number]

/** The ranges as disjoint ones, in order. */
export function union(ranges: readonly Range[]): Range[] {
  const out: [number, number][] = []
  for (const [from, to] of ranges.filter(([a, b]) => b > a).toSorted((a, b) => a[0] - b[0])) {
    const last = out.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else out.push([from, to])
  }
  return out
}

export const intersect = (a: readonly Range[], b: readonly Range[]): Range[] =>
  a.flatMap(([from, to]) =>
    b.flatMap(([f, t]): Range[] => (Math.min(to, t) > Math.max(from, f) ? [[Math.max(from, f), Math.min(to, t)]] : [])),
  )

export const subtract = (a: readonly Range[], taken: readonly Range[]): Range[] =>
  taken.reduce<readonly Range[]>(
    (left, [f, t]) =>
      left.flatMap(([from, to]): Range[] => {
        if (t <= from || f >= to) return [[from, to]]
        return [...(f > from ? ([[from, f]] as Range[]) : []), ...(t < to ? ([[t, to]] as Range[]) : [])]
      }),
    a,
  ) as Range[]

const endOf = (span: SplitSpan, now: Date): number => span.to?.getTime() ?? now.getTime()

export const rangesOf = (spans: readonly SplitSpan[], kinds: readonly SpanKind[], now: Date): Range[] =>
  union(spans.filter((s) => kinds.includes(s.kind)).map((s) => [s.from.getTime(), endOf(s, now)]))

/** Who takes a minute two spans cover, first wins; `watch` takes none: it is after the change. */
export const SPLIT_ORDER = [
  'wait_start',
  'owner',
  'external',
  'merge_line',
  'ci',
  'slot_wait',
  'check',
  // the held window keeps only what no run, step or slot wait inside it says
  'merge_window',
  'review',
  'live',
  'agent',
] as const satisfies readonly SpanKind[]

/** The seconds of each kind with the spans made exclusive; a kind that took none is left out. */
export function splitOf(spans: readonly SplitSpan[], now: Date): Partial<Record<SpanKind, number>> {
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
