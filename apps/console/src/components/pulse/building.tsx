import { Link } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { Progress } from 'basalt-ui/ui/progress'
import { Status } from 'basalt-ui/ui/status'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { isFailed, LoadFailed } from '@/components/pulse/list-card'
import { INFO, RoadmapTimeline } from '@/components/pulse/roadmap'
import { pulseFilters } from '@/lib/filters'
import {
  builtLabel,
  builtPercent,
  doneLine,
  endWords,
  groupByProduct,
  phaseWords,
  projectOfPlan,
  shownPlans,
} from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'
import type { PlanRoadmapEntry, PlanRoadmapModel } from '@software-factory/contract'

const PLANS_INFO =
  'One line per plan with an open row, under the product it builds: its name and what it is for, the build rows done of all, what it is at (Building, Proving until a date, Paused by you) and when it ends: the proof date while it proves, else the estimate of the work left. Plans that finished in the last 14 days are one line below. The Timeline view draws the same plans on a time axis.'

const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** One plan: its name over its outcome, the build rows done, what it is at, when it ends. */
function PlanLine({ entry, now }: { entry: PlanRoadmapEntry; now: number }) {
  const name = (
    <Link
      to="/projects/$name/plan"
      params={{ name: projectOfPlan(entry.plan) }}
      className={`${LINK} flex min-h-6 min-w-0 text-sm font-semibold`}
    >
      <span className="line-clamp-3 min-w-0 break-words">{entry.name}</span>
    </Link>
  )
  return (
    <li
      data-testid="building-row"
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-1 hover:bg-muted @regular:grid-cols-[minmax(0,6fr)_minmax(--spacing(32),3fr)_--spacing(36)_--spacing(20)]"
    >
      <div className="flex min-w-0 flex-col">
        {entry.outcome ? <Tooltip label={entry.outcome}>{name}</Tooltip> : name}
        {entry.outcome ? (
          <p data-testid="building-outcome" className="truncate text-xs text-muted-foreground">
            {entry.outcome}
          </p>
        ) : null}
      </div>
      <div className="col-span-2 row-start-2 flex min-w-0 items-center gap-2 @regular:col-span-1 @regular:row-start-auto">
        <Progress
          value={builtPercent(entry)}
          aria-label={`${entry.name}: ${builtLabel(entry)} build rows done`}
          className="min-w-0 flex-1"
        />
        <span
          data-testid="building-built"
          className="w-12 shrink-0 text-right text-xs text-muted-foreground tabular-nums"
        >
          {builtLabel(entry)}
        </span>
      </div>
      <div className="col-start-2 row-start-1 min-w-0 justify-self-end @regular:col-start-auto @regular:row-start-auto @regular:justify-self-start">
        <Status tone={entry.phase === 'proving' ? 'info' : 'neutral'} truncate>
          {phaseWords(entry)}
        </Status>
      </div>
      <p
        data-testid="building-end"
        className="col-span-2 row-start-3 text-left text-xs text-muted-foreground tabular-nums @regular:col-span-1 @regular:row-start-auto @regular:text-right"
      >
        {endWords(entry, now)}
      </p>
    </li>
  )
}

function Plans({ model, now }: { model: PlanRoadmapModel; now: number }) {
  const done = doneLine(model.doneRecently)
  const shown = { ...model, entries: shownPlans(model) }
  return (
    <div className="@container flex min-w-0 flex-col gap-2 py-2 pr-3">
      {groupByProduct(shown.entries).map((group) => (
        <section key={group.product} aria-label={group.product} className="flex min-w-0 flex-col">
          <p className="px-2 text-xs font-semibold text-muted-foreground">{group.product}</p>
          <ul className="flex flex-col">
            {group.entries.map((entry) => (
              <PlanLine key={entry.plan} entry={entry} now={now} />
            ))}
          </ul>
        </section>
      ))}
      {done ? (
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
  const model = query.data
  return (
    <Card flush id="pulse-building" data-testid="pulse-building" data-shot="pulse-building" className="min-w-0">
      <CardBand
        title="What I'm building"
        headingLevel={2}
        wrap
        info={view === 'timeline' ? INFO : PLANS_INFO}
        controls={filterSlot([spec(pulseFilters.widget.building.view, 'View', { as: 'segmented' })])}
      />
      {isFailed(query) ? (
        <LoadFailed query={query} label="the plans" />
      ) : (
        <CardPhase
          phase={query}
          empty={{
            when: () =>
              model !== undefined &&
              shownPlans(model).length === 0 &&
              model.folded.count === 0 &&
              model.doneRecently === 0,
            cause: 'No plan has an open row. A plan shows here while one of its rows is open.',
          }}
          className="flex flex-col"
          // near the loaded height of the plans at each width
          skeleton={{ height: { compact: 560, medium: 360, expanded: 360 }[size] }}
        >
          <Inset className="grow">
            {model ? (
              view === 'timeline' ? (
                <RoadmapTimeline model={model} now={now} size={size} />
              ) : (
                <Plans model={model} now={now} />
              )
            ) : null}
          </Inset>
        </CardPhase>
      )}
    </Card>
  )
}
