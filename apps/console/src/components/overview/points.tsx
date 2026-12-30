import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import type { ChangeView } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { cn, vars } from 'basalt-ui/core/cn'
import { usePhone } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { type ComponentProps, type MouseEvent, type ReactNode, useState } from 'react'
import { besideRoom } from '@/lib/beside'
import { changeId, type Point, pointsOf, VERDICT_WORDS, whenWords } from '@/lib/changes'
import { overviewFilters } from '@/lib/filters'
import { useWidth } from '@/lib/width'

/** The least distance of two points in px, between their centres: a drawn mark is 24 px. */
const GAP_PX = 26

const describe = (change: ChangeView): string =>
  `${change.what}. ${VERDICT_WORDS[change.verdict]}, ${whenWords(change.at)}`

/** A click opens the panel beside the page; the address of the change stays the link's, for a new tab and a phone. */
export function useOpenPanel() {
  const [, setChange] = useControl(overviewFilters.field.change)
  const navigate = useNavigate()
  const phone = usePhone()
  // only the Overview mounts the panel and runs the field that opens it; everywhere else the link navigates
  const overview = useLocation({
    select: (location) => location.pathname === '/' || besideRoom(location.pathname)?.id === 'overview',
  })
  return (id: string) => (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || !overview)
      return
    event.preventDefault()
    if (phone) void navigate({ to: '/results/changes/$id', params: { id } })
    else setChange(id)
  }
}

function ChangeLink({
  change,
  className,
  label,
  onClick,
  ...rest
}: Omit<ComponentProps<'a'>, 'href' | 'children'> & { change: ChangeView; label?: ReactNode }) {
  const open = useOpenPanel()
  const id = changeId(change)
  return (
    // the rest is what a tooltip around the point hands on: its ref, hover and focus
    <Link
      {...rest}
      to="/results/changes/$id"
      params={{ id }}
      onClick={(event) => {
        onClick?.(event)
        open(id)(event)
      }}
      aria-label={describe(change)}
      className={className}
    >
      {label}
    </Link>
  )
}

/** How many changes a point stands for, in ink on a quiet ring: the verdict is in the words of the point. */
const Figure = ({ count, marked }: { count: number; marked: boolean }) => (
  <span
    className={cn(
      'flex size-5 items-center justify-center rounded-full border border-muted-foreground bg-background text-xs tabular-nums',
      marked && 'outline-2 outline-foreground',
    )}
  >
    {count}
  </span>
)

/** 24 px of a circle in a target a finger finds. */
const TARGET = 'flex size-6 items-center justify-center rounded-full focus-ring pointer-coarse:size-11'

function Merged({ point, marked }: { point: Point; marked: boolean }) {
  const count = point.changes.length
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            shape="icon"
            aria-label={`${count} changes`}
            data-testid="change-group"
            data-basalt-hit=""
          />
        }
      >
        <Figure count={count} marked={marked} />
      </PopoverTrigger>
      <PopoverContent aria-label={`${count} changes`} className="w-80">
        <ul className="flex flex-col gap-2">
          {point.changes.map((change) => (
            <li key={changeId(change)}>
              <ChangeLink
                change={change}
                className="block rounded-sm text-sm focus-ring hover:underline"
                label={`${VERDICT_WORDS[change.verdict]}: ${change.what}`}
              />
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

function Dot({ point, marked }: { point: Point; marked: boolean }) {
  const [change] = point.changes
  if (point.changes.length > 1 || !change) return <Merged point={point} marked={marked} />
  return (
    <Tooltip label={describe(change)}>
      <ChangeLink change={change} label={<Figure count={1} marked={marked} />} className={TARGET} />
    </Tooltip>
  )
}

/** A lane's own title starts this far left of its plot. */
const TITLE_PX = 25

/** Where each point stands, in px of the plot: at its time, pushed apart so none lies on its neighbour. */
function spread(points: readonly Point[], width: number, gap: number): number[] {
  const xs: number[] = []
  for (const { at } of points) xs.push(Math.max(at * width, (xs.at(-1) ?? -gap) + gap))
  // and back from the right, so the last one stays whole inside the card's edge
  let edge = width - gap / 2
  for (let i = xs.length - 1; i >= 0; i--) {
    xs[i] = Math.min(xs[i] ?? 0, edge)
    edge = (xs[i] ?? 0) - gap
  }
  return xs
}

/** The changes to the factory above the bars, each where its time is, as quiet marks with a figure. */
export function ChangePoints({
  changes,
  clock,
  gutter,
  beside,
  mark,
}: {
  changes: readonly ChangeView[]
  clock: { start: Date; end: Date }
  gutter: number
  /** the plot has a name column left of it, where the lane is named on the marks' line */
  beside: boolean
  /** the change the clock stands around: it keeps its own point, ringed */
  mark?: string | undefined
}) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const width = useWidth(box) - gutter
  // as wide as a target of this pointer (44 px by touch), so no target lies on its neighbour
  const [probe, setProbe] = useState<HTMLSpanElement | null>(null)
  const gap = Math.max(GAP_PX, useWidth(probe))
  const points = pointsOf(changes, clock, width > 0 ? gap / width : 0, mark)
  const xs = spread(points, width, gap)
  if (points.length === 0) return null
  return (
    <div
      ref={setBox}
      data-testid="overview-changes"
      className={cn('relative w-full', beside ? 'h-7 pointer-coarse:h-11' : 'h-10 pointer-coarse:h-14')}
    >
      <span ref={setProbe} aria-hidden className="pointer-events-none invisible absolute w-(--basalt-hit)" />
      <p
        className={cn(
          'text-xs text-muted-foreground',
          beside ? 'absolute top-1/2 left-0 -translate-y-1/2' : 'relative left-(--x) h-4',
        )}
        style={vars({ '--x': `${Math.max(0, gutter - TITLE_PX)}px` })}
      >
        Factory changed
      </p>
      {width > 0
        ? points.map((point, i) => (
            <span
              key={point.changes.map(changeId)[0]}
              className={cn(
                'absolute left-(--x) z-1 flex -translate-x-1/2 -translate-y-1/2',
                beside ? 'top-1/2' : 'top-7 pointer-coarse:top-9',
              )}
              style={vars({ '--x': `${gutter + (xs[i] ?? 0)}px` })}
            >
              <Dot point={point} marked={point.changes.some((change) => changeId(change) === mark)} />
            </span>
          ))
        : null}
    </div>
  )
}
