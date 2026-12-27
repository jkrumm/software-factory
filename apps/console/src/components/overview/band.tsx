import type { LimitHourView } from '@software-factory/contract'
import { ArrowRightIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { BandStrip, type BandStripSeries } from 'basalt-ui/charts'
import { cn, vars } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { useMemo } from 'react'
import tokens from '@/basalt.tokens'
import { SERIES } from '@/components/kit/series'
import { Part } from '@/components/overview/part'
import {
  type Band,
  BAND_LABELS,
  BAND_STATES,
  type BandBucket,
  type BandState,
  bandOf,
  correctionWords,
  effectiveKind,
  heldBack,
  type HourCell,
  LIMIT_HUES,
  presentStates,
  proofLines,
  stateWords,
  stretchAt,
} from '@/lib/band'
import { bottleneckFilters, overviewFilters } from '@/lib/filters'
import { bucketName, type Clock as ClockModel, hourName } from '@/lib/now'
import { type Reading, tickWords } from '@/lib/sealed'

const HEIGHT = 32

/** The kind that holds it now is strong, the others quiet; with none named all are strong. */
function shadeOf(present: string | null, state: Exclude<BandState, 'none'>) {
  const strong = presentStates(present)
  const group = strong.length === 0 || strong.includes(state) ? 'limit' : 'limitQuiet'
  return { group, hue: LIMIT_HUES[state] } as const
}

function statesOf(present: string | null, absentLabel: string): (BandStripSeries<BandBucket> & { key: BandState })[] {
  const format = (bucket: BandBucket) => bucket.words
  return BAND_STATES.map((key) => {
    if (key === 'none') return { key, label: absentLabel, color: SERIES.blank, format }
    const { group, hue } = shadeOf(present, key)
    return { key, ...BAND_LABELS[key], color: tokens.series[group][hue], format }
  })
}

interface BandProps {
  clock: ClockModel
  limits: Reading<LimitHourView[]>
  /** the cursor shared with the panes of the clock */
  cursor: string
  gutter: number
  /** false: the stretches open nothing */
  open: boolean
}

function Strip({ band, clock, cursor, gutter, open }: Omit<BandProps, 'limits'> & { band: Band }) {
  const [stretch, setStretch] = useControl(overviewFilters.field.stretch)
  const states = useMemo(() => statesOf(clock.limit, band.absentLabel), [clock.limit, band.absentLabel])
  const selected = open ? band.buckets.find((bucket) => bucket.key === stretch) : undefined
  // the strip paints its buckets evenly across its box, so the box ends where the hours do, not where the axis does
  // the last bucket's end, not the present: an old reading has no bucket for the hours since
  const until = clock.points.at(-1)?.to ?? clock.present
  const ahead = (+clock.end - +until) / (+clock.end - +clock.start)
  return (
    <div
      data-testid="overview-band"
      className="band-ahead"
      style={vars({ '--gutter': `${gutter}px`, '--ahead': `${ahead}` })}
    >
      <BandStrip
        label="What held each hour back"
        data={band.buckets}
        x={{
          value: (bucket) => bucket.from,
          domain: [clock.start, until],
          format: (x) => {
            const bucket = band.buckets.find((candidate) => +candidate.from === +x)
            return bucket ? bucketName(bucket, clock.bucket) : tickWords(new Date(+x), clock.bucket)
          },
          ticks: [],
        }}
        y={{ gutter }}
        height={HEIGHT}
        states={states}
        getBand={(bucket) => ({ state: bucket.state })}
        absentState="none"
        absent="hatched"
        labels
        legend={false}
        cursor={cursor}
        {...(open
          ? {
              selection: {
                selected: selected ? { first: selected, last: selected } : null,
                onSelect: (picked: { first: BandBucket } | null) => setStretch(picked?.first.key ?? ''),
              },
            }
          : {})}
      />
    </div>
  )
}

/** The band under the bars: what held each bucket back. Absent until the first hour has a verdict. */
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
const SWATCHES: Record<keyof typeof tokens.series.limit, readonly [strong: string, quiet: string]> = {
  mini: ['held-mini', 'held-quiet-mini'],
  memory: ['held-memory', 'held-quiet-memory'],
  accounts: ['held-accounts', 'held-quiet-accounts'],
  places: ['held-places', 'held-quiet-places'],
  merge: ['held-merge', 'held-quiet-merge'],
  ci: ['held-ci', 'held-quiet-ci'],
  pace: ['held-pace', 'held-quiet-pace'],
  rest: ['held-rest', 'held-quiet-rest'],
}

/** The causes the card names in words; a word for the rest, so no cause shows a hue without its name. */
const CARD_CAUSES = 3

/** The band under the card's bars: a color per hour, and under it the words of the causes in those hours, so no hue names a cause alone; grey while no hour has a verdict. */
export function BandLine({ buckets, present }: { buckets: readonly BandBucket[] | null; present: string | null }) {
  if (!buckets)
    return (
      <div className="min-h-6">
        <div aria-hidden="true" data-slot="card-band" className="h-1 rounded-full bg-muted" />
      </div>
    )
  const causes = [...new Set(buckets.map(({ state }) => state))].filter(
    // an hour with nothing to do held nothing: the same rule as heldBack, which the legend beside the clock uses
    (state): state is Exclude<BandState, 'none' | 'idle'> => state !== 'none' && state !== 'idle',
  )
  return (
    <div className="flex min-h-6 flex-col gap-1">
      <div aria-hidden="true" data-slot="card-band" className="flex h-1 gap-px overflow-hidden rounded-full">
        {buckets.map(({ key, state }) => {
          if (state === 'none') return <span key={key} data-state={state} className="flex-1 bg-muted" />
          const { group, hue } = shadeOf(present, state)
          return (
            <span key={key} data-state={state} className={cn('flex-1', SWATCHES[hue][group === 'limit' ? 0 : 1])} />
          )
        })}
      </div>
      <ul
        aria-label="What held each hour back"
        className="flex min-w-0 gap-x-3 overflow-hidden text-xs whitespace-nowrap text-muted-foreground"
      >
        {causes.slice(0, CARD_CAUSES).map((state) => {
          const { group, hue } = shadeOf(present, state)
          return (
            <li key={state} className="flex shrink-0 items-center gap-1">
              <span
                aria-hidden
                className={cn('size-2 shrink-0 rounded-sm', SWATCHES[hue][group === 'limit' ? 0 : 1])}
              />
              {BAND_LABELS[state].short}
            </li>
          )
        })}
        {causes.length > CARD_CAUSES ? (
          <li className="shrink-0">more</li>
        ) : null}
      </ul>
    </div>
  )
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
            <p className="text-muted-foreground">What held it back</p>
            <ul aria-label="What held it back" className="flex flex-col gap-1">
              {causes.map(({ state, label, words }) => {
                const { group, hue } = shadeOf(clock.limit, state)
                return (
                  <li key={state} className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className={cn('size-2 shrink-0 rounded-sm', SWATCHES[hue][group === 'limit' ? 0 : 1])}
                    />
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
      nativeButton={false}
      render={<Link to="/bottleneck" {...bottleneckFilters.field.at.link(cell.hour)} />}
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
      <SheetContent title="What held it back">
        {stretch === '' ? null : (
          <Part name="stretch" reading={limits} height={200}>
            {(views) => {
              const band = bandOf(clock.points, views, +clock.readAt)
              const buckets = band ? stretchAt(band, stretch) : []
              if (buckets.length === 0) return <p className="text-muted-foreground">No hour of this stretch is kept.</p>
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
