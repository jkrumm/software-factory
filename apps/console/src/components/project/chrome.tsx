import { CaretUpDownIcon, CheckIcon } from '@phosphor-icons/react'
import { Link, useLocation } from '@tanstack/react-router'
import type { ProjectPageModel } from '@software-factory/contract'
import { useState } from 'react'
import { TONE_TEXT } from '@/components/kit/tone'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { Button } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { PageBar } from 'basalt-ui/page'
import { openCount } from '@/lib/marks'
import { productOfRepo, slugOfProduct } from '@/lib/product'
import { useProductsLive } from '@/queries/products'
import { projectSwitchWords } from '@/lib/project'
import { useProjectMarks } from '@/queries/marks'
import { PROJECT_TABS, useProjectIndex } from '@/queries/projects'
import { cn } from 'basalt-ui/core/cn'
import { LINK } from './parts'
import { type ProjectScreen, SCREEN_WORDS, ScreenLink } from './tab-link'
import { readingFilters } from '@/lib/filters'
import { projectWorkSearch } from '@/lib/work-url'

/** The tab of the repo the address ends in. */
function screenOf(pathname: string): ProjectScreen {
  const last = pathname.replace(/\/+$/, '').split('/').pop()
  return PROJECT_TABS.find((tab) => tab === last) ?? 'health'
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
  'inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 border-b-2 border-transparent px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[status=active]:border-primary data-[status=active]:text-foreground'

/**
 * The tabs: each is an address, so a reload or a shared link lands on it. Plan says how far the plan is, Checks how many
 * findings stand, both from the list of projects the switcher reads anyway; Marks how many are open, from its own read.
 */
function ProjectTabs({ name }: { name: string }) {
  const index = useProjectIndex()
  const row = index.data?.projects.find((project) => project.name === name)
  // a work repo has its Checks and its Setup, and no product
  const marks = useProjectMarks(name)
  const open = marks.data ? openCount(marks.data.marks) : 0
  const all: { screen: ProjectScreen; count?: string | undefined; says?: string }[] = [
    {
      screen: 'plan',
      count: row && row.plan.total > 0 ? `${row.plan.done} of ${row.plan.total}` : undefined,
      says: 'Plan rows done',
    },
    {
      screen: 'health',
      count: row && row.hygiene.findings > 0 ? String(row.hygiene.findings) : undefined,
      says: 'Hygiene findings',
    },
    { screen: 'marks', count: open > 0 ? String(open) : undefined, says: 'Open marks' },
    { screen: 'setup' },
  ]
  const tabs = row?.work ? all.filter(({ screen }) => screen === 'health' || screen === 'setup') : all
  return (
    <ScrollArea orientation="horizontal" className="min-w-0">
      <nav aria-label="Project sections" className="flex gap-1">
        {tabs.map(({ screen, count, says }) => (
          <ScreenLink key={screen} name={name} screen={screen} className={TAB}>
            {SCREEN_WORDS[screen]}
            {count === undefined ? null : (
              <span title={says} className="text-xs font-normal text-muted-foreground tabular-nums">
                {count}
              </span>
            )}
          </ScreenLink>
        ))}
      </nav>
    </ScrollArea>
  )
}

/** The project's name with its switcher, a drain in force, the tabs and the other screens filtered to it. */
export function ProjectChrome({ page }: { page: ProjectPageModel }) {
  const switched = projectSwitchWords(page.queue)
  const live = useProductsLive()
  const product = live.data ? productOfRepo(live.data, page.name) : null
  return (
    // oxlint-disable-next-line basalt/page-root -- ProjectLayout owns the Page; this is its shared bar and navigation, not a route; no basalt-ui gap
    <div className="grid gap-4 pb-6">
      <PageBar title={page.name} identity={{ tags: <ProjectSwitcher name={page.name} /> }} />
      {product === null ? null : (
        <Link to="/products/$name" params={{ name: slugOfProduct(product) }} className={`${LINK} self-start text-sm`}>
          {product}
        </Link>
      )}
      {switched ? <p className={cn('text-sm wrap-anywhere', TONE_TEXT.warn)}>{switched}.</p> : null}
      {/* wraps upwards, so on a narrow screen the tabs stay on the rule and the links stand above them */}
      <div className="flex flex-wrap-reverse items-center justify-between gap-x-4 gap-y-2 border-b">
        <ProjectTabs name={page.name} />
        <nav aria-label="This project in other screens" className="flex flex-wrap gap-x-4 gap-y-1 pb-1 text-sm">
          <Link to="/pulse" className={LINK}>
            Pulse
          </Link>
          <Link to="/work" search={projectWorkSearch(page.name) as never} className={LINK}>
            Work
          </Link>
          <Link to="/reading" {...readingFilters.field.project.link(page.name)} replace={false} className={LINK}>
            Reading
          </Link>
        </nav>
      </div>
    </div>
  )
}
