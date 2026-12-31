import { NOW_WORDS, type ProductModel, STATE_LABELS } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { CartesianChart, ChartCard, type SlotSeries, useChartFocus, useFocusScope } from 'basalt-ui/charts'
import { EmptyState, Section } from 'basalt-ui/page'
import { useMemo } from 'react'
import { useHeldHour } from '@/components/held-hour'
import { SERIES } from '@/components/kit/series'
import { LINK } from '@/components/project/parts'
import { format } from '@/lib/format'
import { clockTicks, mean, scaleTicks } from '@/lib/now'
import { productPoints } from '@/lib/product'
import { hhmm, tickWords } from '@/lib/sealed'

type Point = ReturnType<typeof productPoints>[number]

/** What shipped is read bar by bar and takes the most height, the two others are read for their course. */
const LANES = [
  { key: 'shipped', label: 'Shipped', grow: 'grow-5' },
  { key: 'atWork', label: STATE_LABELS.atWork, grow: 'grow-3' },
  { key: 'queued', label: STATE_LABELS.queued, grow: 'grow-3' },
] as const

const CURSOR = 'product-hours'
const GUTTER = 32

const seriesOf = ({ key, label }: (typeof LANES)[number]): SlotSeries<Point> =>
  key === 'shipped'
    ? { mark: 'bar', key, label, legend: false, color: SERIES.bar, y: (point) => point.shipped }
    : {
        mark: 'line',
        curve: 'linear',
        key,
        label,
        legend: false,
        color: SERIES.quiet,
        format: mean,
        y: (point) => point[key],
      }

const read = (point: Point): string =>
  `${hhmm(+point.from)}: ${point.shipped} shipped, ${mean(point.atWork)} ${NOW_WORDS.atWork.word}, ${mean(point.queued)} ${NOW_WORDS.queued.word}`

const lastShipWords = (at: string | null): string =>
  at === null ? 'No ship in the last month.' : `Last ship ${format.date(Date.parse(at), 'day', { month: 'long' })}.`

/** Shipped, agents at work and queued of one product on one time axis, one slot an hour. */
export function ProductHours({ product }: { product: ProductModel }) {
  const points = useMemo(() => productPoints(product), [product])
  const scope = useFocusScope(points, { announce: read })
  const focus = useChartFocus(scope)
  const pointed = useHeldHour()
  const first = points[0]
  const last = points.at(-1)
  if (!first || !last)
    return (
      <Section title="The last 24 hours">
        <EmptyState tier="line" cause="Not read. Reload the page to try again." />
      </Section>
    )
  // a day in which nothing moved is one line, not flat lanes
  if (product.counts.shipped === 0 && points.every((point) => point.shipped === 0 && point.atWork === 0))
    return (
      <Section title="The last 24 hours">
        <EmptyState
          tier="line"
          cause={`Nothing moved in 24 hours. ${lastShipWords(product.lastShippedAt)}`}
          action={{
            label: 'Ended agents',
            href: navTarget(linkOptions({ to: '/work/ended', search: { product: product.name } })),
          }}
        />
      </Section>
    )
  const ticks = clockTicks({ start: first.from, end: last.to, bucket: 'hour' })
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="product-clock" data-shot="product-clock">
      <div className="flex h-88 min-w-0 flex-col">
        <ChartCard
          title="The last 24 hours"
          headingLevel={2}
          flat
          height="fill"
          chart={() => (
            <div className="flex h-full min-w-0 flex-col gap-1">
              {LANES.map((lane, index) => {
                const figure = product.counts[lane.key]
                const scale = scaleTicks(Math.max(0, ...points.map((point) => point[lane.key])))
                const top = scale.at(-1) ?? 1
                return (
                  <div
                    key={lane.key}
                    data-clock={lane.key}
                    className={`flex min-h-0 min-w-0 basis-0 flex-col ${lane.grow}`}
                  >
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {lane.label}
                      {figure === null ? ', not read' : ''}
                    </p>
                    {figure === null ? null : (
                      <div className="min-h-0 min-w-0 grow basis-0">
                        <CartesianChart
                          label={`${lane.label} by the hour`}
                          height="fill"
                          data={points}
                          x={{
                            value: (point) => point.from,
                            end: (point) => point.to,
                            domain: [first.from, last.to],
                            format: (x) => hhmm(+x),
                            ...(index < LANES.length - 1
                              ? { ticks: [] }
                              : { ticks, tickFormat: (x: Date) => tickWords(x, 'hour') }),
                          }}
                          y={{ gutter: GUTTER, domain: [0, top], ticks: lane.key === 'shipped' ? scale : [0, top] }}
                          series={[seriesOf(lane)]}
                          cursor={CURSOR}
                          focus={scope}
                          // the hour he pointed at on the Overview keeps a thin rule
                          refLines={
                            pointed && pointed.to > first.from && pointed.from < last.to
                              ? [{ value: new Date((+pointed.from + +pointed.to) / 2), axis: 'x', color: SERIES.faint }]
                              : []
                          }
                          // the line under the chart reads the hour for all three
                          tooltip={false}
                        />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        />
      </div>
      <p className="flex min-h-5 flex-wrap justify-between gap-x-4 text-sm text-muted-foreground tabular-nums">
        <span data-testid="product-hour">{focus.readout('', read)}</span>
        <Link to="/results/fast" className={LINK}>
          How fast it ships
        </Link>
      </p>
    </div>
  )
}
