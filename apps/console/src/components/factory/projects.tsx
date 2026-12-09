import { Link } from '@tanstack/react-router'
import { shotState } from 'basalt-ui/data'
import { Section } from 'basalt-ui/page'
import { Status } from 'basalt-ui/ui/status'
import { Fold, Skeleton } from '@/components/kit'
import { ROW_LINK } from '@/components/pulse/list-card'
import {
  hygieneWords,
  leftWords,
  PRODUCTION_WORDS,
  productionWords,
  projectLines,
  type ProjectLine,
  STANDING_FINDING_MS,
} from '@/lib/factory-projects'
import { prefetchProject, useProjectIndex } from '@/queries/projects'
import { cn } from 'basalt-ui/core/cn'

/** The list is one grid of the project and three figures; a line takes its tracks from it, so the figures align down the page. Below that width a line is its name and the figures it has, side by side. */
const TRACKS = '@regular:grid-cols-[2fr_1fr_1fr_1fr]'
const LINE = '@regular:col-span-4 @regular:grid-cols-subgrid'
const MUTED = 'text-muted-foreground'

const LEFT_TITLE =
  'Issues not started or in work. Issues in Watch are shipped and not counted; a project under your switch shows what it holds back.'

function hygieneTitle(line: ProjectLine): string {
  if (line.gaps === null) return 'No hygiene pass has run in this project.'
  const since =
    line.standingMs === null
      ? ''
      : ` The longest-standing finding has stood ${Math.floor(line.standingMs / 86_400_000)} days.`
  const probes =
    line.gaps === 0
      ? `Every probe of the newest full pass ended clean; the judgment of the repo's files found ${line.findings}.`
      : `${line.gaps} of ${line.probes} probes of the newest full pass did not end clean.`
  return `${probes}${since}`
}

/** A figure with nothing to say (a dash, or a quiet status) stands in the grid and is left out on a narrow line. */
const emptyOnNarrow = (words: string): string =>
  words === '\u2013' || words === 'Quiet' ? 'hidden @regular:block' : ''

/** The column's name in front of a figure on a narrow line, where the column heads are gone. */
function Head({ children }: { children: string }) {
  return <span className={cn('text-xs @regular:hidden', MUTED)}>{children}</span>
}

function Line({ line, now }: { line: ProjectLine; now: number }) {
  const standing = line.standingMs !== null && line.standingMs > STANDING_FINDING_MS
  const left = leftWords(line)
  const hygiene = hygieneWords(line)
  const production = productionWords(line, now)
  return (
    <li
      data-testid="project-line"
      data-project={line.name}
      data-severity={line.severity}
      className={cn(
        'relative flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 border-t px-2 py-1 text-sm hover:bg-accent @regular:grid @regular:gap-x-6',
        LINE,
      )}
    >
      <div className="flex min-w-0 basis-full items-baseline gap-2 @regular:basis-auto">
        <Link
          to="/projects/$name"
          params={{ name: line.name }}
          data-keynav=""
          className={cn(ROW_LINK, 'min-w-6 truncate font-medium')}
          onPointerEnter={() => prefetchProject(line.name)}
        >
          {line.name}
        </Link>
        <span className={cn('shrink-0 text-xs', MUTED)}>{line.group}</span>
      </div>
      <span title={LEFT_TITLE} className={cn('tabular-nums', line.left === 0 && MUTED, emptyOnNarrow(left))}>
        {left}
      </span>
      <span
        title={hygieneTitle(line)}
        className={cn('flex items-baseline gap-1 tabular-nums', !standing && MUTED, emptyOnNarrow(hygiene))}
      >
        <Head>Hygiene</Head>
        {standing ? <Status tone="bad">{hygiene}</Status> : hygiene}
      </span>
      <span
        title={
          line.production
            ? `${PRODUCTION_WORDS[line.production]}: ${line.production === 'incident' ? 'an incident of this project is open' : 'a shipped change regressed and its fix is not closed'}.`
            : 'No incident is open and no regression is still being fixed.'
        }
        className={cn('flex items-baseline gap-1 tabular-nums', emptyOnNarrow(production))}
      >
        <Head>Production</Head>
        {line.production ? (
          <Status tone={line.production === 'incident' ? 'bad' : 'warn'}>{production}</Status>
        ) : (
          <span className={MUTED}>{production}</span>
        )}
      </span>
    </li>
  )
}

/**
 * The projects that need a look and why: one line each with the Issues left, the hygiene findings and the production
 * status, the worst first; a project with none of the three is folded into one line below. A line opens the project's
 * page. The read is `GET /v1/projects` (`docs/design/projects.md`).
 */
export function ProjectsSection({ now }: { now: number }) {
  const index = shotState(useProjectIndex())
  const model = index.data
  const { lines, clean } = model ? projectLines(model, now) : { lines: [], clean: [] }
  return (
    <Section
      title="Projects"
      info="A line for each project that has Issues left, a hygiene probe that did not end clean or a production status. Hygiene counts the probes of the newest full pass that did not end clean (with every probe clean, the findings of the judgment of the repo's files) and, after the comma, how long the longest-standing finding has stood. Exceptions come first: an incident open, then a regression whose Issue is still open, then a finding standing for over 7 days. Hover a figure for how it is counted."
      {...(model ? { summary: `${lines.length} of ${model.projects.length}` } : {})}
    >
      <div className="grid min-w-0 gap-3 @container">
        {model ? (
          <>
            {lines.length === 0 ? (
              <p className={cn('text-sm', MUTED)}>
                {model.projects.length === 0
                  ? 'No project is read yet. One shows here once the factory has read its project.yaml.'
                  : 'No project needs a look: none has Issues left, a probe that did not end clean or a production status.'}
              </p>
            ) : (
              <ul aria-label="Projects with something to look at" className={cn('grid min-w-0', TRACKS)}>
                <li aria-hidden="true" className={cn('hidden gap-x-6 px-2 text-xs @regular:grid', MUTED, LINE)}>
                  <span>Project</span>
                  <span>Issues left</span>
                  <span>Hygiene</span>
                  <span>Production</span>
                </li>
                {lines.map((line) => (
                  <Line key={line.name} line={line} now={now} />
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
