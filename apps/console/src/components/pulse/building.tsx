import { Link } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { Status } from 'basalt-ui/ui/status'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { isFailed, LoadFailed } from '@/components/pulse/list-card'
import { RoadmapTimeline } from '@/components/pulse/roadmap'
import { DoneBar, LINK } from '@/components/pulse/roadmap-row'
import { pulseFilters } from '@/lib/filters'
import {
  builtLabel,
  doneLine,
  endWords,
  groupByProduct,
  hiddenLine,
  phaseWords,
  plansShown,
  projectOfPlan,
} from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'
import type { PlanRoadmapEntry, PlanRoadmapModel } from '@software-factory/contract'

const PLANS_INFO =
  'One line per plan a lead still builds, under the product it builds: its name and what it is for, the build rows done of all, and when it ends by the estimate of the work left. Show All adds the plans that are built and prove until a date, and the ones you paused. The Timeline view draws the same plans on a time axis.'

/** When the plan ends, said as an end: "ends 25 Dec", or why no date is known. */
const endLine = (entry: PlanRoadmapEntry, now: number): string => {
  const words = endWords(entry, now)
  return words === 'No estimate' ? words : `ends ${words}`
}

/** One plan: its name over its outcome, the build rows done, what it is at, when it ends. */
function PlanLine({ entry, now }: { entry: PlanRoadmapEntry; now: number }) {
  const name = (
    <Link
      to="/projects/$name/plan"
      params={{ name: projectOfPlan(entry.plan) }}
      className={`${LINK} flex min-h-6 min-w-0 text-sm font-semibold`}
    >
      <span className="min-w-0 wrap-anywhere">{entry.name}</span>
    </Link>
  )
  return (
    <li
      data-testid="building-row"
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-1 hover:bg-muted @wide:grid-cols-[minmax(0,6fr)_minmax(--spacing(32),3fr)_--spacing(36)_--spacing(20)]"
    >
      <div className="flex min-w-0 flex-col">
        {entry.outcome ? <Tooltip label={entry.outcome}>{name}</Tooltip> : name}
        {entry.outcome ? (
          <p data-testid="building-outcome" className="line-clamp-2 wrap-anywhere text-xs text-muted-foreground">
            {entry.outcome}
          </p>
        ) : null}
      </div>
      <div className="col-span-2 row-start-2 flex min-w-0 items-center gap-2 @wide:col-span-1 @wide:row-start-auto">
        <div className="min-w-0 flex-1">
          <DoneBar
            rows={{ done: entry.built, total: entry.buildTotal }}
            sentence={`${entry.name}: ${builtLabel(entry)} build rows done`}
            figureId="building-built"
            unit="built"
            unitAlways
          />
        </div>
      </div>
      <div className="col-start-2 row-start-1 min-w-0 justify-self-end @wide:col-start-auto @wide:row-start-auto @wide:justify-self-start">
        <Status tone={entry.phase === 'proving' ? 'info' : 'neutral'} truncate>
          {phaseWords(entry)}
        </Status>
      </div>
      <p
        data-testid="building-end"
        className="col-span-2 row-start-3 text-left text-xs text-muted-foreground tabular-nums @wide:col-span-1 @wide:row-start-auto @wide:text-right"
      >
        {endLine(entry, now)}
      </p>
    </li>
  )
}

function Plans({ model, now, aside }: { model: PlanRoadmapModel; now: number; aside: string | null }) {
  const done = [aside, doneLine(model.doneRecently)].filter((line) => line !== null).join(' · ')
  return (
    <div className="@container flex min-w-0 flex-col gap-2 py-2 pr-3">
      {groupByProduct(model.entries).map((group) => (
        <section key={group.product} aria-label={group.product} className="flex min-w-0 flex-col">
          <p className="px-2 text-xs font-semibold text-muted-foreground">{group.product}</p>
          <ul className="flex flex-col">
            {group.entries.map((entry) => (
              <PlanLine key={entry.plan} entry={entry} now={now} />
            ))}
          </ul>
        </section>
      ))}
      {done !== '' ? (
        <p data-testid="building-done" className="px-2 text-xs text-muted-foreground">
          {done}
        </p>
      ) : null}
    </div>
  )
}

/**
 * What the factory is building: per product one line for each plan with an open row. The view switch turns the same plans
 * into the time axis. It reads no visit marker and writes nothing.
 */
export function Building({ now }: { now: number }) {
  const query = shotState(usePlanRoadmap())
  const size = useSizeClass()
  const [view] = useControl(pulseFilters.widget.building.view)
  const [show] = useControl(pulseFilters.widget.building.show)
  const model = query.data ? plansShown(query.data, show) : undefined
  const aside = query.data && show === 'building' ? hiddenLine(query.data) : null
  return (
    <Card flush id="pulse-building" data-testid="pulse-building" data-shot="pulse-building" className="min-w-0">
      <CardBand
        title="What I'm building"
        headingLevel={2}
        wrap
        info={view === 'plans' ? PLANS_INFO : undefined}
        controls={filterSlot([
          spec(pulseFilters.widget.building.show, 'Show', { as: 'segmented' }),
          spec(pulseFilters.widget.building.view, 'View', { as: 'segmented' }),
        ])}
      />
      {isFailed(query) ? (
        <LoadFailed query={query} label="the plans" />
      ) : (
        <CardPhase
          phase={query}
          empty={{
            when: () =>
              model !== undefined &&
              model.entries.length === 0 &&
              model.folded.count === 0 &&
              model.doneRecently === 0 &&
              aside === null,
            cause: 'No plan has an open row. A plan shows here while one of its rows is open.',
          }}
          className="flex flex-col"
          // near the loaded height of the plans at each width; a phone's timeline has one line and a bar per plan
          skeleton={{ height: { compact: view === 'timeline' ? 300 : 560, medium: 360, expanded: 360 }[size] }}
        >
          <Inset className="grow">
            {model ? (
              view === 'timeline' ? (
                <RoadmapTimeline model={model} now={now} size={size} />
              ) : (
                <Plans model={model} now={now} aside={aside} />
              )
            ) : null}
          </Inset>
        </CardPhase>
      )}
    </Card>
  )
}
