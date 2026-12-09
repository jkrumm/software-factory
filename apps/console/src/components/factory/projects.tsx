import { Link } from '@tanstack/react-router'
import { shotState } from 'basalt-ui/data'
import { Section } from 'basalt-ui/page'
import { Status } from 'basalt-ui/ui/status'
import { Fold, Skeleton } from '@/components/kit'
import { ROW_LINK } from '@/components/pulse/list-card'
import {
  hygieneWords,
  leftWords,
  productionWords,
  projectLines,
  type ProjectLine,
  STANDING_FINDING_MS,
} from '@/lib/factory-projects'
import { prefetchProject, prefetchProjectTab, useProjectIndex } from '@/queries/projects'
import { cn } from 'basalt-ui/core/cn'

/** The list is one grid of the project and three figures; a line takes its tracks from it, so the figures align down the page. Below that width a line is its name, then each figure it has on a line of its own behind the column's name, an incident or a regression first. */
const TRACKS = '@regular:grid-cols-[1fr_2fr_2fr_1fr]'
const LINE = '@regular:col-span-4 @regular:grid-cols-subgrid'
const MUTED = 'text-muted-foreground'

interface FigureProps {
  /** the column's name, in front of the figure on a narrow line, where the column heads are gone */
  head?: string
  /** a figure with nothing to say stands in the grid and is left out on a narrow line */
  empty?: boolean
  children: React.ReactNode
}

function Figure({ head, empty = false, children }: FigureProps) {
  return (
    <span
      className={cn(
        'min-w-0 tabular-nums',
        head && '@max-regular:flex @max-regular:items-baseline @max-regular:gap-2',
        empty && '@max-regular:hidden',
      )}
    >
      {head ? <span className={cn('w-20 shrink-0 text-xs @regular:hidden', MUTED)}>{head}</span> : null}
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-1">{children}</span>
    </span>
  )
}

/** An incident or a regression carries a lamp: red while open, amber while a fix is still to land, none lit once it is in Watch. */
function Production({ line }: { line: ProjectLine }) {
  const words = productionWords(line)
  if (!line.production) {
    return (
      <Figure head="Production" empty={words === ''}>
        <span className={MUTED}>{words}</span>
      </Figure>
    )
  }
  const tone = line.production === 'incident' ? 'bad' : line.fix === 'checking' ? 'neutral' : 'warn'
  return (
    <Figure>
      <Status tone={tone}>{words}</Status>
    </Figure>
  )
}

function Line({ line }: { line: ProjectLine }) {
  const standing = line.standingMs !== null && line.standingMs > STANDING_FINDING_MS
  const { found, note } = hygieneWords(line)
  return (
    <li
      data-testid="project-line"
      data-project={line.name}
      data-severity={line.severity}
      className={cn(
        'relative flex min-w-0 flex-col gap-y-0.5 border-t px-2 py-1 text-sm hover:bg-accent @regular:grid @regular:items-baseline @regular:gap-x-6',
        LINE,
      )}
    >
      <Link
        to="/projects/$name/hygiene"
        params={{ name: line.name }}
        data-keynav=""
        className={cn(ROW_LINK, 'min-w-6 truncate font-medium @max-regular:font-semibold')}
        onPointerEnter={() => prefetchProjectTab(line.name, 'hygiene')}
      >
        {line.name}
      </Link>
      <Production line={line} />
      <Figure head="Hygiene">
        {standing ? (
          <Status tone="bad">{found}</Status>
        ) : (
          <span className={cn(line.findings === null && MUTED)}>{found}</span>
        )}
        {note === null ? null : (
          <span className={cn(MUTED, '@max-regular:basis-full')}>
            <span className="@max-regular:hidden">· </span>
            {note}
          </span>
        )}
      </Figure>
      <Figure head="Issues left" empty={line.left === 0}>
        <span className={cn(line.left === 0 && MUTED)}>{leftWords(line)}</span>
      </Figure>
    </li>
  )
}

/**
 * The projects that need a look and why: one line each with the Issues left, the hygiene findings and the production
 * sentence, the worst first; a project with none of the three is folded into one line below. A line opens the project's
 * Hygiene tab, its health today. The read is `GET /v1/projects` (`docs/design/projects.md`).
 */
export function ProjectsSection({ now }: { now: number }) {
  const index = shotState(useProjectIndex())
  const model = index.data
  const { lines, clean } = model ? projectLines(model, now) : { lines: [], clean: [] }
  return (
    <Section
      title="Projects"
      info="Worst first: an open incident, a regression, a finding older than 7 days, then the most Issues left. Held by your switch: you stopped the project's queue. Red dot: an incident or such a finding. Amber: a regression whose fix has not shipped. Grey: its fix is in Watch, shipped and still being checked. Hygiene is what the newest full check of the repo found. Issues left are not started or in work. A line opens the project's Hygiene tab."
    >
      <div className="grid min-w-0 gap-3 @container">
        {model ? (
          <>
            {lines.length === 0 ? (
              <p className={cn('text-sm', MUTED)}>
                {model.projects.length === 0
                  ? 'No project is read yet. One shows here once the factory has read its project.yaml.'
                  : 'No project needs a look: none has Issues left, findings or trouble in production.'}
              </p>
            ) : (
              <ul aria-label="Projects with something to look at" className={cn('grid min-w-0', TRACKS)}>
                <li aria-hidden="true" className={cn('hidden gap-x-6 px-2 text-xs @regular:grid', MUTED, LINE)}>
                  <span>Project</span>
                  <span>Production</span>
                  <span>Hygiene</span>
                  <span>Issues left</span>
                </li>
                {lines.map((line) => (
                  <Line key={line.name} line={line} />
                ))}
              </ul>
            )}
            {clean.length > 0 ? (
              <Fold
                title={`${clean.length} ${clean.length === 1 ? 'project has' : 'projects have'} nothing to look at`}
              >
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {clean.map((name) => (
                    <li key={name}>
                      <Link
                        to="/projects/$name"
                        params={{ name }}
                        className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                        onPointerEnter={() => prefetchProject(name)}
                      >
                        {name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </Fold>
            ) : null}
          </>
        ) : index.isError ? (
          <p className={cn('text-sm', MUTED)}>The projects could not be read. This page retries by itself.</p>
        ) : (
          <Skeleton height={240} />
        )}
      </div>
    </Section>
  )
}
