import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { cn, vars } from 'basalt-ui/core/cn'
import {
  CartesianChart,
  ChartCard,
  type ChartPlot,
  type ChartRange,
  link,
  type SlotSeries,
  text,
  useChartFocus,
  useFocusScope,
} from 'basalt-ui/charts'
import { alpha, BASALT, groupTokens } from 'basalt-ui/tokens'
import { Section } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { Button } from 'basalt-ui/ui/button'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { Status, Swatch } from 'basalt-ui/ui/status'
import { CaretDownIcon } from '@phosphor-icons/react'
import { Fragment, type ReactNode, useMemo, useRef, useState } from 'react'
import { NOW_WORDS, STATE_LABELS, type ChangeView, type LimitHourView } from '@software-factory/contract'
import { SERIES } from '@/components/kit/series'
import type { Hours } from '@/lib/hours'
import { BandPane, HeldLegend } from '@/components/overview/band'
import tokens from '@/basalt.tokens'
import { hoverWords } from '@/lib/band'
import { ChangeList } from '@/components/fast/change-list'
import { useHours } from '@/components/overview/hours'
import { Part } from '@/components/overview/part'
import { ChangePoints } from '@/components/overview/points'
import { useHeldHour } from '@/components/held-hour'
import { CURSOR, NAME_WIDTH, Products, TRAIL_WIDTH } from '@/components/overview/products'
import { holdHour, releaseHour } from '@/lib/held-hour'
import { useRoomPhone } from '@/lib/pane'
import { overviewFilters } from '@/lib/filters'
import {
  bucketName,
  type Clock as ClockModel,
  clockLine,
  clockTicks,
  type ClockPoint,
  hatch,
  hourWords,
  mean,
  percent,
  pointAt,
  scaleTicks,
} from '@/lib/now'
import { peekOf } from '@/lib/peek'
import { popupOpen } from '@/lib/shortcuts'
import type { PlanLine, ProductsTable } from '@/lib/now-products'
import { hhmm, type Reading, tickWords } from '@/lib/sealed'

const TITLES = {
  '24h': 'The last 24 hours',
  '7d': 'The last 7 days',
  '14d': 'The last 14 days',
  '30d': 'The last 30 days',
} as const

/** The bucket that ran and took another ship since the last read; a first read is none. */
function useFall(points: readonly ClockPoint[]): { at: Date; seq: number } | null {
  const last = points.at(-1)
  const key = last?.running ? last.key : ''
  const shipped = last?.shipped ?? 0
  const [seen, setSeen] = useState({ key, shipped, fall: null as { at: Date; seq: number } | null })
  if (seen.key !== key || seen.shipped !== shipped) {
    const more = last && seen.key === key && shipped > seen.shipped
    setSeen({
      key,
      shipped,
      fall: more ? { at: new Date((+last.from + +last.until) / 2), seq: (seen.fall?.seq ?? 0) + 1 } : seen.fall,
    })
  }
  return seen.fall
}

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

const GUTTER = 44
/** The room the clock keeps before its data: its lanes. */
const HEIGHT = 420

/** The panes of the clock, top to bottom: what shipped takes the most height. */
const PANE_HEIGHT = { shipped: 112, atWork: 96, load: 74, queued: 80 } as const
/** A bar leaves the usual day's line this share of the headroom. */
const HEADROOM = 1.15

type PaneKey = keyof typeof PANE_HEIGHT
type FigureKey = Exclude<PaneKey, 'load'>
const PANE_TITLES: Record<PaneKey, string> = {
  shipped: 'Shipped',
  atWork: STATE_LABELS.atWork,
  load: 'Load',
  queued: STATE_LABELS.queued,
}
/** The panes on a phone before More, and beside a change. */
const PHONE_PANES: PaneKey[] = ['shipped', 'atWork']
const SMALL_PANES: PaneKey[] = ['shipped', 'atWork', 'queued']
const PANES: PaneKey[] = ['shipped', 'atWork', 'load', 'queued']
/** A machine keeps its hue in the lane and beside it. */
const MACHINE_HUES = [tokens.series.console.s1, tokens.series.console.s2, tokens.series.console.s3]
const hueOfMachine = (i: number) => MACHINE_HUES[i % MACHINE_HUES.length] ?? SERIES.quiet
const console_ = groupTokens('console', tokens.series.console)
const DOTS = [console_.s1, console_.s2, console_.s3]
/** How many changes on the machine the phone lists before the sheet. */
const CHANGED_ROOM = 3

const LANE_NAME = 'pointer-events-none absolute top-1/2 left-0 -translate-y-1/2 text-xs text-muted-foreground'

const usualOf = (key: PaneKey): ((point: ClockPoint) => number | null) | null =>
  key === 'shipped' ? (point) => point.usualShipped : key === 'atWork' ? (point) => point.usualAtWork : null

/** What shipped is a count and stands as bars; a mean over an hour is a straight line through the hours' middles. */
function seriesOf(key: FigureKey, hasUsual: boolean): SlotSeries<ClockPoint>[] {
  const usual = usualOf(key)
  const own: SlotSeries<ClockPoint> =
    key === 'shipped'
      ? {
          mark: 'bar',
          key,
          label: PANE_TITLES[key],
          legend: false,
          color: SERIES.bar,
          y: (point) => point.shipped,
          // the bucket that still runs will grow: it is drawn lighter
          opacity: (point) => (point.running ? 0.5 : 1),
        }
      : {
          mark: 'line',
          key,
          label: PANE_TITLES[key],
          legend: false,
          color: SERIES.quiet,
          curve: 'linear',
          ...(key === 'atWork' ? { area: 'fade' as const } : {}),
          format: mean,
          y: (point) => point[key],
        }
  if (!usual || !hasUsual) return [own]
  return [
    own,
    {
      mark: 'line',
      curve: 'linear',
      key: `usual-${key}`,
      label: 'the usual day',
      legend: false,
      // behind the figure, and quieter than the faint ink
      color: SERIES.usual,
      behind: true,
      weight: 'quiet',
      dash: true,
      format: mean,
      y: usual,
    },
  ]
}

/** One line a machine: its load as a share of its limit. */
const loadSeries = (machines: ClockModel['machines']): SlotSeries<ClockPoint>[] =>
  machines.map((machine, i) => ({
    mark: 'line',
    curve: 'linear',
    key: `load-${machine.key}`,
    label: machine.name,
    legend: false,
    color: hueOfMachine(i),
    format: percent,
    y: (point) => point.load[i] ?? null,
  }))

/** A pane's scale and series. A flat pane has room for its two ends. */
function paneOf(key: PaneKey, clock: ClockModel, hasUsual: boolean) {
  const { points, machines } = clock
  if (key === 'load') {
    const top = Math.ceil(Math.max(1, ...points.flatMap((point) => point.load.map((share) => share ?? 0))) * 2) / 2
    return { key, scale: [...new Set([0, 1, top])], top, series: loadSeries(machines), format: percent }
  }
  const usual = usualOf(key)
  const most = Math.max(0, ...points.map((point) => Math.max(point[key], (hasUsual && usual?.(point)) || 0)))
  const all = scaleTicks(key === 'shipped' ? most * HEADROOM : most)
  const scale = key === 'shipped' ? all : [0, all.at(-1) ?? 1]
  return { key, scale, top: scale.at(-1) ?? 1, series: seriesOf(key, hasUsual), format: mean }
}

/** A lane and, beside it, its value now: the column of its own keeps a lane's focus ring at its plot. */
function Lane({ beside, value, children }: { beside: boolean; value?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0">
      <div className="relative min-w-0 flex-1">{children}</div>
      {beside ? (
        <div className={cn('flex shrink-0 flex-col justify-center pl-4 text-xs tabular-nums', TRAIL_WIDTH)}>
          {value}
        </div>
      ) : null}
    </div>
  )
}

/** The value of a lane now; load says it for each machine. */
function NowValue({ pane, clock }: { pane: PaneKey; clock: ClockModel }) {
  if (pane === 'load')
    return (
      <>
        {clock.machines.map((machine, i) => (
          <p key={machine.key} className="flex items-center gap-2">
            <Swatch color={DOTS[i % DOTS.length] ?? BASALT.inkMuted} className="shrink-0" />
            <span className="min-w-0 truncate">{machine.name}</span>
            <span className="ml-auto shrink-0 font-medium">{machine.now === null ? '-' : percent(machine.now)}</span>
          </p>
        ))}
        {clock.machines.every((machine) => machine.now === null) ? (
          <p className="text-muted-foreground">now: not read</p>
        ) : null}
      </>
    )
  const last = clock.points.at(-1)
  const hours = Math.max(1, (+clock.readAt - +clock.start) / 3_600_000)
  const shipped = clock.points.reduce((sum, point) => sum + point.shipped, 0) / hours
  const value = pane === 'shipped' ? shipped : (last?.[pane] ?? 0)
  return (
    <p className="text-sm text-muted-foreground">
      <span className="font-medium text-foreground">{mean(value)}</span>{' '}
      {{ shipped: 'an hour', atWork: NOW_WORDS.atWork.word, queued: NOW_WORDS.queued.word }[pane]}
    </p>
  )
}

/** The newest changes on the machine, the rest in a sheet: a day of them would be most of a phone's page. */
function Changed({ changes }: { changes: readonly ChangeView[] }) {
  const [all, setAll] = useState(false)
  const rest = changes.length - CHANGED_ROOM
  return (
    <Section title="Changed on the machine">
      <ChangeList changes={changes.slice(0, CHANGED_ROOM)} label="Changed on the machine" />
      {rest > 0 ? (
        <Button size="sm" variant="secondary" className="w-fit" onClick={() => setAll(true)}>
          <CaretDownIcon />
          {rest} more
        </Button>
      ) : null}
      <Sheet open={all} onOpenChange={setAll}>
        <SheetContent title="Changed on the machine">
          {all ? <ChangeList changes={changes} label="All machine changes" /> : null}
        </SheetContent>
      </Sheet>
    </Section>
  )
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
  const { points, bucket, start, end, readAt } = clock
  const marked = mark ? Date.parse(mark.at) : null
  const around = marked === null ? undefined : points.find((point) => +point.from <= marked && marked < +point.to)
  const at = compact ? (around?.key ?? '') : kept_
  // one focus for the clock and the product rows: an hour is pointed at in both, and a hover renders no table
  const limitWords = hoverWords(points, limits, +readAt)
  const wordsAt = (point: ClockPoint) =>
    `${bucketName(point, bucket)}: ${hourWords(point, clock.machines, limitWords.get(point.key) ?? null)}`
  const scope = useFocusScope(points, { announce: wordsAt })
  const focus = useChartFocus(scope)
  const phone = useRoomPhone()
  // under the clock stand the rows of the products: the axis gutter is their name column, the right side their figures
  const beside = !compact && !phone
  const gutter = compact || phone ? GUTTER : NAME_WIDTH
  const kept = at === '' ? null : pointAt(clock, at)
  const navigate = useNavigate()
  const held = useHeldHour()
  // an hour opens what came out of it, and stays marked while he reads there
  const listed = (point: ClockPoint) => ({ to: '/results' as const, search: point.counted })
  const open = (point: ClockPoint) => {
    holdHour({ from: point.from, to: point.to })
    void navigate(listed(point))
  }
  const [hours, setHours] = useHours()
  // a press that began by touch marks and opens nothing; nor does one beside a marked stretch, which only ends it
  const press = useRef<{ touch: boolean; marked: Hours | null; set: boolean }>({
    touch: false,
    marked: null,
    set: false,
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
      enabled: !compact && hours !== null && !peeking && changeOpen === '',
      preventDefault: false,
      stopPropagation: false,
    },
  )
  // the Overview marks the held hour, so Escape lets it go here too, after everything that takes the key first
  useHotkey(
    'Escape',
    () => {
      if (!popupOpen()) releaseHour()
    },
    {
      enabled: !compact && held !== null && hours === null && !peeking && changeOpen === '',
      preventDefault: false,
      stopPropagation: false,
    },
  )
  const hasUsual = points.some((point) => point.usualShipped !== null)
  const [more, setMore] = useState(false)
  const folded = phone && !compact && !more
  const keys = compact ? SMALL_PANES : folded ? PHONE_PANES : PANES
  const drawn = keys.filter((key) => key !== 'load' || clock.machines.length > 0)
  const panes = useMemo(() => drawn.map((key) => paneOf(key, clock, hasUsual)), [drawn, clock, hasUsual])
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
  const unknown = { from: readAt, to: end }
  // the change that just shipped into the running bucket, told apart from a fresh load
  const falling = useFall(points)
  const words = { hour: 'by the hour', '3h': 'by 3 hours', day: 'by the day' }[bucket]
  const selection = compact
    ? undefined
    : {
        selected: kept,
        onSelect: (point: ClockPoint | null | undefined) => {
          if (press.current.touch || isBeside(press.current.marked, point, { start, end })) return
          if (point) open(point)
          else setAt('')
        },
      }
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      onPointerDownCapture={(event) => {
        press.current = { touch: event.pointerType === 'touch', marked: hours, set: false }
      }}
      // a tap that set the hour ends here: the blocks of now leave from above the clock before its click is dispatched,
      // which then lands on whatever moved under the finger
      onTouchEnd={(event) => {
        if (press.current.set) event.preventDefault()
      }}
      onKeyDownCapture={() => {
        press.current = { touch: false, marked: null, set: false }
      }}
    >
      <ChartCard
        title={TITLES[clock.window]}
        headingLevel={2}
        flat
        // as tall as its lanes, not a share of its width
        height="fill"
        chart={() => (
          <div className="flex min-w-0 flex-col">
            {/* one line in the head: what is pointed at, else the dates ahead by name */}
            <div className="flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground tabular-nums">
              <p data-testid="overview-hour">
                {/* a stretch has its figures in the head: the line says only what is pointed at */}
                {focus.readout(at !== '' || compact ? clockLine(clock, at) : '', wordsAt)}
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
              {!compact && !hours && focus.index === null && at === '' && clock.next.length > 0 ? (
                <ul data-testid="overview-next" aria-label="Dates ahead" className="flex flex-wrap gap-x-4 gap-y-1">
                  <li>Next:</li>
                  {clock.next.map((date) => (
                    <li key={`${date.at.toISOString()} ${date.words}`}>
                      {date.needsHim ? <Status tone="warn">{date.words}</Status> : date.words}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <div className="flex min-w-0 flex-col">
              {phone && !compact ? null : (
                <Lane beside={beside}>
                  <Part name="changes" reading={changes} height={28}>
                    {(views, { old: stale }) => (
                      <div className={cn(stale && 'grayscale')}>
                        <ChangePoints changes={views} clock={clock} gutter={gutter} beside={beside} mark={mark?.id} />
                      </div>
                    )}
                  </Part>
                </Lane>
              )}
              {panes.map(({ key, scale, top, series, format }, index) => (
                <Fragment key={key}>
                  <Lane beside={beside} value={<NowValue pane={key} clock={clock} />}>
                    <div className="relative min-w-0" data-clock={key}>
                      {beside ? (
                        <p className={LANE_NAME}>
                          {PANE_TITLES[key]}
                          {key === 'load' ? <span className="block">of its limit</span> : null}
                          {key === 'shipped' && hasUsual ? <span className="block">dashed: the usual day</span> : null}
                        </p>
                      ) : null}
                      {key === 'shipped' && falling ? (
                        <span
                          aria-hidden
                          key={falling.seq}
                          data-testid="shipped-fall"
                          className="overview-fall pointer-events-none absolute top-0 size-2 rounded-sm bg-foreground"
                          style={vars({
                            '--fall-x': `calc(${gutter}px + (100% - ${gutter}px) * ${(+falling.at - +start) / (+end - +start)} - 4px)`,
                            '--fall': `${PANE_HEIGHT.shipped - 40}px`,
                          })}
                        />
                      ) : null}
                      <CartesianChart
                        label={`${PANE_TITLES[key]}, ${words}`}
                        height={PANE_HEIGHT[key]}
                        data={points}
                        x={{
                          value: (point) => point.from,
                          end: (point) => point.until,
                          domain: [start, end],
                          format: (x) => {
                            const point = points.find((candidate) => +candidate.from === +x)
                            return point ? bucketName(point, bucket) : hhmm(+x)
                          },
                          ...(index < panes.length - 1
                            ? { ticks: [] }
                            : { ticks, tickFormat: (x: Date) => tickWords(x, axis) }),
                        }}
                        y={{
                          // beside the plot the lane is named in the name column, over the products; else above the plot
                          ...(beside ? {} : { title: PANE_TITLES[key] }),
                          gutter,
                          domain: [0, top],
                          ticks: scale,
                          format,
                        }}
                        series={series}
                        // the axis names the one series of its pane
                        naming="legend"
                        cursor={CURSOR}
                        focus={scope}
                        // one hover for every lane: the line over them says the hour
                        tooltip={false}
                        {...(range ? { range } : {})}
                        {...(selection ? { selection } : {})}
                        // the hour he pointed at last keeps a thin rule
                        refLines={[
                          ...(held
                            ? [
                                {
                                  value: new Date((+held.from + +held.to) / 2),
                                  axis: 'x' as const,
                                  color: SERIES.faint,
                                },
                              ]
                            : []),
                          // the limit itself
                          ...(key === 'load' ? [{ value: 1, color: SERIES.warn, dashed: true }] : []),
                        ]}
                        zones={old ? [{ axis: 'x', ...unknown, fill: alpha(BASALT.inkMuted, 0.06) }] : []}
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
                                      text([{ x: end, y: top }], {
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
                  </Lane>
                  {/* no column beside a phone's lane: the machines' lines take their key under it */}
                  {key === 'load' && phone && !compact ? (
                    <div className="text-xs tabular-nums" data-testid="overview-load-key">
                      <NowValue pane={key} clock={clock} />
                    </div>
                  ) : null}
                  {index === 0 ? (
                    <Lane beside={beside}>
                      <BandPane
                        clock={clock}
                        limits={limits}
                        cursor={CURSOR}
                        focus={scope}
                        gutter={gutter}
                        beside={beside}
                        selection={selection}
                        name={beside ? <p className={LANE_NAME}>Held back by</p> : null}
                      />
                    </Lane>
                  ) : null}
                </Fragment>
              ))}
              {clock.loadUnread && !compact && !folded ? (
                <p data-testid="overview-load-unread" className="text-xs text-muted-foreground">
                  Load: not read
                </p>
              ) : null}
            </div>
            {folded ? (
              <Button size="sm" variant="secondary" className="w-fit" onClick={() => setMore(true)}>
                <CaretDownIcon />
                More: load and queued
              </Button>
            ) : null}
            {/* the products stand on the lanes' own time axis, in the one card */}
            {under && (
              <Products
                reading={under.products}
                readArgs={under.readArgs}
                scope={scope}
                phone={phone}
                plans={under.plans}
              />
            )}
          </div>
        )}
      />
      {/* the small clock and the phone's have no room beside them: a run too narrow for its word is named here */}
      {compact || phone ? (
        <div className="max-w-sm">
          <HeldLegend clock={clock} limits={limits} />
        </div>
      ) : null}
      {phone && !compact && !hours ? (
        <Part name="changed" reading={changes} height={120}>
          {(views) => {
            const inside = views.filter((change) => +new Date(change.at) >= +start)
            return inside.length === 0 ? null : <Changed changes={inside} />
          }}
        </Part>
      ) : null}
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
