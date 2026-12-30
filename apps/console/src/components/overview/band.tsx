import { EmptyState } from 'basalt-ui/page'
import type { LimitHourView } from '@software-factory/contract'
import { ArrowRightIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { CartesianChart, rect, text } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { alpha, BASALT } from 'basalt-ui/tokens'
import { useMemo } from 'react'
import type tokens from '@/basalt.tokens'
import { SERIES } from '@/components/kit/series'
import { Part } from '@/components/overview/part'
import {
  type Band,
  BAND_LABELS,
  type BandBucket,
  type BandState,
  bandOf,
  correctionWords,
  effectiveKind,
  heldBack,
  type HourCell,
  LIMIT_HUES,
  proofLines,
  stateWords,
  stretchAt,
  stretches,
} from '@/lib/band'
import { bottleneckFilters, overviewFilters } from '@/lib/filters'
import { bucketName, type Clock as ClockModel, hourName } from '@/lib/now'
import { type Reading, tickWords } from '@/lib/sealed'

/** The pane's height: a 16 px lane with its name over it. */
const HEIGHT = 40

const hueOf = (state: Exclude<BandState, 'none'>): string => `var(--basalt-limit-${LIMIT_HUES[state]})`
const tintOf = (color: string): string => `color-mix(in srgb, ${color} 30%, transparent)`
/** A letter of the words in a stretch is about this wide, px. */
const LETTER_PX = 6.5

interface BandProps {
  clock: ClockModel
  limits: Reading<LimitHourView[]>
  /** the cursor shared with the panes of the clock */
  cursor: string
  gutter: number
  /** the lane is named in the column left of the plot, else above it */
  beside: boolean
  /** false: the stretches open nothing */
  open: boolean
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
  return fits.find((words) => words.length * LETTER_PX + 8 <= width) ?? ''
}

function Strip({ band, clock, cursor, gutter, beside, open }: Omit<BandProps, 'limits'> & { band: Band }) {
  const [stretch, setStretch] = useControl(overviewFilters.field.stretch)
  const runs = useMemo(() => stretches(band), [band])
  const selected = open ? (band.buckets.find((bucket) => bucket.key === stretch) ?? null) : null
  return (
    <div data-testid="overview-band">
      <CartesianChart
        label="What limited each hour"
        height={HEIGHT}
        data={band.buckets}
        x={{
          value: (bucket) => bucket.from,
          end: (bucket) => bucket.to,
          domain: [clock.start, clock.end],
          format: (x) => {
            const bucket = band.buckets.find((candidate) => +candidate.from === +x)
            return bucket ? bucketName(bucket, clock.bucket) : tickWords(new Date(+x), clock.bucket)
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
            format: (_value, bucket) => bucket.words,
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
                  dx: 4,
                  fill: BASALT.ink,
                  fontSize: BASALT.text.micro,
                }),
              ]
            },
          },
        ]}
        naming="legend"
        cursor={cursor}
        // the lane's words stand in a box beside the pointer: a label on the mark would lie over the word of a stretch
        {...(open
          ? {
              selection: {
                selected,
                onSelect: (picked: BandBucket | null | undefined) => {
                  const run = picked ? runs.find((one) => one.includes(picked)) : undefined
                  setStretch(run?.[0]?.key ?? '')
                },
              },
            }
          : {})}
      />
    </div>
  )
}

/** The lane under the bars: what held each bucket back. Absent until the first hour has a verdict. */
export function BandPane({ limits, ...props }: BandProps) {
  return (
    <Part name="band" reading={limits} height={HEIGHT}>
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

/** The hours of a bucket that are listed. */
const HOURS_ROOM = 24

function Proof({ bucket }: { bucket: BandBucket }) {
  return (
    <ul className="flex flex-col gap-3">
      {bucket.hours.slice(0, HOURS_ROOM).map((cell) => {
        const kind = cell.view ? effectiveKind(cell.view) : null
        const correction = cell.view ? correctionWords(cell.view) : null
        return (
          <li key={cell.hour} className="flex flex-col gap-0.5">
            <p className="font-medium tabular-nums">
              {hourName(cell.hour)}: {stateWords(cell.state, cell.absent)}
            </p>
            {correction ? <p className="text-sm">{correction}</p> : null}
            {cell.view && kind !== null
              ? proofLines(cell.view).map((line) => (
                  <p key={line} className="text-sm text-muted-foreground tabular-nums">
                    {line}
                  </p>
                ))
              : null}
          </li>
        )
      })}
    </ul>
  )
}

/** The way into the limit's room, to the stretch's first judged hour. */
function RoomLink({ cell }: { cell: HourCell | undefined }) {
  if (!cell) return null
  return (
    <Button
      size="sm"
      variant="secondary"
      className="w-fit"
      render={<Link to="/limits" {...bottleneckFilters.field.at.link(cell.hour)} />}
    >
      <ArrowRightIcon />
      Open this hour
    </Button>
  )
}

/** The stored proof of one stretch of the band, beside the clock. */
export function StretchPanel({ clock, limits }: { clock: ClockModel; limits: Reading<LimitHourView[]> }) {
  const [stretch] = useControl(overviewFilters.field.stretch)
  return (
    <Sheet state={overviewFilters.field.stretch}>
      <SheetContent title="What limited it">
        {stretch === '' ? null : (
          <Part name="stretch" reading={limits} height={200}>
            {(views) => {
              const band = bandOf(clock.points, views, +clock.readAt)
              const buckets = band ? stretchAt(band, stretch) : []
              if (buckets.length === 0) return <EmptyState tier="line" cause="No hour of this stretch is kept." />
              return (
                <div data-testid="stretch-proof" className="flex flex-col gap-3">
                  {buckets.map((bucket) => (
                    <Proof key={bucket.key} bucket={bucket} />
                  ))}
                  <RoomLink cell={buckets.flatMap((bucket) => bucket.hours).find((cell) => cell.state !== 'none')} />
                </div>
              )
            }}
          </Part>
        )}
      </SheetContent>
    </Sheet>
  )
}
