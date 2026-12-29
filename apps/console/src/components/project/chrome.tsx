import { CaretUpDownIcon, CheckIcon, FileTextIcon, ListChecksIcon, PulseIcon } from '@phosphor-icons/react'
import { Link, linkOptions, useLocation } from '@tanstack/react-router'
import type { ProjectPageModel } from '@software-factory/contract'
import { useState } from 'react'
import { TONE_TEXT } from '@/components/kit/tone'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { Button } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { navTarget } from 'basalt-ui/router'
import { Answer, LINK_TAB, linkTabs, PageHead, type Tools } from '@/components/page'
import { projectAnswer } from '@/lib/answers'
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

/**
 * The tabs: each is an address, so a reload or a shared link lands on it. Plan says how far the plan is, Checks how many
 * findings stand, both from the list of projects the switcher reads anyway; Marks how many are open, from its own read.
 */
function useProjectTabs(name: string): Tools['tabs'] {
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
  return linkTabs(
    'Project sections',
    tabs.map(({ screen, count, says }) => (
      <ScreenLink key={screen} name={name} screen={screen} className={LINK_TAB}>
        {SCREEN_WORDS[screen]}
        {count === undefined ? null : (
          <span title={says} className="text-xs font-normal text-muted-foreground tabular-nums">
            {count}
          </span>
        )}
      </ScreenLink>
    )),
  )
}

/** A project's head: whether production is well, its product, a drain in force, the ways to the other screens, and its tabs. */
export function ProjectChrome({ page }: { page: ProjectPageModel }) {
  const switched = projectSwitchWords(page.queue)
  const live = useProductsLive()
  const product = live.data ? productOfRepo(live.data, page.name) : null
  const tabs = useProjectTabs(page.name)
  const { sentence, facts = [] } = projectAnswer(page)
  return (
    <PageHead title={page.name} tools={{ tabs }}>
      <Answer
        sentence={sentence}
        aside={<ProjectSwitcher name={page.name} />}
        facts={[
          ...facts,
          product === null ? null : (
            <Link key="product" to="/products/$name" params={{ name: slugOfProduct(product) }} className={LINK}>
              {product}
            </Link>
          ),
          switched ? (
            <span key="switched" className={cn('wrap-anywhere', TONE_TEXT.warn)}>
              {switched}
            </span>
          ) : null,
        ]}
        actions={[
          { id: 'pulse', label: 'Pulse', icon: PulseIcon, href: navTarget(linkOptions({ to: '/pulse' })) },
          {
            id: 'work',
            label: 'Work',
            icon: ListChecksIcon,
            href: navTarget(linkOptions({ to: '/work', search: projectWorkSearch(page.name) as never })),
          },
          {
            id: 'reading',
            label: 'Reading',
            icon: FileTextIcon,
            href: navTarget(
              linkOptions({ to: '/documents/reading', search: readingFilters.field.project.link(page.name).search }),
            ),
          },
        ]}
      />
    </PageHead>
  )
}
