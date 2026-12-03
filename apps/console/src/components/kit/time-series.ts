/** Pure helpers of the time charts: where a series breaks, which readings carry a dot and how high the axis reaches. */

/**
 * The runs of a series between its gaps, as [first index, last index] pairs: a `null` reading breaks the line instead
 * of being drawn as zero.
 */
export function runsOf(values: readonly (number | null)[]): [number, number][] {
  const runs: [number, number][] = []
  let start: number | null = null
  values.forEach((value, i) => {
    if (value === null) {
      if (start !== null) runs.push([start, i - 1])
      start = null
    } else if (start === null) start = i
  })
  if (start !== null) runs.push([start, values.length - 1])
  return runs
}

/** The readings that carry a dot: one between two gaps, which a line alone would not draw, and the latest. */
export function isolatedOrLast(values: readonly (number | null)[]): number[] {
  const latest = values.length - 1
  const lone = runsOf(values).flatMap(([from, to]) => (from === to && from !== latest ? [from] : []))
  return (values[latest] ?? null) === null ? lone : [...lone, latest]
}

/** A reference further above the data than this multiple is left off the chart rather than flattening the line. */
const REFERENCE_REACH = 4

/** The top of a chart drawn from zero, with a little air, and the reference line when it is near enough to draw. */
export function timeCeiling(
  values: readonly (number | null)[],
  reference?: number,
): { ceiling: number; line: number | undefined } {
  const top = values.reduce<number>((max, v) => Math.max(max, v ?? 0), 0)
  const line = reference !== undefined && reference <= Math.max(top, 1) * REFERENCE_REACH ? reference : undefined
  return { ceiling: Math.max(top, line ?? 0) * 1.08 || 1, line }
}
