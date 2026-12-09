import type { ResolvedBlock, ViewScalar } from '@software-factory/contract'
import { format } from '@/lib/format'

/** A resolved block of one kind: the server sends its own fields only when every binding resolved. */
export type BlockOf<Name extends ResolvedBlock['block']> = Extract<ResolvedBlock, { block: Name }>

/** A figure a view cites, as text: a number in the reader's format, `none` for a null, the rest as written. */
export function scalarText(value: ViewScalar | undefined): string {
  if (value === null || value === undefined) return '–'
  if (typeof value === 'number') return format.number(value, { digits: Number.isInteger(value) ? 0 : 2 })
  return String(value)
}

/** A figure with its unit: `45 %`, `12 Issues`. */
export const withUnit = (value: ViewScalar | undefined, unit: string | undefined): string =>
  unit && value !== null && value !== undefined ? `${scalarText(value)} ${unit}` : scalarText(value)

const DAY = /^\d{4}-\d{2}-\d{2}(T.*)?$/

/**
 * The x of a line: a UTC day or instant is a date, a number a number, anything else the text. One series of dates and
 * another of words cannot share an axis, so the whole list is read the same way.
 */
export function xValues(values: readonly ViewScalar[]): (Date | number | string)[] {
  if (values.every((v) => typeof v === 'string' && DAY.test(v))) return values.map((v) => new Date(String(v)))
  const numbers = values.filter((v) => typeof v === 'number')
  if (numbers.length === values.length) return numbers
  return values.map((v) => scalarText(v))
}

export interface LineRow {
  x: Date | number | string
  [series: `s${number}`]: number | undefined
}

/** The series of a Lines block as one row per x, a series that has no point at an x left out of that row. A point with no x has no place on the axis and is left out. */
export function lineRows(series: readonly { points: readonly { x: ViewScalar; y: number }[] }[]): LineRow[] {
  const seen = new Map<string, ViewScalar>()
  for (const s of series) {
    for (const p of s.points) if (p.x !== null && !seen.has(String(p.x))) seen.set(String(p.x), p.x)
  }
  const keys = [...seen.keys()]
  const xs = xValues([...seen.values()])
  const rows: LineRow[] = keys.map((_, i) => ({ x: xs[i] ?? '' }))
  const at = new Map(keys.map((key, i) => [key, i]))
  series.forEach((s, n) => {
    for (const point of s.points) {
      if (point.x === null) continue
      const row = rows[at.get(String(point.x)) ?? -1]
      if (row) row[`s${n}`] = point.y
    }
  })
  return rows.sort((a, b) => {
    if (a.x instanceof Date && b.x instanceof Date) return a.x.getTime() - b.x.getTime()
    if (typeof a.x === 'number' && typeof b.x === 'number') return a.x - b.x
    return 0
  })
}

/** The distinct values of a column of cells, in the order they first appear. */
export const distinct = (values: readonly ViewScalar[]): string[] => [...new Set(values.map((v) => scalarText(v)))]

export interface TableRow {
  id: string
  [cell: `t${number}`]: string
  [cell: `n${number}`]: number
}

export interface TableColumn {
  key: `t${number}` | `n${number}`
  title: string
  numeric: boolean
}

/** A column of figures is a number column; one with a word or a gap is text, so no blank is drawn as a zero. */
export function tableOf(
  titles: readonly string[],
  rows: readonly (readonly ViewScalar[])[],
): { columns: TableColumn[]; rows: TableRow[] } {
  const columns = titles.map((title, i): TableColumn => {
    const numeric = rows.length > 0 && rows.every((row) => typeof row[i] === 'number')
    return { key: numeric ? `n${i}` : `t${i}`, title, numeric }
  })
  return {
    columns,
    rows: rows.map((row, r) => {
      const out: TableRow = { id: String(r) }
      columns.forEach((column, i) => {
        const value = row[i]
        if (column.numeric) out[`n${i}`] = Number(value)
        else out[`t${i}`] = scalarText(value)
      })
      return out
    }),
  }
}

/** A block's title, or the plain name of what it shows. */
export const blockTitle = (title: string | undefined, fallback: string): string => title ?? fallback
