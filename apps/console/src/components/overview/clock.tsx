import { Link, useNavigate } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import {
  CartesianChart,
  ChartCard,
  type ChartPlot,
  link,
  rect,
  type Series,
  text,
  useChartFocus,
  useFocusScope,
} from 'basalt-ui/charts'
import { alpha, BASALT } from 'basalt-ui/tokens'
import { usePhone } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { Status } from 'basalt-ui/ui/status'
import { useMemo, useRef } from 'react'
import { SERIES } from '@/components/kit/series'
import { Part } from '@/components/overview/part'
import { NAME_WIDTH, Products, TRAIL_ROOM } from '@/components/overview/products'
import { overviewFilters } from '@/lib/filters'
import {
  bucketName,
  type Clock as ClockModel,
  type ClockDate,
  clockLine,
  clockTicks,
  type ClockPoint,
  hatch,
  mean,
  pointAt,
  pointWords,
  scaleTicks,
} from '@/lib/now'
import type { PlanLine, ProductsTable } from '@/lib/now-products'
import { hhmm, type Reading, tickWords } from '@/lib/sealed'

/** One cursor and one gutter for the three panes, so an hour is one column in each. */
const CURSOR = 'overview-clock'
const GUTTER = 44
const HEIGHT = 360

type PaneKey = 'shipped' | 'atWork' | 'queued'
/** What shipped is read bar by bar and takes the most height, the two others are read for their course. */
const PANES: readonly { key: PaneKey; title: string; grow: string }[] = [
  { key: 'shipped', title: 'Shipped', grow: 'grow-7' },
  { key: 'atWork', title: 'At work', grow: 'grow-4' },
  { key: 'queued', title: 'Queued', grow: 'grow-5' },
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
  color: SERIES.quiet,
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
          fillOpacity: running ? 0.35 : 0.7,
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
  products: Reading<ProductsTable>
  plans: Reading<Record<string, PlanLine[]>>
}

/** A label's px by its characters, generous for the micro size. */
const CHAR_PX = 6.2
/** The label of now takes the first px; each date one line under it. */
const NOW_LABEL_PX = 12
const LINE_PX = 14

/** More words than this would leave the rules no height; the later rules keep their line alone. */
const LABELS = 4
/** The shipped pane on the smallest screen that draws the words. */
const PANE_MIN_PX = 110

/**
 * Each date's words, a line per date, above its rule: every rule stops under the whole block of words, so none runs
 * through them. Words that would leave the plot end at its edge.
 */
function dateLabels(
  rules: ClockModel['rules'],
  plot: ChartPlot<ClockPoint>,
  { now, end, top }: { now: Date | null; end: Date; top: number },
) {
  const words = rules.slice(0, LABELS)
  // a share of the domain, not of `plot.plotHeight`, which is the frame's on a first pass: the pane is never lower
  const reach = top * (1 - (NOW_LABEL_PX + (words.length + 1) * LINE_PX) / PANE_MIN_PX)
  const colorOf = (rule: ClockDate) => (rule.needsHim ? BASALT.warn : BASALT.inkMuted)
  const present = now
    ? [
        link([{ x: now }], { x1: (s) => s.x, y1: () => 0, x2: (s) => s.x, y2: () => reach, stroke: BASALT.ink }),
        text([{ x: now, y: top }], {
          x: (label) => label.x,
          y: (label) => label.y,
          text: () => hhmm(now),
          anchor: 'end',
          dx: -4,
          dy: NOW_LABEL_PX,
          fill: BASALT.inkMuted,
          fontSize: BASALT.text.micro,
        }),
      ]
    : []
  return [
    ...present,
    ...rules.map((rule) =>
      link([{ x: rule.at }], {
        x1: (s) => s.x,
        y1: () => 0,
        x2: (s) => s.x,
        y2: () => reach,
        stroke: colorOf(rule),
        strokeDasharray: '4 4',
      }),
    ),
    ...words.map((rule, i) => {
      const fits = (plot.x(rule.at) ?? 0) + 4 + rule.words.length * CHAR_PX < plot.plotWidth
      return text([{ x: fits ? rule.at : end, y: top }], {
        x: (label) => label.x,
        y: (label) => label.y,
        text: () => rule.words,
        anchor: fits ? 'start' : 'end',
        dx: fits ? 4 : -4,
        dy: NOW_LABEL_PX + (i + 1) * LINE_PX + 4,
        fill: colorOf(rule),
        fontSize: BASALT.text.micro,
      })
    }),
  ]
}

function ClockChart({ clock, old, products, plans }: { clock: ClockModel; old: boolean } & UnderTheClock) {
  const [at, setAt] = useControl(overviewFilters.field.at)
  const { points, bucket, start, end, readAt } = clock
  // one focus for the clock and the product rows: an hour is pointed at in both, and a hover renders no table
  const scope = useFocusScope(points, {
    announce: (point) => `${bucketName(point, bucket)}: ${pointWords(point)}`,
  })
  const focus = useChartFocus(scope)
  const phone = usePhone()
  // under the clock stand the rows of the products: the axis gutter is their name column, the right side their figures
  const gutter = phone ? GUTTER : NAME_WIDTH
  const kept = at === '' ? null : pointAt(clock, at)
  const open = (point: ClockPoint | null | undefined) => setAt(point?.key ?? '')
  const navigate = useNavigate()
  // a bar of what shipped opens the list it counted; the other panes keep the hour open here
  const listed = (point: ClockPoint) => ({ to: '/shipped' as const, search: point.counted })
  const panesRef = useRef<HTMLDivElement>(null)
  // with a focus handle the chart steps by the arrow keys but proposes nothing on Enter, upstream:issue_11929
  const held = focus.index === null ? null : points[focus.index]
  useHotkey('Enter', () => open(held === kept ? null : held), { target: panesRef, enabled: held !== null })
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
  // an hour that already stands behind now is not named again ahead of it
  const ticks = useMemo(
    () =>
      clockTicks({ start, end, bucket }).filter(
        (at, i, all) => all.findIndex((other) => tickWords(other, bucket) === tickWords(at, bucket)) === i,
      ),
    [start, end, bucket],
  )
  // the reading ended here: what came after is hatched, never a zero
  const unknown = { from: readAt, to: clock.present }
  const now = old ? null : readAt
  // a narrow screen has no room for words on the rules: it says the next two under the clock
  const worded = !phone && clock.rules.length > 0
  return (
    <div ref={panesRef} className="flex min-w-0 flex-col gap-2">
      {/* low on a narrow column, so the whole clock stands on the first screen of a small desk under the belt */}
      <div className="flex h-80 flex-col @wide:h-128">
        <ChartCard
          title="Clock"
          subtitle={{ hour: 'by the hour', '3h': 'by 3 hours', day: 'by the day' }[bucket]}
          headingLevel={2}
          flat
          height="fill"
          chart={() => (
            <div className={cn('flex h-full min-w-0 flex-col', !phone && TRAIL_ROOM)}>
              {panes.map(({ key, title, grow, scale, top, series }, index) => (
                <div key={key} className={cn('min-h-0 min-w-0 basis-0', grow)}>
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
                        : { ticks, tickFormat: (x: Date) => tickWords(x, bucket) }),
                    }}
                    y={{ title, gutter, domain: [0, top], ticks: scale }}
                    series={series}
                    // the axis names the one series of its pane
                    naming="legend"
                    cursor={CURSOR}
                    focus={scope}
                    // the line under the clock reads the bucket for all three
                    tooltip={false}
                    selection={{
                      selected: kept,
                      onSelect: (point) => {
                        if (key === 'shipped' && point && point.shipped > 0) void navigate(listed(point))
                        else open(point)
                      },
                    }}
                    refLines={[
                      // the pane that carries the words draws the line of now itself, so it stops under them too
                      ...(now && !(index === 0 && worded)
                        ? [
                            {
                              value: now,
                              axis: 'x' as const,
                              color: SERIES.ink,
                              ...(index === 0 ? { label: hhmm(now) } : {}),
                            },
                          ]
                        : []),
                      // and its dates' rules (`dateLabels`); on a phone they stand without words
                      ...(index > 0 || phone
                        ? clock.rules.map((rule) => ({
                            value: rule.at,
                            axis: 'x' as const,
                            color: rule.needsHim ? SERIES.warn : SERIES.quiet,
                            dashed: true,
                          }))
                        : []),
                    ]}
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
                    marks={(plot: ChartPlot<ClockPoint>) => [
                      ...(index === 0 && worded ? dateLabels(clock.rules, plot, { now, end, top }) : []),
                      ...(old
                        ? [
                            link(hatch(unknown, { start, end, width: plot.plotWidth, height: plot.plotHeight, top }), {
                              x1: (s) => s.x1,
                              y1: (s) => s.y1,
                              x2: (s) => s.x2,
                              y2: (s) => s.y2,
                              stroke: alpha(BASALT.inkMuted, 0.35),
                            }),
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
                        : []),
                    ]}
                  />
                </div>
              ))}
            </div>
          )}
        />
        {phone && clock.next.length > 0 ? (
          <ul data-testid="overview-next" className="flex flex-col gap-1 text-sm">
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
      <p data-testid="overview-hour" className="min-h-5 text-sm text-muted-foreground tabular-nums">
        {focus.readout(clockLine(clock, at), (point) => `${bucketName(point, bucket)}: ${pointWords(point)}`)}
        {kept && focus.index === null && kept.shipped > 0 ? (
          <>
            {' '}
            <Link {...listed(kept)} className="inline-flex min-h-6 items-center rounded-sm underline focus-ring">
              See what shipped
            </Link>
          </>
        ) : null}
      </p>
      <Products reading={products} scope={scope} phone={phone} plans={plans} />
    </div>
  )
}

/** What shipped, who was at work and what was queued, on one time axis with a scale for each, and the products under it. */
export function Clock({ reading, products, plans }: { reading: Reading<ClockModel> } & UnderTheClock) {
  return (
    <div data-testid="overview-clock" data-shot="overview-clock" className="@container min-w-0">
      <Part name="clock" reading={reading} height={HEIGHT}>
        {(clock, { old }) => <ClockChart clock={clock} old={old} products={products} plans={plans} />}
      </Part>
    </div>
  )
}
