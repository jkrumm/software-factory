import type { PlanRoadmapModel } from '@software-factory/contract'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { chartLabels } from 'basalt-ui/charts'
import { vars } from 'basalt-ui/core/cn'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { GRID, RoadmapRow, SPAN } from '@/components/pulse/roadmap-row'
import { format } from '@/lib/format'
import { axisOf, busiestClose, foldedLine, groupByProduct, percentOf } from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'

const INFO =
  "One row per plan with an open row, under its product. The bar is the plan rows done of all. The axis runs 9 days back to 13 days ahead, today marked: the bars before today are the rows that shipped that day, the dashed line is the estimate of the work left, an amber diamond is a gate that waits on you at the date its default is taken, an open circle a read that waits for its date. The caret opens the plan's chunks, each with its own bar; a plan's name opens its plan. Plans whose open rows all wait on a date are one line under the card."

/** Tick labels read in UTC: the closes are counted by UTC day. */
const dayLabel = (date: Date): string => format.date(date, 'day', { timeZone: 'UTC' })

function Header({ now }: { now: number }) {
  const axis = axisOf(now)
  const ticks = chartLabels.axis({ domain: [new Date(axis.start), new Date(axis.end)], nice: false, format: dayLabel })
  return (
    <div aria-hidden="true" className={`${GRID} hidden px-2 text-xs text-muted-foreground @regular:grid`}>
      <p className={`${SPAN.name} col-span-7 @wide:col-span-6`}>Plan</p>
      <p className={`${SPAN.bar} @regular:block`}>Rows done</p>
      <div className="relative col-span-9 h-8 @wide:col-span-11">
        <span
          style={vars({ '--at': `${percentOf(axis, now)}%` })}
          className="absolute top-0 left-(--at) -translate-x-1/2 text-foreground"
        >
          Today
        </span>
        <div className="absolute inset-x-0 bottom-0 h-4">
          {ticks.ticks.map((tick, index) => (
            // every other label below the wide container: the labels of a narrow axis would touch
            <span key={tick.at} className={index % 2 === 1 ? 'hidden @wide:contents' : 'contents'}>
              <span {...tick.label}>{tick.text}</span>
            </span>
          ))}
        </div>
      </div>
      <p className="col-span-4">State</p>
    </div>
  )
}

function Groups({ model, now }: { model: PlanRoadmapModel; now: number }) {
  const axis = axisOf(now)
  const ticks = chartLabels.axis({ domain: [new Date(axis.start), new Date(axis.end)], nice: false, format: dayLabel })
  const most = busiestClose(model, axis)
  const folded = foldedLine(model.folded)
  return (
    <div className="@container flex flex-col gap-2 py-2 pr-3">
      {model.entries.length > 0 ? <Header now={now} /> : null}
      {groupByProduct(model.entries).map((group) => (
        <section key={group.product} aria-label={group.product} className="flex min-w-0 flex-col">
          <p className="px-2 text-xs font-semibold text-muted-foreground">{group.product}</p>
          <ul className="flex flex-col">
            {group.entries.map((entry) => (
              <RoadmapRow key={entry.plan} entry={entry} axis={axis} ticks={ticks} most={most} />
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

/** The roadmap of the plans: where each stands, what it holds and what lies ahead. It reads no visit marker and writes nothing. */
export function Roadmap({ now }: { now: number }) {
  const query = shotState(usePlanRoadmap())
  const compact = useSizeClass() === 'compact'
  const model = query.data
  return (
    <Card flush id="pulse-roadmap" data-testid="pulse-roadmap" data-shot="pulse-roadmap" className="min-w-0">
      <CardBand title="Roadmap" headingLevel={2} wrap info={INFO} />
      <CardPhase
        phase={query}
        empty={{
          when: () => model?.entries.length === 0 && model.folded.count === 0,
          cause: 'No plan has an open row. A plan shows here while one of its rows is open.',
        }}
        className="flex flex-col"
        skeleton={{ height: compact ? 360 : 420 }}
      >
        <Inset className="grow">{model ? <Groups model={model} now={now} /> : null}</Inset>
      </CardPhase>
    </Card>
  )
}
