import type { LimitHourView } from '@software-factory/contract'
import { CartesianChart, chartLabels, type FocusScope, rect, text } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { alpha, BASALT } from 'basalt-ui/tokens'
import { type ReactNode, useMemo } from 'react'
import type tokens from '@/basalt.tokens'
import { SERIES } from '@/components/kit/series'
import { Part } from '@/components/overview/part'
import {
  type Band,
  BAND_LABELS,
  type BandBucket,
  type BandState,
  bandOf,
  heldBack,
  LIMIT_HUES,
  stretches,
} from '@/lib/band'
import { bucketName, type Clock as ClockModel, type ClockPoint } from '@/lib/now'
import { type Reading, tickWords } from '@/lib/sealed'

/** The pane's height: a 16 px lane, with its name over it where no column holds the name. */
const HEIGHT = 30
const NAMED_HEIGHT = 40

const hueOf = (state: Exclude<BandState, 'none'>): string => `var(--basalt-limit-${LIMIT_HUES[state]})`
const tintOf = (color: string): string => `color-mix(in srgb, ${color} 30%, transparent)`
/** The words of a stretch stand this far inside its left edge, px. */
const WORDS_INSET = 4

interface BandProps {
  clock: ClockModel
  limits: Reading<LimitHourView[]>
  /** the cursor shared with the panes of the clock */
  cursor: string
  /** the one focus of the clock: an hour is pointed at in every lane */
  focus: FocusScope<ClockPoint>
  gutter: number
  /** the lane is named in the column left of the plot, else above it */
  beside: boolean
  /** the lane's name, where it is named beside the plot */
  name?: ReactNode
  /** what a click on an hour does in every lane; without it the stretches open nothing */
  selection?: { selected: ClockPoint | null; onSelect: (point: ClockPoint | null | undefined) => void } | undefined
}

interface Piece {
  x1: Date
  x2: Date
  y1: number
  y2: number
  fill: string
}

/** One stretch: its tint and solid foot, or two halves with a solid edge each; an hour nobody judged is an empty track. */
function piecesOf(run: BandBucket[]): Piece[] {
  const [first] = run
  const last = run.at(-1)
  if (!first || !last) return []
  const at = { x1: first.from, x2: last.to }
  if (first.state === 'none') return [{ ...at, y1: 0, y2: 1, fill: alpha(BASALT.inkMuted, 0.08) }]
  const color = hueOf(first.state)
  if (first.second === null || first.second === 'none')
    return [
      { ...at, y1: 0, y2: 1, fill: tintOf(color) },
      { ...at, y1: 0, y2: 0.2, fill: color },
    ]
  const other = hueOf(first.second)
  return [
    { ...at, y1: 0.5, y2: 1, fill: tintOf(color) },
    { ...at, y1: 0.85, y2: 1, fill: color },
    { ...at, y1: 0, y2: 0.5, fill: tintOf(other) },
    { ...at, y1: 0, y2: 0.15, fill: other },
  ]
}

const hoursOf = (run: BandBucket[]): number => run.reduce((sum, bucket) => sum + bucket.hours.length, 0)

/** The words of a stretch, the longest that fits its width; empty: none. A stretch of two causes says neither. */
function wordsIn(run: BandBucket[], width: number): string {
  const [first] = run
  if (!first || first.state === 'none' || first.second !== null) return ''
  const hours = hoursOf(run)
  const { label, short } = BAND_LABELS[first.state]
  const fits = [hours > 1 ? `${label}, ${hours} h` : label, label, short]
  // measured, never guessed by the letter: an hour at 1800 is a few px wider than its longest short word
  return fits.find((words) => chartLabels.width(words, { size: BASALT.text.micro }) + WORDS_INSET <= width) ?? ''
}

function Strip({
  band,
  clock,
  cursor,
  focus,
  gutter,
  beside,
  selection,
  name,
}: Omit<BandProps, 'limits'> & { band: Band }) {
  const runs = useMemo(() => stretches(band), [band])
  const wordsAt = (key: string) => band.buckets.find((bucket) => bucket.key === key)?.words ?? ''
  return (
    <div data-testid="overview-band" className="relative">
      {name}
      <CartesianChart
        label="What limited each hour"
        height={beside ? HEIGHT : NAMED_HEIGHT}
        data={clock.points}
        x={{
          value: (point) => point.from,
          end: (point) => point.to,
          domain: [clock.start, clock.end],
          format: (x) => {
            const point = clock.points.find((candidate) => +candidate.from === +x)
            return point ? bucketName(point, clock.bucket) : tickWords(new Date(+x), clock.bucket)
          },
          ticks: [],
        }}
        // beside the plot the lane is named in the name column, else above the plot
        y={{
          ...(beside ? {} : { title: 'Held back by' }),
          gutter,
          domain: [0, 1],
          ticks: [],
          format: () => '',
        }}
        series={[
          {
            mark: 'custom',
            key: 'held',
            label: 'Held back by',
            legend: false,
            swatch: 'band',
            color: SERIES.blank,
            y: () => 1,
            format: (_value, point) => wordsAt(point.key),
            draw: ({ plot }) => {
              const labels = runs.flatMap((run) => {
                const [first] = run
                const last = run.at(-1)
                if (!first || !last) return []
                const left = plot.x(first.from)
                const right = plot.x(last.to)
                if (left === null || right === null) return []
                const words = wordsIn(run, right - left)
                return words === '' ? [] : [{ at: first.from, words }]
              })
              // a mark takes one fill, so the pieces are drawn a color at a time
              const pieces = Map.groupBy(runs.flatMap(piecesOf), (piece) => piece.fill)
              return [
                ...[...pieces].map(([fill, same]) =>
                  rect(same, {
                    x1: (piece) => piece.x1,
                    x2: (piece) => piece.x2,
                    y1: (piece) => piece.y1,
                    y2: (piece) => piece.y2,
                    fill,
                  }),
                ),
                text(labels, {
                  x: (label) => label.at,
                  y: () => 0.6,
                  text: (label) => label.words,
                  anchor: 'start',
                  dx: WORDS_INSET,
                  fill: BASALT.ink,
                  fontSize: BASALT.text.micro,
                }),
              ]
            },
          },
        ]}
        naming="legend"
        cursor={cursor}
        focus={focus}
        tooltip={false}
        {...(selection ? { selection } : {})}
      />
    </div>
  )
}

/** The lane under the bars: what held each bucket back. Absent until the first hour has a verdict. */
export function BandPane({ limits, ...props }: BandProps) {
  return (
    <Part name="band" reading={limits} height={props.beside ? HEIGHT : NAMED_HEIGHT}>
      {(views, { old }) => {
        const band = bandOf(props.clock.points, views, +props.clock.readAt)
        // an old band loses its colors; its Part says when it was read
        return band ? (
          <div className={cn(old && 'grayscale')}>
            <Strip band={band} {...props} />
          </div>
        ) : null
      }}
    </Part>
  )
}

/** The causes the legend lists. */
const CAUSES_ROOM = 5

/** The swatch of a cause in the legend: the color of its stretches (index.css). */
const SWATCHES: Record<keyof typeof tokens.series.limit, string> = {
  mini: 'held-mini',
  memory: 'held-memory',
  accounts: 'held-accounts',
  places: 'held-places',
  merge: 'held-merge',
  ci: 'held-ci',
  pace: 'held-pace',
  rest: 'held-rest',
}

/** Beside the band: the causes of the window with their hours. */
export function HeldLegend({ clock, limits }: { clock: ClockModel; limits: Reading<LimitHourView[]> }) {
  return (
    <Part name="held" reading={limits} height={HEIGHT} stamp={false}>
      {(views, { old }) => {
        const band = bandOf(clock.points, views, +clock.readAt)
        const causes = band ? heldBack(band).slice(0, CAUSES_ROOM) : []
        if (causes.length === 0) return null
        return (
          <div data-testid="overview-held" className={cn('flex flex-col gap-1 text-sm', old && 'grayscale')}>
            <p className="text-muted-foreground">What limited it</p>
            <ul aria-label="What limited it" className="flex flex-col gap-1">
              {causes.map(({ state, label, words }) => {
                return (
                  <li key={state} className="flex items-center gap-2">
                    <span aria-hidden className={cn('size-2 shrink-0 rounded-sm', SWATCHES[LIMIT_HUES[state]])} />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    <span className="shrink-0 tabular-nums">{words}</span>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      }}
    </Part>
  )
}
