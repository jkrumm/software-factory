import type { PlanRoadmapModel } from '@software-factory/contract'
import type { SizeClass } from 'basalt-ui/page'
import { chartLabels } from 'basalt-ui/charts'
import { cn, vars } from 'basalt-ui/core/cn'
import { GRID, RoadmapRow, SPAN } from '@/components/pulse/roadmap-row'
import { format } from '@/lib/format'
import { axisOf, busiestClose, foldedLine, groupByProduct, percentOf } from '@/lib/plan-roadmap'

export const INFO =
  "One row per plan with an open row, under its product (the Timeline view of What I'm building). The bar is the plan rows done of all. State: Building has a row in work; Up next a row that is ready or behind running work; Waits on you a gate of yours; Waits for a date only dated work left; Runs dry open rows that nothing moves; Paused you paused it. The axis runs 9 days back to 13 days ahead, today marked: each bar is the rows that shipped that day (the last is today so far), the dashed line is the estimate of the work left (a dash where there is none), an amber diamond is a gate that waits on you at the date its default is taken, an open circle a read that waits for its date, a number several of them close together, +N those with no day on the axis. The caret opens the plan's chunks, each with its own bar; a plan's name opens its plan. Plans whose open rows all wait on a date are one line under the card."

/** The axis's part of the card's container, rounded down: basalt picks the tick labels that fit that width. */
const AXIS_SHARE = 0.3

/** Tick labels read in UTC: the closes are counted by UTC day. */
const dayLabel = (date: Date): string => format.date(date, 'day', { timeZone: 'UTC' })

/** The axis's ticks: the header's labels and every row's grid lines. */
const ticksOf = (axis: ReturnType<typeof axisOf>) =>
  chartLabels.axis({
    domain: [new Date(axis.start), new Date(axis.end)],
    nice: false,
    format: dayLabel,
    share: AXIS_SHARE,
  })

function Header({ now }: { now: number }) {
  const axis = axisOf(now)
  const ticks = ticksOf(axis)
  return (
    <div aria-hidden="true" className={`${GRID} hidden px-2 text-xs text-muted-foreground @regular:grid`}>
      <p className={SPAN.name}>Plan</p>
      <p className={`${SPAN.bar} @regular:block`}>Rows done</p>
      {/* the right padding is the rows' gutter for the count of what lies beyond the axis */}
      <div className="min-w-0 pr-8">
        <div className="relative h-8">
          <span
            style={vars({ '--at': `${percentOf(axis, now)}%` })}
            className="absolute top-0 left-(--at) -translate-x-1/2 text-foreground"
          >
            Today
          </span>
          <div className="absolute inset-x-0 bottom-0 h-4">
            {ticks.ticks.map((tick) => (
              // basalt sets 11 px on the label's box; the words take the card's small size, so it holds three text sizes
              <span key={tick.at} {...tick.label}>
                <span className="text-xs">{tick.text}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
      <p>State</p>
    </div>
  )
}

export function RoadmapTimeline({ model, now, size }: { model: PlanRoadmapModel; now: number; size: SizeClass }) {
  const dense = size === 'medium'
  const axis = axisOf(now)
  const ticks = ticksOf(axis)
  const most = busiestClose(model, axis)
  const folded = foldedLine(model.folded)
  return (
    <div className={cn('@container flex flex-col pr-3', dense ? 'py-0' : 'gap-2 py-2')}>
      {model.entries.length > 0 ? <Header now={now} /> : null}
      {groupByProduct(model.entries).map((group) => (
        <section key={group.product} aria-label={group.product} className="flex min-w-0 flex-col">
          <p className={cn('px-2 text-xs font-semibold text-muted-foreground', dense && 'leading-3.5')}>
            {group.product}
          </p>
          <ul className="flex flex-col">
            {group.entries.map((entry) => (
              <RoadmapRow key={entry.plan} entry={entry} axis={axis} ticks={ticks} most={most} size={size} />
            ))}
          </ul>
        </section>
      ))}
      {folded ? (
        <p
          data-testid="roadmap-folded"
          className="px-2 text-xs text-muted-foreground"
          title={model.folded.plans.join(', ')}
        >
          {folded}
        </p>
      ) : null}
    </div>
  )
}
