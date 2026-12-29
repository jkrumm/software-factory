import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import {
  CartesianChart,
  ChartCard,
  type ChartPlot,
  type ChartRange,
  type ChartRefLine,
  link,
  rect,
  type Series,
  text,
  useChartFocus,
  useFocusScope,
} from 'basalt-ui/charts'
import { alpha, BASALT } from 'basalt-ui/tokens'
import { Section } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { Status } from 'basalt-ui/ui/status'
import { Fragment, useMemo, useRef, use } from 'react'
import type { ChangeView, LimitHourView } from '@software-factory/contract'
import { SERIES } from '@/components/kit/series'
import type { Hours } from '@/lib/hours'
import { BandPane, HeldLegend, StretchPanel } from '@/components/overview/band'
import { ChangeList } from '@/components/overview/change-list'
import { useHours } from '@/components/overview/hours'
import { Part } from '@/components/overview/part'
import { ChangePoints } from '@/components/overview/points'
import { NAME_WIDTH, Products, TRAIL_ROOM, TRAIL_WIDTH } from '@/components/overview/products'
import { PaneContext, useRoomPhone } from '@/lib/pane'
import { overviewFilters } from '@/lib/filters'
import {
  bucketName,
  type Clock as ClockModel,
  clockLine,
  clockTicks,
  type ClockPoint,
  hatch,
  mean,
  pointAt,
  pointWords,
  scaleTicks,
} from '@/lib/now'
import { peekOf } from '@/lib/peek'
import { popupOpen } from '@/lib/shortcuts'
import type { PlanLine, ProductsTable } from '@/lib/now-products'
import { hhmm, type Reading, tickWords } from '@/lib/sealed'
import { STATE_LABELS } from '@software-factory/contract'

/** One cursor and one gutter for the three panes, so an hour is one column in each. */
/** Whether the pressed bucket lies outside a stretch this clock draws; one of another window marks nothing here. */
function isBeside(
  marked: Hours | null,
  point: ClockPoint | null | undefined,
  clock: { start: Date; end: Date },
): boolean {
  if (!marked) return false
  const from = Date.parse(marked.from)
  const to = Date.parse(marked.to)
  if (to <= +clock.start || from >= +clock.end) return false
  return !point || +point.from < from || +point.from >= to
}

const CURSOR = 'overview-clock'
const GUTTER = 44
const HEIGHT = 360

type PaneKey = 'shipped' | 'atWork' | 'queued'
/** What shipped is read bar by bar and takes the most height, the two others are read for their course. */
const PANES: readonly { key: PaneKey; title: string; grow: string }[] = [
  { key: 'shipped', title: 'Shipped', grow: 'grow-7' },
  { key: 'atWork', title: STATE_LABELS.atWork, grow: 'grow-4' },
  { key: 'queued', title: STATE_LABELS.queued, grow: 'grow-5' },
]
/** The label at now stands in the first pane: the tallest bar stays under it. */
const HEADROOM = 1.15

/** A bar leaves this share of its bucket free at each side. */
const GAP = 0.1

/** The bars stand on the panes' one time axis (a `bar` series has a band axis of its own), so an hour is one column in all three. */
const bars = (title: string): Series<ClockPoint> => ({
  mark: 'custom',
  key: 'shipped',
  label: title,
  legend: false,
  swatch: 'band',
  color: SERIES.bar,
  y: (point) => point.shipped,
  // the bucket that still runs will grow: it is drawn lighter
  draw: ({ rows, ink }) =>
    [false, true].map((running) =>
      rect(
        // a click on a mark is proposed by its row's `datum`
        rows.filter((point) => point.running === running && point.shipped > 0).map((datum) => ({ datum })),
        {
          x1: ({ datum: { from, to } }) => new Date(+from + GAP * (+to - +from)),
          x2: ({ datum: { from, to } }) => new Date(+to - GAP * (+to - +from)),
          y1: () => 0,
          y2: ({ datum }) => datum.shipped,
          fill: ink(),
          fillOpacity: running ? 0.5 : 1,
        },
      ),
    ),
})

const seriesOf = ({ key, title }: (typeof PANES)[number]): Series<ClockPoint> =>
  key === 'shipped'
    ? bars(title)
    : {
        mark: 'line',
        key,
        label: title,
        legend: false,
        color: SERIES.quiet,
        curve: 'monotone',
        area: 'fade',
        format: mean,
        y: (point) => point[key],
      }

interface UnderTheClock {
  readArgs: string[]
  products: Reading<ProductsTable>
  plans: Reading<Record<string, PlanLine[]>>
}

export function ClockChart({
  clock,
  old,
  limits,
  changes,
  under,
  mark,
}: {
  clock: ClockModel
  old: boolean
  limits: Reading<LimitHourView[]>
  changes: Reading<ChangeView[]>
  /** the product rows of the Overview's clock; without them it is the stretch beside a change, where nothing opens */
  under?: UnderTheClock
  /** the change that stretch is around: ringed, and the line under the clock reads its bucket */
  mark?: { id: string; at: string }
}) {
  const compact = !under
  const [kept_, setAt] = useControl(overviewFilters.field.at)
  const [changeOpen] = useControl(overviewFilters.field.change)
  const [bandOpen] = useControl(overviewFilters.field.stretch)
  const { points, bucket, start, end, readAt } = clock
  const marked = mark ? Date.parse(mark.at) : null
  const around = marked === null ? undefined : points.find((point) => +point.from <= marked && marked < +point.to)
  const at = compact ? (around?.key ?? '') : kept_
  // one focus for the clock and the product rows: an hour is pointed at in both, and a hover renders no table
  const scope = useFocusScope(points, {
    announce: (point) => `${bucketName(point, bucket)}: ${pointWords(point)}`,
  })
  const focus = useChartFocus(scope)
  const phone = useRoomPhone()
  // under the clock stand the rows of the products: the axis gutter is their name column, the right side their figures
  // beside a chat a narrow pane keeps the plot wide: the legend's column goes
  const pane = use(PaneContext)
  const beside = !compact && !phone && (pane === null || pane >= 700)
  // the rows under the clock take their name column as the gutter at any pane width, so a bar and a column meet
  const gutter = compact || phone ? GUTTER : NAME_WIDTH
  const kept = at === '' ? null : pointAt(clock, at)
  const open = (point: ClockPoint | null | undefined) => setAt(point?.key ?? '')
  const navigate = useNavigate()
  // a bar of what shipped opens the list it counted; the other panes keep the hour open here
  const listed = (point: ClockPoint) => ({ to: '/results' as const, search: point.counted })
  const panesRef = useRef<HTMLDivElement>(null)
  const [hours, setHours] = useHours()
  // a press that began by touch marks and opens nothing; nor does one beside a marked stretch, which only ends it.
  // Enter on a focused bucket keeps it open here, where a click on a shipped bar leaves for its list
  const press = useRef<{ touch: boolean; marked: Hours | null; set: boolean; key: boolean }>({
    touch: false,
    marked: null,
    set: false,
    key: false,
  })
  const range: ChartRange<Date> | undefined = compact
    ? undefined
    : {
        value: hours && { from: new Date(hours.from), to: new Date(hours.to) },
        // whole buckets: the one an instant falls in
        snap: (x) => {
          const point = points.find((one) => +one.from <= +x && +x < +one.to) ?? points.at(-1)
          return point ? { from: point.from, to: point.to } : { from: x, to: x }
        },
        onChange: (value) => {
          press.current.set = press.current.touch
          setHours(value && { from: value.from.toISOString(), to: value.to.toISOString() })
        },
      }
  // Escape ends it from anywhere on the page, unless a panel over the page takes the key
  // neither prevented nor stopped: the peek and the drawer listen for the same key
  const peeking = useRouterState({ select: (state) => peekOf(state.location.search) !== null })
  useHotkey(
    'Escape',
    () => {
      if (!popupOpen()) setHours(null)
    },
    {
      enabled: !compact && hours !== null && !peeking && changeOpen === '' && bandOpen === '',
      preventDefault: false,
      stopPropagation: false,
    },
  )
  const panes = useMemo(
    () =>
      PANES.map((pane) => {
        const most = Math.max(0, ...points.map((point) => point[pane.key]))
        const all = scaleTicks(pane.key === 'shipped' ? most * HEADROOM : most)
        // a flat pane has room for its two ends
        const scale = pane.key === 'shipped' ? all : [0, all.at(-1) ?? 1]
        return { ...pane, scale, top: scale.at(-1) ?? 1, series: [seriesOf(pane)] }
      }),
    [points],
  )
  // a stretch around a change is under a day whatever its buckets, so its axis names hours as a day's does
  const axis = compact && bucket === '3h' ? 'hour' : bucket
  // an hour that already stands behind now is not named again ahead of it
  const ticks = useMemo(
    () =>
      clockTicks({ start, end, bucket: axis }).filter(
        (at, i, all) => all.findIndex((other) => tickWords(other, axis) === tickWords(at, axis)) === i,
      ),
    [start, end, axis],
  )
  // the reading ended here: what came after is hatched, never a zero
  const unknown = { from: readAt, to: clock.present }
  const now = old ? null : readAt
  return (
    <div
      ref={panesRef}
      className="flex min-w-0 flex-col gap-2"
      onPointerDownCapture={(event) => {
        press.current = { touch: event.pointerType === 'touch', marked: hours, set: false, key: false }
      }}
      // a tap that set the hour ends here: the blocks of now leave from above the clock before its click is dispatched,
      // which then lands on whatever moved under the finger
      onTouchEnd={(event) => {
        if (press.current.set) event.preventDefault()
      }}
      onKeyDownCapture={() => {
        press.current = { touch: false, marked: null, set: false, key: true }
      }}
    >
      {/* low on a narrow column, so the whole clock stands on the first screen of a small desk under the belt; the points
          and the band over the panes take their own height */}
      <div className="flex h-84 flex-col @wide:h-144">
        <ChartCard
          title="Clock"
          subtitle={{ hour: 'by the hour', '3h': 'by 3 hours', day: 'by the day' }[bucket]}
          headingLevel={2}
          flat
          height="fill"
          chart={() => (
            <div className={cn('relative flex h-full min-w-0 flex-col', beside && TRAIL_ROOM)}>
              {beside ? (
                <div className={cn('absolute inset-y-0 right-0 flex flex-col justify-center pl-6', TRAIL_WIDTH)}>
                  <HeldLegend clock={clock} limits={limits} />
                </div>
              ) : null}
              {phone && !compact ? null : (
                <Part name="changes" reading={changes} height={68} className="shrink-0">
                  {(views, { old: stale }) => (
                    <div className={cn(stale && 'grayscale')}>
                      <ChangePoints changes={views} clock={clock} gutter={gutter} mark={mark?.id} />
                    </div>
                  )}
                </Part>
              )}
              {panes.map(({ key, title, grow, scale, top, series }, index) => (
                <Fragment key={key}>
                  <div className={cn('min-h-0 min-w-0 basis-0', grow)}>
                    <CartesianChart
                      label={`${title}, ${{ hour: 'by the hour', '3h': 'by 3 hours', day: 'by the day' }[bucket]}`}
                      height="fill"
                      data={points}
                      x={{
                        value: (point) => point.at,
                        domain: [start, end],
                        format: (x) => {
                          const point = points.find((candidate) => +candidate.at === +x)
                          return point ? bucketName(point, bucket) : hhmm(+x)
                        },
                        ...(index < PANES.length - 1
                          ? { ticks: [] }
                          : { ticks, tickFormat: (x: Date) => tickWords(x, axis) }),
                      }}
                      y={{ title, gutter, domain: [0, top], ticks: scale }}
                      series={series}
                      // the axis names the one series of its pane
                      naming="legend"
                      cursor={CURSOR}
                      focus={scope}
                      // the line under the clock reads the bucket for all three
                      tooltip={false}
                      {...(range ? { range } : {})}
                      {...(compact
                        ? {}
                        : {
                            selection: {
                              selected: kept,
                              onSelect: (point: ClockPoint | null | undefined) => {
                                if (press.current.touch || isBeside(press.current.marked, point, { start, end })) return
                                if (key === 'shipped' && !press.current.key && point && point.shipped > 0)
                                  void navigate(listed(point))
                                else open(point)
                              },
                            },
                          })}
                      // the dates ahead stand as rules; their names are under the chart, never over a bar
                      refLines={clock.rules
                        .map((rule): ChartRefLine => ({
                          value: rule.at,
                          axis: 'x',
                          color: rule.needsHim ? SERIES.warn : SERIES.quiet,
                          dashed: true,
                        }))
                        .concat(
                          now
                            ? { value: now, axis: 'x', color: SERIES.ink, ...(index === 0 ? { label: hhmm(now) } : {}) }
                            : [],
                        )}
                      zones={
                        old
                          ? [
                              {
                                axis: 'x',
                                ...unknown,
                                fill: alpha(BASALT.inkMuted, 0.06),
                              },
                            ]
                          : []
                      }
                      marks={(plot: ChartPlot<ClockPoint>) =>
                        old
                          ? [
                              link(
                                hatch(unknown, { start, end, width: plot.plotWidth, height: plot.plotHeight, top }),
                                {
                                  x1: (s) => s.x1,
                                  y1: (s) => s.y1,
                                  x2: (s) => s.x2,
                                  y2: (s) => s.y2,
                                  stroke: alpha(BASALT.inkMuted, 0.35),
                                },
                              ),
                              // a zone drops or moves a label its stretch is too narrow for, so the words end at the plot's edge
                              ...(index === 0
                                ? [
                                    text([{ x: clock.present, y: top }], {
                                      x: (label) => label.x,
                                      y: (label) => label.y,
                                      text: () => 'not known',
                                      anchor: 'end',
                                      dx: -4,
                                      dy: 12,
                                      fill: BASALT.ink,
                                      fontSize: BASALT.text.micro,
                                    }),
                                  ]
                                : []),
                            ]
                          : []
                      }
                    />
                  </div>
                  {index === 0 ? (
                    <div className="shrink-0">
                      <BandPane clock={clock} limits={limits} cursor={CURSOR} gutter={gutter} open={!compact} />
                    </div>
                  ) : null}
                </Fragment>
              ))}
            </div>
          )}
        />
      </div>
      {/* the small clock and the phone's have no room beside them: a run too narrow for its word is named here */}
      {compact || phone ? (
        <div className="max-w-sm">
          <HeldLegend clock={clock} limits={limits} />
        </div>
      ) : null}
      {/* one line where it fits: what the pointed hour holds, then the dates ahead by name */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <p data-testid="overview-hour" className="min-h-5 text-sm text-muted-foreground tabular-nums">
          {/* a stretch has its figures in the head: the line says only what is pointed at */}
          {focus.readout(
            !compact && hours && at === '' ? '' : clockLine(clock, at),
            (point) => `${bucketName(point, bucket)}: ${pointWords(point)}`,
          )}
          {!compact && kept && focus.index === null && kept.shipped > 0 ? (
            <>
              {' '}
              <Link
                {...listed(kept)}
                className="inline-flex min-h-6 items-center rounded-sm underline focus-ring pointer-coarse:min-h-11"
              >
                See what shipped
              </Link>
            </>
          ) : null}
        </p>
        {/* what is still to come is no matter of past hours */}
        {!compact && !hours && clock.next.length > 0 ? (
          <ul data-testid="overview-next" aria-label="Dates ahead" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {clock.next.map((date) => (
              <li key={`${date.at.toISOString()} ${date.words}`}>
                {date.needsHim ? (
                  <Status tone="warn">{date.words}</Status>
                ) : (
                  <span className="text-muted-foreground tabular-nums">{date.words}</span>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {under && (
        <Products reading={under.products} readArgs={under.readArgs} scope={scope} phone={phone} plans={under.plans} />
      )}
      {phone && !compact && !hours ? (
        <Part name="changed" reading={changes} height={120}>
          {(views) => {
            const inside = views.filter((change) => +new Date(change.at) >= +start)
            return inside.length === 0 ? null : (
              <Section title="Changed on the machine">
                <ChangeList changes={inside} label="Changed on the machine" />
              </Section>
            )
          }}
        </Part>
      ) : null}
      {compact ? null : (
        <>
          <StretchPanel clock={clock} limits={limits} />
        </>
      )}
    </div>
  )
}

/** What shipped, what held each hour back, who was at work and what was queued, on one time axis, and the products under it. */
export function Clock({
  reading,
  limits,
  changes,
  readArgs,
  products,
  plans,
}: {
  reading: Reading<ClockModel>
  limits: Reading<LimitHourView[]>
  changes: Reading<ChangeView[]>
} & UnderTheClock) {
  return (
    <div data-testid="overview-clock" data-shot="overview-clock" className="@container min-w-0">
      <Part name="clock" reading={reading} height={HEIGHT}>
        {(clock, { old }) => (
          <ClockChart clock={clock} old={old} limits={limits} changes={changes} under={{ readArgs, products, plans }} />
        )}
      </Part>
    </div>
  )
}
