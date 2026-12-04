import { CaretUpDownIcon, CheckIcon } from '@phosphor-icons/react'
import { Link, useLocation } from '@tanstack/react-router'
import { CI_AFTER_PUSH, openOfCounts, type ProjectPageModel } from '@software-factory/contract'
import { useState } from 'react'
import { TONE_TEXT } from '@/components/kit/tone'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { Button } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { PageBar } from 'basalt-ui/page'
import { ageWords } from '@/lib/age'
import { projectSwitchWords } from '@/lib/project-table'
import { PROJECT_TABS, useProjectIndex } from '@/queries/projects'
import { cn } from 'basalt-ui/core/cn'
import { LINK } from './parts'
import { type ProjectScreen, SCREEN_WORDS, ScreenLink } from './tab-link'
import { readingFilters } from '@/lib/filters'

/** The screen of the project the address names: the first screen, or the tab it ends in. */
function screenOf(pathname: string): ProjectScreen {
  const last = pathname.replace(/\/+$/, '').split('/').pop()
  return PROJECT_TABS.find((tab) => tab === last) ?? 'overview'
}

/** Every project the owner may open, one click each, landing on the screen that is open now. The page's former sidebar section of projects. */
function ProjectSwitcher({ name }: { name: string }) {
  const index = useProjectIndex()
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const screen = screenOf(pathname)
  const projects = (index.data?.projects ?? []).filter((p) => !p.work || p.name === name)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label="Switch project" render={<Button variant="ghost" size="sm" />}>
        Switch
        <CaretUpDownIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent className="w-64" aria-label="Projects">
        <ScrollArea className="max-h-96" aria-label="Project choices">
          <ul className="grid gap-0.5">
            {projects.map((project) => (
              <li key={project.name}>
                <ScreenLink
                  name={project.name}
                  screen={screen}
                  onClick={() => setOpen(false)}
                  className={cn(
                    'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50',
                    project.name === name && 'bg-muted font-medium',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  {project.counts.work.running > 0 ? (
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      {project.counts.work.running} running
                    </span>
                  ) : null}
                  {project.name === name ? <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
                </ScreenLink>
              </li>
            ))}
          </ul>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  )
}

const TAB =
  'inline-flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-md px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[status=active]:bg-muted data-[status=active]:text-foreground'

/** The tabs: each is an address, so a reload or a shared link lands on it. The counts are the page's own, never another read. */
function ProjectTabs({ name, counts }: { name: string; counts: ProjectPageModel['counts'] }) {
  const open = openOfCounts(counts.work)
  const tabs: { screen: ProjectScreen; count?: number }[] = [
    { screen: 'overview' },
    { screen: 'work', count: open },
    { screen: 'plan' },
    { screen: 'shipped', count: counts.done7d },
    { screen: 'hygiene' },
    { screen: 'setup' },
  ]
  return (
    <ScrollArea orientation="horizontal">
      <nav aria-label="Project sections" className="flex gap-1 border-b pb-2">
        {tabs.map(({ screen, count }) => (
          <ScreenLink key={screen} name={name} screen={screen} className={TAB}>
            {SCREEN_WORDS[screen]}
            {count === undefined ? null : (
              <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">{count}</span>
            )}
          </ScreenLink>
        ))}
      </nav>
    </ScrollArea>
  )
}

/** The project's name with its switcher, where it reads from, the other screens filtered to it, and the tabs. */
export function ProjectChrome({ page, now }: { page: ProjectPageModel; now: number }) {
  const synced = page.syncedAt
    ? `read ${ageWords(Math.max(0, now - Date.parse(page.syncedAt)))}`
    : 'no project.yaml read yet'
  const note = [
    page.branch ? `Branch ${page.branch}` : null,
    synced,
    page.work ? 'a work project' : null,
    page.ciAfterPush ? CI_AFTER_PUSH : null,
  ]
    .filter(Boolean)
    .join(', ')
  const switched = projectSwitchWords(page.queue)
  return (
    // oxlint-disable-next-line basalt/page-root -- ProjectLayout owns the Page; this is its shared bar and navigation, not a route.
    <div className="grid gap-4 pb-6">
      <PageBar title={page.name} identity={{ subtitle: note }} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <ProjectSwitcher name={page.name} />
        <nav aria-label="This project in other screens" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <Link to="/" className={LINK}>
            Pulse
          </Link>
          <Link to="/work" search={{ project: page.name } as never} className={LINK}>
            Work
          </Link>
          <Link to="/reading" {...readingFilters.field.project.link(page.name)} replace={false} className={LINK}>
            Reading
          </Link>
        </nav>
      </div>
      {switched ? <p className={cn('text-sm wrap-anywhere', TONE_TEXT.warn)}>{switched}.</p> : null}
      <ProjectTabs name={page.name} counts={page.counts} />
    </div>
  )
}
