import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import type { ChangeView, ChangeWord } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { cn, vars } from 'basalt-ui/core/cn'
import { usePhone } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { type ComponentProps, Fragment, type MouseEvent, type ReactNode, useState } from 'react'
import { besideRoom } from '@/lib/beside'
import { changeId, loudest, type Point, pointsOf, VERDICT_WORDS, whenWords } from '@/lib/changes'
import { overviewFilters } from '@/lib/filters'
import { useWidth } from '@/lib/width'

/** Green worked, red worse, grey no effect and taken back, an outline waiting for proof, a hatched one never measured. */
export const VERDICT_TONE: Record<ChangeWord, string> = {
  worked: 'verdict-worked',
  worse: 'verdict-worse',
  'no effect': 'verdict-quiet',
  'taken back': 'verdict-quiet',
  waiting: 'verdict-waiting',
  'never measured': 'verdict-unmeasured',
}

/** The least distance of two points in px, between their centres: a drawn mark is 24 px. */
const GAP_PX = 26

const describe = (change: ChangeView): string =>
  `${change.what}. ${VERDICT_WORDS[change.verdict]}, ${whenWords(change.at)}`

/** A click opens the panel beside the page; the address of the change stays the link's, for a new tab and a phone. */
function useOpenPanel() {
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

export function ChangeLink({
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

/** A figure of a point; on the hatching of "never measured" it stands on a plain ground, so it reads. */
const Count = ({ verdict, children }: { verdict: ChangeWord; children: ReactNode }) => (
  <span className={cn('rounded-sm tabular-nums', verdict === 'never measured' && 'bg-background px-0.5')}>
    {children}
  </span>
)

function Merged({ point }: { point: Point }) {
  const count = point.changes.length
  return (
    <Popover>
      <PopoverTrigger
        // a 24 px square like a single point, so the points keep their spacing: the button's own padding would widen it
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
        {/* square, so a count never reads as a number; in the tone of the change that asks for the most */}
        <span
          className={cn(
            'flex size-6 items-center justify-center rounded-sm border text-xs font-semibold',
            VERDICT_TONE[loudest(point.changes)],
          )}
        >
          <Count verdict={loudest(point.changes)}>×{count}</Count>
        </span>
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

function Dot({ point, order, marked }: { point: Point; order: boolean; marked: boolean }) {
  const [change] = point.changes
  if (point.changes.length > 1 || !change) return <Merged point={point} />
  return (
    <Tooltip label={describe(change)}>
      <ChangeLink
        change={change}
        // an order is a small point, a number a circle; both are drawn 24 px in a target a finger finds
        label={
          <span
            className={cn(
              'flex size-6 items-center justify-center rounded-full',
              !order && cn('border', VERDICT_TONE[change.verdict]),
              marked && 'outline-2 outline-foreground',
            )}
          >
            {order ? (
              <span className="size-2 rounded-full bg-muted-foreground" />
            ) : (
              <Count verdict={change.verdict}>{point.number}</Count>
            )}
          </span>
        }
        className="flex size-6 pointer-coarse:size-11 items-center justify-center rounded-full text-xs font-semibold focus-ring"
      />
    </Tooltip>
  )
}

/** A pane's own title starts this far left of its plot. */
const TITLE_PX = 25

/** Under this plot width the orders stand between the numbers, not on a line of their own. */
const TWO_LINES_PX = 400

/** Where each point of one line stands, in px of the plot: at its time, pushed apart so none lies on its neighbour. */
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

/** The changes above the bars, each where its time is: tunings as numbers, orders as small points. */
export function ChangePoints({
  changes,
  clock,
  gutter,
  mark,
}: {
  changes: readonly ChangeView[]
  clock: { start: Date; end: Date }
  gutter: number
  /** the change the clock stands around: it keeps its own point, ringed */
  mark?: string | undefined
}) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const width = useWidth(box) - gutter
  // as wide as a target of this pointer (44 px by touch), so no target lies on its neighbour
  const [probe, setProbe] = useState<HTMLSpanElement | null>(null)
  const gap = Math.max(GAP_PX, useWidth(probe))
  const { numbered, orders } = pointsOf(changes, clock, width > 0 ? gap / width : 0, mark)
  const placed = (line: readonly Point[], order: boolean) => {
    const xs = spread(line, width, gap)
    return line.map((point, i) => ({ point, order, x: gutter + (xs[i] ?? 0) }))
  }
  // a narrow plot has no height for two lines: orders and numbers share one, spread together so none covers another
  const oneLine = width < TWO_LINES_PX
  const points = oneLine
    ? placed(
        [...orders, ...numbered].toSorted((a, b) => a.at - b.at),
        false,
      ).map((one) => ({ ...one, order: orders.includes(one.point) }))
    : [...placed(orders, true), ...placed(numbered, false)]
  if (points.length === 0) return null
  return (
    <div
      ref={setBox}
      data-testid="overview-changes"
      className={cn('w-full', oneLine ? 'h-12' : 'h-17 pointer-coarse:h-22')}
    >
      <span ref={setProbe} aria-hidden className="pointer-events-none invisible absolute w-(--basalt-hit)" />
      {/* what the row counts, at its left as each pane under it names its own */}
      <p
        className="relative left-(--x) h-4 text-xs text-muted-foreground"
        style={vars({ '--x': `${Math.max(0, gutter - TITLE_PX)}px` })}
      >
        Changes
      </p>
      {width > 0
        ? points.map(({ point, order, x }) => (
            <Fragment key={point.changes.map(changeId)[0]}>
              {order ? null : (
                <span
                  aria-hidden
                  className={cn(
                    'pointer-events-none absolute bottom-8 left-(--x) border-l border-dashed border-border',
                    oneLine ? 'top-12' : 'top-17 pointer-coarse:top-22',
                  )}
                  style={vars({ '--x': `${x}px` })}
                />
              )}
              <span
                data-order={order ? '' : undefined}
                // the orders stand on their own line under the numbers, so neither covers the other
                className={cn(
                  'absolute left-(--x) z-1 flex -translate-x-1/2 -translate-y-1/2',
                  order && !oneLine ? 'top-14 pointer-coarse:top-19' : 'top-8',
                )}
                style={vars({ '--x': `${x}px` })}
              >
                <Dot point={point} order={order} marked={point.changes.some((change) => changeId(change) === mark)} />
              </span>
            </Fragment>
          ))
        : null}
    </div>
  )
}
