import type { PlanRoadmapModel } from '@software-factory/contract'
import type { SizeClass } from 'basalt-ui/page'
import { chartLabels } from 'basalt-ui/charts'
import { cn, vars } from 'basalt-ui/core/cn'
import { Glyph, gridOf, RoadmapRow } from '@/components/pulse/roadmap-row'
import { format } from '@/lib/format'
import { axisOf, busiestClose, groupByProduct, LEGEND, percentOf } from '@/lib/plan-roadmap'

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

function Header({ now, dense }: { now: number; dense: boolean }) {
  const grid = gridOf(dense)
  const axis = axisOf(now)
  const ticks = ticksOf(axis)
  return (
    <div aria-hidden="true" className={cn(grid.row, 'hidden px-2 text-xs text-muted-foreground @regular:grid')}>
      <p className={grid.name}>
        Plan
        {/* the bar stands under the name here, so one heading says both */}
        {dense ? null : ' · Built'}
      </p>
      {dense ? <p>Built</p> : null}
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
      <p>Phase</p>
    </div>
  )
}

/** What the marks of the axis mean; a phone draws no axis, so it has no key either. */
function Legend() {
  return (
    <ul
      data-testid="roadmap-legend"
      aria-label="Legend"
      className="hidden flex-wrap gap-x-4 gap-y-1 px-2 text-xs text-muted-foreground @regular:flex"
    >
      {LEGEND.map(({ kind, words }) => (
        <li key={kind} className="flex items-center gap-1.5">
          {kind === 'beyond' ? null : <Glyph kind={kind} />}
          {words}
        </li>
      ))}
    </ul>
  )
}

export function RoadmapTimeline({ model, now, size }: { model: PlanRoadmapModel; now: number; size: SizeClass }) {
  const dense = size === 'medium'
  const axis = axisOf(now)
  const ticks = ticksOf(axis)
  const most = busiestClose(model, axis)
  return (
    <div className={cn('@container flex flex-col pr-3', dense ? 'py-0' : 'gap-2 py-2')}>
      {model.entries.length > 0 ? <Header now={now} dense={dense} /> : null}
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
      {model.entries.length > 0 ? <Legend /> : null}
    </div>
  )
}
