import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { shotState } from 'basalt-ui/data'
import { QueryState } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Badge } from 'basalt-ui/ui/badge'
import type { ReactNode } from 'react'
import { Skeleton } from '@/components/kit/skeleton'
import { LINK } from '@/components/project/parts'
import { numberOf } from '@/lib/flow'
import { PLAN_ROW_WORDS } from '@/lib/project'
import { OPEN_ROWS_SHOWN, type PlanLine, planLines } from '@/lib/roadmap-page'
import { useProjectPlan } from '@/queries/projects'

/**
 * One record on two lines at every width: the whole title, then state, key and wait, so nothing is cut in a narrow peek
 * or under a board row. Indented: a plan row never reads as one more product.
 */
function Line({ line }: { line: PlanLine }) {
  return (
    <li data-testid="plan-line" className="flex min-w-0 flex-col pr-2 pl-6 text-xs">
      {line.issue ? (
        <Link
          to="/issues/$id"
          params={{ id: String(numberOf(line.issue)) }}
          className={cn(LINK, 'min-h-6 content-center wrap-anywhere')}
        >
          {line.title}
        </Link>
      ) : (
        <p className="min-h-6 content-center wrap-anywhere">{line.title}</p>
      )}
      <p className="flex min-w-0 flex-wrap items-center gap-x-3 text-muted-foreground">
        <Badge tone="neutral">{PLAN_ROW_WORDS[line.state]}</Badge>
        <span className="font-mono wrap-anywhere">{line.key}</span>
        {line.waits ? <span className="min-w-0 wrap-anywhere">{line.waits}</span> : null}
      </p>
    </li>
  )
}

/** A link under the rows, at the pointer's 24 px floor. */
const FOOT_LINK = cn(LINK, 'inline-flex min-h-6 items-center underline')

/** The height of the rows a full plan shows, so the page holds still while the read runs. */
const SKELETON_PX = OPEN_ROWS_SHOWN * 52

/** One project's open rows; `named` says whose they are where a product holds several plans. */
function Rows({ project, named, after }: { project: string; named: boolean; after: ReactNode }) {
  const plan = shotState(useProjectPlan(project))
  const lines = plan.data ? planLines(project, plan.data.rows) : null
  return (
    <div className="flex min-w-0 flex-col">
      {named ? <p className="pr-2 pl-6 text-xs font-semibold text-muted-foreground">{project}</p> : null}
      <QueryState
        phase={plan}
        tier="section"
        label={`the plan of ${project}`}
        skeleton={<Skeleton height={SKELETON_PX} />}
      >
        {plan.data && lines ? (
          <>
            {plan.data.error ? <Alert tone="bad">The plan does not parse; these are its last valid rows.</Alert> : null}
            <ul aria-label={`Open plan rows of ${project}`} className="flex flex-col gap-2">
              {lines.shown.map((line) => (
                <Line key={line.key} line={line} />
              ))}
            </ul>
          </>
        ) : null}
      </QueryState>
      <p className="flex flex-wrap gap-x-4 pr-2 pl-6 text-xs text-muted-foreground">
        <Link to="/projects/$name/plan" params={{ name: project }} className={FOOT_LINK}>
          {lines && lines.more > 0 ? `${lines.more} more in the plan` : 'Whole plan'}
        </Link>
        {after}
      </p>
    </div>
  )
}

/** The open rows of a product's plans, from the project plan read: the board's second level, in place or in the peek. */
export function ProductPlan({ projects }: { projects: readonly string[] }) {
  const work = (
    <Link to="/work" search={{ project: projects.join(',') } as never} className={FOOT_LINK}>
      Open in Work
    </Link>
  )
  return (
    <div data-shot="plan-rows" className="flex min-w-0 flex-col gap-2">
      {projects.map((project, at) => (
        <Rows
          key={project}
          project={project}
          named={projects.length > 1}
          after={at === projects.length - 1 ? work : null}
        />
      ))}
    </div>
  )
}
