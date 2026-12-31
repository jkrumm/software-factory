import type { AccountLines, AccountsView } from '@software-factory/contract'
import { CartesianChart, type Series, text } from 'basalt-ui/charts'
import { alpha, BASALT } from 'basalt-ui/tokens'
import { useState } from 'react'
import { lineColor, lineInk } from '@/components/kit/line-color'
import { SERIES } from '@/components/kit/series'
import { type LineRow, lineRows, standApart } from '@/lib/account-lines'
import { format } from '@/lib/format'
import { hhmm } from '@/lib/sealed'
import { changeWords, lineName } from '@/lib/subscriptions'
import { useWidth } from '@/lib/width'
import tokens from '@/basalt.tokens'

/** The room the y labels take beside the plot, and the least a shade is wide for "Counts in full again" inside it. */
const Y_LABELS_PX = 40
const FULL_WORDS_PX = 136
const NAME_PX = 11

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
      <CartesianChart
        label="Used of each week"
        height={240}
        naming="legend"
        data={rows}
        x={{ value: (p) => p.at, format: (at) => day(new Date(at).getTime()) }}
        y={{ domain: [0, 100], ticks: [0, 50, 100], format: percent }}
        zones={
          change
            ? [
                {
                  axis: 'x',
                  from: new Date(change.at),
                  to: end,
                  fill: alpha(BASALT.inkMuted, 0.08),
                  label: short && change.factor === 1 ? 'In full' : changeWords(change),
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
          const at = standApart(
            names.map((name) => plot.y(name.used)),
            plot.plotHeight,
          )
          return [
            text(
              names.map((name, i) => ({ ...name, off: (at[i] ?? 0) - plot.y(name.used) })),
              {
                key: (l) => l.id,
                x: () => now,
                y: (l) => l.used,
                text: (l) => l.text,
                dx: -4,
                dy: (l) => l.off,
                fill: (l) => lineInk(l.id, ids),
                fontSize: NAME_PX,
                anchor: 'end',
              },
            ),
          ]
        }}
      />
    </div>
  )
}
