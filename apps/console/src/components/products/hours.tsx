import { vars } from 'basalt-ui'
import { BandStrip, MiniBars } from 'basalt-ui/charts'
import { type ComponentProps } from 'react'
import { SERIES } from '@/components/kit/series'
import { format } from '@/lib/format'
import { HOURS, shadeOf, type TableRow } from '@/lib/products-table'
import { hhmm } from '@/lib/sealed'

const HOUR_MS = 3_600_000
/** One cursor through every row, so a hover marks its hour in all of them. */
const CURSOR = 'products-hours'

export interface Hour {
  from: Date
  /** shipped by all products in this hour */
  shipped: number
}

const SHADES = [
  { key: 'none', label: 'No agent', color: SERIES.none },
  { key: 'one', label: '1', color: SERIES.shade1 },
  { key: 'few', label: '2 to 3', color: SERIES.shade2 },
  { key: 'many', label: '4 or more', color: SERIES.shade3 },
] as const

/** The one focus of the table's hours. */
export type DayFocus = ComponentProps<typeof MiniBars>['focus']

/** A product's day: what shipped as bars, and under them how many agents were at work. */
export function ProductDay({
  row,
  hours,
  most,
  focus,
}: {
  row: TableRow
  hours: readonly Hour[]
  /** the most one product shipped in an hour: every row shares one scale */
  most: number
  focus: DayFocus
}) {
  const [first] = hours
  if (!first) return null
  const domain = [first.from, new Date(+first.from + HOURS * HOUR_MS)] as const
  const points = hours.map((hour, i) => ({
    from: hour.from,
    // an hour with nothing draws nothing: a row of baseline ticks is noise
    value: row.shipped[i] || null,
    atWork: row.atWorkHours[i] ?? 0,
  }))
  return (
    <span className="flex min-w-0 flex-col gap-px" data-testid="product-day">
      <MiniBars
        points={points.map((point) => ({ value: point.value, at: point.from, label: hhmm(+point.from) }))}
        x={{ domain, step: HOUR_MS }}
        y={{ gutter: 0, gutterEnd: 0 }}
        cursor={CURSOR}
        max={most}
        height={24}
        highlight={-1}
        tooltip={false}
        focus={focus}
        sentence={`${row.name}: ${format.number(row.day ?? 0)} shipped in 24 hours, by the hour`}
      />
      <BandStrip
        label={`${row.name}: agents at work by the hour`}
        data={points}
        x={{ value: (point) => point.from }}
        y={{ gutter: 0, gutterEnd: 0 }}
        height={6}
        legend={false}
        labels={false}
        tooltip={false}
        cursor={CURSOR}
        states={SHADES}
        getBand={(point) => ({ state: SHADES[shadeOf(point.atWork)].key })}
      />
    </span>
  )
}

/** The key of the strip's shades. */
export function ShadeKey() {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      Bars: shipped in 24 hours. Under them agents at work:
      {SHADES.slice(1).map((shade) => (
        <span key={shade.key} className="flex items-center gap-1">
          <span aria-hidden className="h-1.5 w-3 bg-(--shade)" style={vars({ '--shade': shade.color.light })} />
          {shade.label}
        </span>
      ))}
    </span>
  )
}
