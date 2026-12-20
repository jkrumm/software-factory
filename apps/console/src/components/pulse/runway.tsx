import type { RunwayModel, RunwayProject } from '@software-factory/contract'
import { CaretRightIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { MiniBars } from 'basalt-ui/charts'
import { cn, vars } from 'basalt-ui/core/cn'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { CopyButton } from 'basalt-ui/ui/copy-button'
import { Status } from 'basalt-ui/ui/status'
import type { ReactNode } from 'react'
import { LINK } from '@/components/pulse/list-card'
import { format } from '@/lib/format'
import { LANGUAGE } from '@/lib/language.gen'
import { dryWords, laterLine, planCommand, planNext, runwayRows, runwayWords, shippedIn, trackDays } from '@/lib/runway'
import { usePulse } from '@/queries/pulse'

const INFO = `${LANGUAGE.runway}. All together counts every lead on all of it; one project runs at its own pace, so it can last longer. A bar is solid to the shorter end of the range and light to the longer one; a line on it marks one day. A project under a day is the one to plan next. Running: a lead works on it. Ready: only capacity keeps it. Blocked: behind other work.`

/**
 * One grid for the header and all the rows: name, three counts, what shipped, the bar and the range. The parent (`Body`) owns the tracks, and the header and each row are subgrids of it, so a column is one x whatever a row's name or range says. The counts and the range are `auto` (the widest cell of the column, the header's word too, sets it); the name and the bar share what is left. A phone has no columns.
 */
const GRID = 'col-span-full grid grid-cols-subgrid items-center gap-x-2 px-2'
/** The tracks of the one grid. */
const TRACKS =
  'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] @regular:grid-cols-[minmax(0,3fr)_auto_auto_auto_auto_minmax(0,1fr)_auto]'
const COUNT = 'hidden text-right tabular-nums @regular:block'

/** A count of zero says nothing: it stands back. */
function Count({ id, value }: { id: string; value: number }) {
  return (
    <span data-count={id} className={cn(COUNT, value === 0 && 'text-muted-foreground')}>
      {value}
    </span>
  )
}

/** The counts of one project in a phone's one line: only what is not zero. */
const countWords = (project: RunwayProject, shipped: number): string =>
  [
    project.running > 0 ? `${project.running} running` : null,
    project.ready > 0 ? `${project.ready} ready` : null,
    project.blocked > 0 ? `${project.blocked} blocked` : null,
    shipped > 0 ? `${shipped} shipped in 7 days` : null,
  ]
    .filter((part) => part !== null)
    .join(' · ')

/** `warn` lights the label's lamp: the figure is under the day that asks for a plan. */
function Figure({ id, value, label, warn }: { id: string; value: string; label: string; warn?: boolean }) {
  return (
    <div data-figure={id} className={cn('flex min-w-0 flex-col', id === 'runway' && 'col-span-3 @regular:col-span-1')}>
      <span className="text-2xl font-semibold whitespace-nowrap tabular-nums">{value}</span>
      <span className="text-sm text-muted-foreground">{warn ? <Status tone="warn">{label}</Status> : label}</span>
    </div>
  )
}

const dayLabel = (day: string): string => format.date(Date.parse(day), 'day', { timeZone: 'UTC' })

/** The whole factory: how long the queued work lasts and when it runs out, who works, what shipped. */
function Total({ model, now }: { model: RunwayModel; now: number }) {
  const { all } = model
  const days = all.shipped
  const dry = dryWords(all, now)
  const first = days[0]
  const most = Math.max(0, ...days.map((day) => day.count))
  return (
    <div data-testid="runway-total" className="flex min-w-0 flex-col gap-2 px-2">
      <div className="grid grid-cols-3 items-start gap-x-3 gap-y-2 @regular:flex @regular:flex-wrap">
        <Figure
          id="runway"
          value={runwayWords(all)}
          label={dry ? `All together, ${dry}` : planNext(all) ? 'All together, plan now' : 'All together'}
          warn={planNext(all)}
        />
        <Figure
          id="running"
          value={format.number(all.running)}
          label={all.running === 1 ? 'Lead running' : 'Leads running'}
        />
        <Figure id="shipped24h" value={format.number(model.shipped24h)} label="Issues shipped, 24 h" />
        <Figure id="shipped7d" value={format.number(shippedIn(all, 7))} label="Issues shipped, 7 d" />
      </div>
      <div data-testid="runway-shipped" className="flex w-full min-w-0 flex-col gap-1">
        <div className="w-full max-w-96">
          <MiniBars
            points={days.map((day) => ({ value: day.count, label: dayLabel(day.day) }))}
            height={32}
            highlight={-1}
            sentence={`Issues shipped per day, the last ${days.length} days`}
          />
        </div>
        {first ? (
          <p className="text-sm text-muted-foreground tabular-nums">
            {`Issues shipped a day since ${dayLabel(first.day)}, peak ${format.number(most)} · last bar is today so far`}
          </p>
        ) : null}
      </div>
    </div>
  )
}

function Bar({ project, track }: { project: RunwayProject; track: number }) {
  const low = project.days?.low ?? 0
  const high = project.days?.high ?? low
  const percent = (days: number) => `${Math.min(100, (days / track) * 100)}%`
  return (
    <div aria-hidden="true" className="relative h-2 overflow-hidden rounded-full bg-border">
      <span
        style={vars({ '--w': percent(high), '--tone': 'var(--basalt-console-s1)' })}
        className="absolute inset-y-0 left-0 w-(--w) bg-(--tone) opacity-40"
      />
      <span
        style={vars({ '--w': percent(low), '--tone': 'var(--basalt-console-s1)' })}
        className="absolute inset-y-0 left-0 w-(--w) bg-(--tone)"
      />
      {/* where a day ends, once some project is queued past it */}
      {track > 1 ? (
        <span style={vars({ '--at': percent(1) })} className="absolute inset-y-0 left-(--at) w-px bg-foreground" />
      ) : null}
    </div>
  )
}

/**
 * A project's name, a link to its page. One under a day of work reads as the line that plans it next ("/plan argo"), with
 * its copy button: the line is run in a planning session.
 */
function Name({ project }: { project: RunwayProject }) {
  const next = planNext(project)
  const command = planCommand(project.project)
  return (
    <span {...(next ? { 'data-testid': 'runway-plan' } : {})} className="flex min-w-0 items-center gap-2">
      <code
        aria-hidden={next ? undefined : true}
        className={cn('shrink-0 font-mono text-sm text-muted-foreground', !next && 'invisible hidden @regular:inline')}
      >
        /plan
      </code>
      <Link
        to="/projects/$name"
        params={{ name: project.project }}
        title={project.project}
        className={cn(LINK, 'block min-h-6 min-w-6 content-center truncate font-semibold')}
      >
        {project.project}
      </Link>
      {next ? <CopyButton value={command} label={command} size="sm" /> : null}
    </span>
  )
}

/** A project with nothing queued: no counts and no bar to read, only its plan line and what it shipped. */
function DryRow({ project }: { project: RunwayProject }) {
  const shipped = shippedIn(project, 7)
  return (
    <li
      data-testid="runway-row"
      data-project={project.project}
      className={cn(GRID, 'min-h-8 rounded-md text-sm hover:bg-muted')}
    >
      <div className="min-w-0 @regular:col-span-4">
        <Name project={project} />
      </div>
      <span className="whitespace-nowrap text-right text-muted-foreground tabular-nums">
        {shipped}
        <span className="@regular:hidden"> shipped, 7 d</span>
      </span>
    </li>
  )
}

function Row({ project, track }: { project: RunwayProject; track: number }) {
  const shipped = shippedIn(project, 7)
  return (
    <li
      data-testid="runway-row"
      data-project={project.project}
      className={cn(GRID, 'min-h-8 rounded-md py-1 text-sm hover:bg-muted @regular:py-0')}
    >
      <div className="min-w-0">
        <Name project={project} />
      </div>
      <Count id="running" value={project.running} />
      <Count id="ready" value={project.ready} />
      <Count id="blocked" value={project.blocked} />
      <Count id="shipped" value={shipped} />
      <div className="hidden @regular:block">
        <Bar project={project} track={track} />
      </div>
      <span data-testid="runway-range" className="justify-self-end whitespace-nowrap tabular-nums">
        {runwayWords(project)}
      </span>
      <p className="col-span-2 text-muted-foreground tabular-nums @regular:hidden">{countWords(project, shipped)}</p>
    </li>
  )
}

function Header({ track }: { track: number }) {
  return (
    <div
      aria-hidden="true"
      data-testid="runway-head"
      className={cn(GRID, 'hidden text-sm text-muted-foreground @regular:grid')}
    >
      <span>Project</span>
      <span className="text-right">Running</span>
      <span className="text-right">Ready</span>
      <span className="text-right">Blocked</span>
      <span className="text-right whitespace-nowrap">Shipped 7 d</span>
      {/* the bar's scale and "Lasts" share the two tracks: the bar's track can be narrower than its own words */}
      <span className="col-span-2 flex justify-between gap-2 whitespace-nowrap">
        <span>{track > 1 ? `Bar: ${format.number(Math.ceil(track))} days` : 'Bar: 1 day'}</span>
        <span>Lasts</span>
      </span>
    </div>
  )
}

/** How many of the dry projects the closed line names. */
const DRY_NAMED = 4

/** A closed line over some of the rows: how many they are and whose; opened, the rows. */
function Fold({
  id,
  title,
  label,
  projects,
  children,
}: {
  id: string
  title: string
  /** what the opened list is called */
  label: string
  projects: readonly RunwayProject[]
  children: ReactNode
}) {
  const named = projects
    .slice(0, DRY_NAMED)
    .map((p) => p.project)
    .join(', ')
  const more = projects.length - Math.min(DRY_NAMED, projects.length)
  const first = projects[0]?.project ?? ''
  const shortNames = projects.length > 1 ? `${first} +${projects.length - 1}` : first
  return (
    <Collapsible className="col-span-full grid grid-cols-subgrid">
      <CollapsibleTrigger data-testid={id} className="group col-span-full flex w-full min-w-0">
        <span className="flex min-h-8 min-w-0 grow items-center gap-2 rounded-md px-2 text-left text-sm group-hover:bg-muted">
          <CaretRightIcon
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground group-aria-expanded:rotate-90"
          />
          <span className="shrink-0 font-semibold">{title}</span>
          <span className="min-w-0 truncate text-muted-foreground @regular:hidden">{shortNames}</span>
          <span className="hidden min-w-0 truncate text-muted-foreground @regular:block">
            {more > 0 ? `${named} and ${more} more` : named}
          </span>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="col-span-full grid grid-cols-subgrid data-closed:hidden">
        <ul aria-label={label} className="col-span-full grid grid-cols-subgrid border-b border-border pb-1">
          {children}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** The projects with nothing queued: they are shorter than every project below. */
function Dry({ projects }: { projects: readonly RunwayProject[] }) {
  return (
    <Fold
      id="runway-dry"
      title={projects.length === 1 ? '1 project has no work' : `${projects.length} projects have no work`}
      label="Projects out of work"
      projects={projects}
    >
      {projects.map((project) => (
        <DryRow key={project.project} project={project} />
      ))}
    </Fold>
  )
}

/**
 * The rows the desk draws with work: past these the lists under the card would end below the screen. The shortest come
 * first, so what folds is what lasts longest.
 */
const DESK_ROWS = 7

function Rows({ projects, track }: { projects: readonly RunwayProject[]; track: number }) {
  return projects.map((project) => <Row key={project.project} project={project} track={track} />)
}

function Body({ model, now }: { model: RunwayModel; now: number }) {
  const { dry, queued } = runwayRows(model)
  const track = trackDays(queued)
  const later = laterLine(model.later, model.behindYou.items)
  const desk = useSizeClass() === 'expanded'
  // one project over is drawn: its closed line would stand as high as its row
  const shown = desk && DESK_ROWS + 1 < queued.length ? queued.slice(0, DESK_ROWS) : queued
  const rest = queued.slice(shown.length)
  return (
    <div className="@container flex flex-col gap-2 py-2 pr-1">
      <Total model={model} now={now} />
      <div className={TRACKS}>
        {queued.length > 0 ? <Header track={track} /> : null}
        {dry.length > 0 ? <Dry projects={dry} /> : null}
        <ul aria-label="Runway by project" className="col-span-full grid grid-cols-subgrid">
          <Rows projects={shown} track={track} />
        </ul>
        {rest.length > 0 ? (
          <Fold id="runway-rest" title={`${rest.length} more last longer`} label="Longest runways" projects={rest}>
            <Rows projects={rest} track={track} />
          </Fold>
        ) : null}
      </div>
      {model.queueRead ? null : (
        <p data-testid="runway-unread" className="px-2 text-sm text-muted-foreground">
          The queue was not read: a held Issue may count as ready.
        </p>
      )}
      {later ? (
        <p data-testid="runway-later" className="px-2 text-sm text-muted-foreground">
          {later}
        </p>
      ) : null}
    </div>
  )
}

/**
 * How long the queued work lasts, in all and per project. It reads the runway out of `GET /v1/pulse`, the one the headline
 * above was built from, so the two never name different figures. It reads only; a command is copied, not run.
 */
export function Runway({ now }: { now: number }) {
  const query = shotState(usePulse())
  const compact = useSizeClass() === 'compact'
  return (
    <Card flush id="pulse-runway" data-testid="pulse-runway" data-shot="pulse-runway" className="min-w-0">
      <CardBand title="Runway" headingLevel={2} wrap info={INFO} />
      <CardPhase
        phase={query}
        empty={{
          when: () => query.data?.runway.projects.length === 0,
          cause: 'No project is known to the factory. Add one with its project.yaml and it shows here.',
        }}
        className="flex flex-col"
        skeleton={{ height: compact ? 440 : 360 }}
      >
        <Inset className="grow">{query.data ? <Body model={query.data.runway} now={now} /> : null}</Inset>
      </CardPhase>
    </Card>
  )
}
