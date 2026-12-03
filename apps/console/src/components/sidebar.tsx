import { MagnifyingGlassIcon, QueueIcon, SidebarSimpleIcon, XIcon } from '@phosphor-icons/react'
import { useFormatForDisplay } from '@tanstack/react-hotkeys'
import { Link } from '@tanstack/react-router'
import { createContext, type ReactElement, type ReactNode, use, useCallback, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { InfoHint, type InfoWord } from '@/components/kit'
import { Logo } from '@/components/logo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { openOfCounts, REASON_COUNTS, type WorkCounts } from '@software-factory/contract'
import { cardsOf, countsOf, openCount } from '@/lib/flow'
import { countLabel } from '@/lib/standing'
import { NAV_GROUPS, type NavItem } from '@/lib/nav'
import { useFlow } from '@/lib/queries'
import { cn } from '@/lib/utils'

const STORAGE_KEY = 'console-sidebar'

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'collapsed'
  } catch {
    return false
  }
}

interface SidebarState {
  /** the element the page sections portal into; null until the sidebar has mounted */
  slot: HTMLElement | null
  setSlot: (element: HTMLElement | null) => void
  collapsed: boolean
  toggle: () => void
}

const SidebarContext = createContext<SidebarState | null>(null)

function useSidebar(): SidebarState {
  const state = use(SidebarContext)
  if (!state) throw new Error('useSidebar outside SidebarProvider')
  return state
}

export function SidebarProvider({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const toggle = useCallback(() => {
    setCollapsed((was) => {
      try {
        localStorage.setItem(STORAGE_KEY, was ? 'expanded' : 'collapsed')
      } catch {
        // storage unavailable: the choice lasts for this visit
      }
      return !was
    })
  }, [])
  const value = useMemo(() => ({ slot, setSlot, collapsed, toggle }), [slot, collapsed, toggle])
  return <SidebarContext value={value}>{children}</SidebarContext>
}

/**
 * The page's own section of the sidebar: a page renders this and it appears under the hairline, then leaves with the
 * page. Hidden when the sidebar is collapsed or below `md`.
 */
export function SidebarSection({ title, children }: { title: string; children: ReactNode }) {
  const { slot } = useSidebar()
  if (!slot) return null
  return createPortal(
    <div role="group" aria-label={title} className="flex flex-col gap-0.5">
      <p aria-hidden className="px-2 pb-1 text-xs font-medium text-muted-foreground">
        {title}
      </p>
      {children}
    </div>,
    slot,
  )
}

const ROW =
  'group flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] font-medium text-muted-foreground outline-none transition-colors duration-100 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none'
/** A toggle row: no filled block, a selected one gets a leading dot and heavier text. */
const ENTRY = `${ROW} aria-pressed:font-semibold aria-pressed:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground`

/** Whether the sidebar is collapsed to icons. */
export const useSidebarCollapsed = (): boolean => useSidebar().collapsed

export interface FilterChip {
  key: string
  label: string
  /** returns the link that clears this filter */
  render: (props: { className: string; 'aria-label': string; children: ReactNode }) => ReactElement
}

/** The page's active filters as removable chips, for md+ while the sidebar is collapsed (its section is hidden then). */
export function ActiveFilters({ chips }: { chips: FilterChip[] }) {
  const collapsed = useSidebarCollapsed()
  if (!collapsed || chips.length === 0) return null
  return (
    <div aria-label="Active filters" role="group" className="mb-4 hidden flex-wrap gap-2 md:flex">
      {chips.map((chip) =>
        chip.render({
          className:
            'inline-flex h-6 items-center gap-1 rounded-full bg-secondary px-2.5 text-xs text-secondary-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none',
          'aria-label': `Remove filter ${chip.label}`,
          children: (
            <>
              {chip.label}
              <XIcon className="size-3" aria-hidden />
            </>
          ),
        }),
      )}
    </div>
  )
}

/**
 * The open Issues of a row by the three counts, as small figures: a queue (Not started), a lit lamp (In work, lit while a
 * lead runs) and a lens (Checking). A zero keeps its slot empty so the figures of every row line up; with all three at zero
 * nothing shows. The hover names the counts and how many of In work run.
 */
function OpenFigures({ work }: { work: WorkCounts }) {
  if (openOfCounts(work) === 0) return null
  const words = REASON_COUNTS.flatMap((count) =>
    work[count]
      ? [`${work[count]} ${countLabel(count).toLowerCase()}${count === 'inWork' ? ` (${work.running} running)` : ''}`]
      : [],
  ).join(', ')
  const slot = 'flex w-7 shrink-0 items-center gap-0.5'
  const figure = (count: number, mark: ReactNode, strong?: boolean) => (
    <span aria-hidden className={slot}>
      {count ? (
        <>
          {mark}
          <span className={cn('w-[2ch] text-right', strong && 'text-foreground')}>{count}</span>
        </>
      ) : null}
    </span>
  )
  return (
    <span
      aria-label={words}
      title={`${words} (Issues, not sessions)`}
      className="flex shrink-0 items-center gap-0.5 text-xs font-normal tabular-nums"
    >
      {figure(work.notStarted, <QueueIcon className="size-3 shrink-0" />)}
      {figure(
        work.inWork,
        <span
          className={cn('mx-[3px] size-1.5 shrink-0 rounded-full', work.running ? 'bg-good' : 'bg-muted-foreground')}
        />,
        true,
      )}
      {figure(work.checking, <MagnifyingGlassIcon className="size-3 shrink-0" />)}
    </span>
  )
}

/**
 * One toggle of a page section: a label and the count behind it, or `open` for a split of what runs and what waits.
 * `render` returns the link or button that carries the props.
 */
export function SidebarEntry({
  label,
  count,
  countLabel,
  countTitle,
  open,
  pressed,
  current,
  hint,
  render,
}: {
  label: string
  count?: number
  /** What the count counts when it is not a state ("nodes"): the word beside the figure, so a number never reads as a state. */
  countLabel?: string
  /** The sentence for the count's hover, saying what exactly is counted. */
  countTitle?: string
  /** The open Issues behind this row, by the three counts; a row with none shows no figure. */
  open?: WorkCounts
  pressed?: boolean
  current?: boolean
  /** A domain word to define: its InfoHint sits beside the row, never inside the toggle. */
  hint?: InfoWord
  render: (props: {
    className: string
    'aria-pressed'?: boolean
    'aria-current'?: 'page'
    children: ReactNode
  }) => ReactElement
}) {
  const row = render({
    className: ENTRY,
    ...(pressed === undefined ? {} : { 'aria-pressed': pressed }),
    ...(current ? { 'aria-current': 'page' as const } : {}),
    children: (
      <>
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full bg-primary opacity-0 group-aria-pressed:opacity-100 group-aria-[current=page]:opacity-100"
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count === undefined ? null : (
          <span
            className="text-xs font-normal tabular-nums"
            aria-label={countLabel ? `${count} ${countLabel}` : undefined}
            title={countLabel ? (countTitle ?? `${count} ${countLabel}`) : undefined}
          >
            {count}
            {countLabel ? <span className="ml-1 text-muted-foreground">{countLabel}</span> : null}
          </span>
        )}
        {open ? <OpenFigures work={open} /> : null}
      </>
    ),
  })
  if (!hint) return row
  return (
    <div className="flex items-center gap-0.5">
      <div className="flex min-w-0 flex-1">{row}</div>
      <InfoHint word={hint} />
    </div>
  )
}

function NavEntry({
  item,
  count,
  countLabel,
  collapsed,
  prominent,
}: {
  item: NavItem
  count: number | null
  countLabel: string
  collapsed: boolean
  prominent?: boolean
}) {
  const format = useFormatForDisplay()
  const chord = format(['G', item.key])
  const Icon = item.icon
  const shown = count ? count : null
  const countWords = shown === null ? null : `${shown} ${countLabel}`
  const link = (
    <Link
      to={item.to}
      activeOptions={{ exact: item.to === '/', includeSearch: false }}
      aria-label={collapsed ? [item.label, countWords].filter(Boolean).join(', ') : undefined}
      className={cn(
        ROW,
        'relative data-[status=active]:bg-accent data-[status=active]:text-[color:var(--basalt-brand)]',
        collapsed && 'justify-center px-0',
      )}
    >
      <Icon className="size-4 shrink-0" />
      {collapsed ? null : (
        <>
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          <kbd className="hidden shrink-0 font-mono text-[11px] font-normal text-muted-foreground group-hover:inline group-focus-visible:inline">
            {chord}
          </kbd>
        </>
      )}
      {/* the key hint takes the count's place on hover, so a long label never truncates under both */}
      {shown === null ? null : collapsed ? (
        <span
          aria-hidden
          className={cn(
            'absolute top-1 right-2 size-1.5 rounded-full',
            prominent ? 'bg-primary' : 'bg-muted-foreground',
          )}
        />
      ) : (
        <span
          aria-label={countWords ?? undefined}
          className={cn(
            'shrink-0 text-xs font-normal tabular-nums group-hover:hidden group-focus-visible:hidden',
            prominent && 'font-semibold text-foreground',
          )}
        >
          {shown}
        </span>
      )}
    </Link>
  )
  if (!collapsed) return link
  return (
    <Tooltip>
      <TooltipTrigger render={link} />
      <TooltipContent side="right">
        {item.label} {chord}
        {countWords ? `, ${countWords}` : ''}
      </TooltipContent>
    </Tooltip>
  )
}

/** The desktop sidebar: logo, the global nav, then the page's own section. Below `md` the TabBar takes over. */
export function Sidebar({ needs }: { needs: number | null }) {
  const { setSlot, collapsed, toggle } = useSidebar()
  const { data } = useFlow()
  const open = data ? openCount(countsOf(cardsOf(data))) : null
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar'
  return (
    <aside
      data-collapsed={collapsed}
      className={cn(
        'hidden shrink-0 flex-col gap-3 border-r bg-card p-2 pt-[calc(0.5rem+env(safe-area-inset-top))] transition-[width] duration-150 motion-reduce:transition-none md:flex',
        collapsed ? 'w-14' : 'w-56',
      )}
    >
      <div className={cn('flex h-8 items-center gap-2 px-1', collapsed && 'justify-center px-0')}>
        <Logo />
        {collapsed ? null : <span className="font-heading text-[15px] font-semibold tracking-tight">Factory</span>}
      </div>
      <nav aria-label="Main" className="flex flex-col gap-3">
        {NAV_GROUPS.map((group) => (
          <div
            key={group.key}
            role="group"
            aria-label={group.key === 'work' ? 'Daily' : 'How the factory runs'}
            className="flex flex-col gap-0.5"
          >
            {group.key === 'insight' && !collapsed ? (
              <p aria-hidden className="px-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
                How it runs
              </p>
            ) : null}
            {group.key === 'insight' && collapsed ? <hr aria-hidden className="mx-2 mb-1 border-border" /> : null}
            {group.items.map((item) => (
              <NavEntry
                key={item.to}
                item={item}
                collapsed={collapsed}
                count={item.to === '/needs-you' ? needs : item.to === '/' ? open : null}
                countLabel={item.to === '/' ? 'open' : 'to answer'}
                prominent={item.to === '/needs-you'}
              />
            ))}
          </div>
        ))}
      </nav>
      <div
        ref={setSlot}
        data-page-section=""
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto border-t pt-3 empty:hidden',
          collapsed && 'hidden',
        )}
      />
      <div className="mt-auto" />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={label}
              onClick={toggle}
              className={cn(ROW, collapsed && 'justify-center px-0')}
            />
          }
        >
          <SidebarSimpleIcon className="size-4 shrink-0" />
          {collapsed ? null : <span>Collapse</span>}
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    </aside>
  )
}
