import type { AccountLines, AccountsView } from '@software-factory/contract'
import { CartesianChart, type ChartPlot, chartLabels, type LabelBox, type Series, text } from 'basalt-ui/charts'
import { alpha, BASALT } from 'basalt-ui/tokens'
import { useState } from 'react'
import { lineColor, lineInk } from '@/components/kit/line-color'
import { SERIES } from '@/components/kit/series'
import { type LineRow, lineRows } from '@/lib/account-lines'
import { format } from '@/lib/format'
import { hhmm } from '@/lib/sealed'
import { changeWords, lineName } from '@/lib/subscriptions'
import { useWidth } from '@/lib/width'
import tokens from '@/basalt.tokens'

/** Where a name may stand beside its point, the first that is clear of every drawn line wins. */
const NAME_SPOTS = [
  'above-left',
  'below-right',
  'left',
  'above-right',
  'below-left',
  'right',
  'above',
  'below',
] as const

const NAME_PX = 11
/** A name steps back along its own line by at least this much before it is tried again. */
const NAME_STEP_PX = 8

interface Name {
  id: string
  used: number
  text: string
}

/**
 * Each name beside its own line: at now, else further back along it, clear of every drawn line and of the names before
 * it. One with no clear spot anywhere is left out: the row under the chart has its colour and figure.
 */
function placeNames(plot: ChartPlot<LineRow>, names: readonly Name[], now: Date) {
  const frame = { width: plot.plotWidth, height: plot.plotHeight }
  const taken: LabelBox[] = []
  return names.flatMap(({ id, used, text: words }) => {
    let tried = Infinity
    const back = plot.data.toReversed().map((row) => ({ at: row.at, used: row.at < now ? row.past[id] : null }))
    for (const anchor of [{ at: now, used }, ...back]) {
      const x = plot.x(anchor.at)
      if (x === null || anchor.used === null || anchor.used === undefined || tried - x < NAME_STEP_PX) continue
      tried = x
      const label = { key: id, text: words, x, y: plot.y(anchor.used), size: NAME_PX, spots: NAME_SPOTS }
      const spot = chartLabels.place([label], frame, { obstacles: taken }).placed[0]
      if (!spot) continue
      taken.push(spot)
      return [{ ...spot, at: anchor.at, used: anchor.used }]
    }
    return []
  })
}

/** The room the y labels take beside the plot, and the least a shade is wide for "Counts in full again" inside it. */
const Y_LABELS_PX = 40
const FULL_WORDS_PX = 136

const percent = (value: number) => `${Math.round(value)} %`
const day = (ms: number) => format.date(new Date(ms), 'day')

const seriesOf = (shown: readonly string[], ids: readonly string[], old: boolean): Series<LineRow>[] =>
  shown.flatMap((id): Series<LineRow>[] => {
    const color = lineColor(id, ids)
    const past: Series<LineRow> = {
      mark: 'line',
      key: `past:${id}`,
      label: lineName(id),
      color,
      y: (p) => p.past[id] ?? null,
      format: percent,
      legend: false,
    }
    const usual: Series<LineRow> = {
      mark: 'line',
      key: `usual:${id}`,
      label: `${lineName(id)}, usual pace`,
      color,
      y: (p) => p.usual[id] ?? null,
      format: percent,
      dash: true,
      weight: 'quiet',
      legend: false,
    }
    return old ? [past] : [past, usual]
  })

const BAND: Series<LineRow> = {
  mark: 'band',
  key: 'range',
  label: 'Quiet to busy',
  color: SERIES.idle,
  low: (p) => p.low,
  high: (p) => p.high,
  format: percent,
  legend: false,
}

/**
 * The percent used of the shown accounts, or of all together: solid as it was, dashed at the usual pace from now on, a
 * reset as a fall at its hour. An `old` reading draws no forecast: the lines end where they were read.
 */
export function PoolChart({
  view,
  lines,
  shown,
  figures,
  old,
}: {
  view: AccountsView
  lines: AccountLines
  shown: readonly string[]
  figures: Readonly<Record<string, number | null>>
  old: boolean
}) {
  const { pool } = view
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const width = useWidth(box)
  const ids = view.accounts.map((a) => a.id)
  const rows = lineRows(lines, shown, figures, { pool, old })
  const start = rows[0]?.at
  const end = rows.at(-1)?.at
  if (!start || !end) return null
  const now = new Date(lines.at)
  const change = old ? undefined : pool?.changes.find((c) => new Date(c.at) < end)
  // a narrow shade says its caption shorter: the full words would not stand inside it
  const share = change ? (end.getTime() - Date.parse(change.at)) / (end.getTime() - start.getTime()) : 0
  const short = (width - Y_LABELS_PX) * share < FULL_WORDS_PX
  const band = rows.some((row) => row.low !== null)
  return (
    <div ref={setBox} className="grid min-w-0 gap-1">
      <p className="text-sm">
        <span className="font-semibold">Used of each week</span>{' '}
        <span className="text-muted-foreground">
          {old ? `Not known after ${hhmm(now)}.` : 'A fall to 0 is a reset, dashed is the usual pace.'}
        </span>
      </p>
      {/* the room over 100 % on the shaded days is the caption's: no line can reach it */}
      <CartesianChart
        label="Used of each week"
        height={240}
        naming="legend"
        data={rows}
        x={{ value: (p) => p.at, format: (at) => day(new Date(at).getTime()) }}
        y={{ domain: [0, change ? 118 : 100], ticks: [0, 50, 100], format: percent }}
        zones={
          change
            ? [
                {
                  axis: 'x',
                  from: new Date(change.at),
                  to: end,
                  fill: alpha(BASALT.inkMuted, 0.08),
                  label: short ? (change.factor === 1 ? 'In full' : `${change.factor} times`) : changeWords(change),
                },
              ]
            : []
        }
        refLines={[{ value: now, axis: 'x', color: tokens.series.console.rule, label: old ? hhmm(now) : 'now' }]}
        series={[...seriesOf(shown, ids, old), ...(band ? [BAND] : [])]}
        marks={(plot) => {
          const names = shown.flatMap((id) => {
            const used = figures[id]
            return used === null || used === undefined ? [] : [{ id, used, text: `${lineName(id)} ${percent(used)}` }]
          })
          return [
            text(placeNames(plot, names, now), {
              key: (l) => l.key,
              x: (l) => l.at,
              y: (l) => l.used,
              text: (l) => l.text,
              dx: (l) => l.dx,
              dy: (l) => l.dy,
              fill: (l) => lineInk(l.key, ids),
              fontSize: NAME_PX,
              anchor: (l) => l.textAnchor,
            }),
          ]
        }}
      />
    </div>
  )
}
