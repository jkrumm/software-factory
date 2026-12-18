import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { cn } from 'basalt-ui/core/cn'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableRow } from 'basalt-ui/ui/table'

/** One point of a chart as the tooltip and the hidden table say it. */
export interface ChartRow {
  label: string
  value: string
  /** More lines under the label in the tooltip (a segment bar's parts). */
  lines?: string[]
}

/** Value first and strong, label second. React text nodes only. */
export function ChartTooltip({
  row,
  left,
  top = -6,
  className,
}: {
  row: ChartRow
  left: number | string
  top?: number
  className?: string
}) {
  return (
    <output
      className={cn(
        'pointer-events-none absolute top-(--tip-top) left-(--tip-left) z-bar -translate-x-1/2 -translate-y-full rounded-md bg-popover px-2.5 py-1.5 text-xs whitespace-nowrap shadow-overlay',
        className,
      )}
      style={{ '--tip-left': typeof left === 'number' ? `${left}px` : left, '--tip-top': `${top}px` } as CSSProperties}
    >
      <span className="block text-sm font-semibold text-foreground tabular-nums">{row.value}</span>
      <span className="block text-muted-foreground">{row.label}</span>
      {row.lines?.map((line) => (
        <span key={line} className="block text-foreground tabular-nums">
          {line}
        </span>
      ))}
    </output>
  )
}

const TOOLTIP_EDGE = 48

interface ChartFrameProps {
  height: number
  /** What the chart shows with its range, for the accessible name and the hidden table's caption. */
  summary: string
  rows: ChartRow[]
  /** The point under a pointer at `x` px from the left edge. */
  indexAt: (x: number, width: number) => number
  /** Where the tooltip of a point is centred, px from the left edge. */
  anchorX: (index: number, width: number) => number
  /** The point a keyboard focus starts on. */
  initialIndex: number
  /** false: the frame takes no Tab stop (an in-cell chart whose row is the keyboard target and whose figure is written beside it) */
  focusable?: boolean
  /** false: no hidden table of every point (an in-cell chart whose figure is written beside it); the summary still names it */
  table?: boolean
  className?: string
  children: (chart: { width: number; active: number | null }) => ReactNode
}

/**
 * The shell every chart shares: it measures its width, finds the point under the pointer or the arrow keys, shows the
 * tooltip, and carries the numbers as a visually hidden table. The whole frame is the hit target (at least 24 px tall).
 */
export function ChartFrame({
  height,
  summary,
  rows,
  indexAt,
  anchorX,
  initialIndex,
  focusable = true,
  table = true,
  className,
  children,
}: ChartFrameProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [active, setActive] = useState<number | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const last = rows.length - 1
  const clamp = (index: number) => Math.max(0, Math.min(last, index))

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (width === 0 || last < 0) return
    setActive(clamp(indexAt(event.clientX - event.currentTarget.getBoundingClientRect().left, width)))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    if (step !== undefined) setActive((current) => clamp((current ?? initialIndex) + step))
    else if (event.key === 'Home') setActive(0)
    else if (event.key === 'End') setActive(last)
    else return
    event.preventDefault()
  }

  const row = active === null ? undefined : rows[active]
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, basalt/primitive-bypass -- the whole frame is the chart's hit target (the pointer and the arrow keys walk its points) at the height its chart asks for, not a bar sized by a value; no basalt-ui gap
    <div
      ref={ref}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a named group of a chart's drawing, tooltip and table, not a set of form fields
      role="group"
      aria-label={summary}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the frame is the keyboard's way to read the chart's points
      tabIndex={focusable ? 0 : undefined}
      className={cn(
        'relative h-(--chart-h) w-full min-w-0 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        className,
      )}
      style={{ '--chart-h': `${Math.max(24, height)}px` } as CSSProperties}
      onPointerMove={onPointerMove}
      onPointerLeave={() => setActive(null)}
      onFocus={() => setActive((current) => current ?? clamp(initialIndex))}
      onBlur={() => setActive(null)}
      onKeyDown={onKeyDown}
    >
      {width > 0 ? children({ width, active }) : null}
      {row && active !== null ? (
        <ChartTooltip row={row} left={Math.max(TOOLTIP_EDGE, Math.min(width - TOOLTIP_EDGE, anchorX(active, width)))} />
      ) : null}
      {/* the clipping box is a div: a table ignores `overflow` and its wide rows would widen the Shell's `main` (a sideways scroll on a phone) */}
      {table ? (
        <div className="sr-only">
          <Table>
            <TableCaption>{summary}</TableCaption>
            <TableBody>
              {/* oxlint-disable-next-line basalt/primitive-bypass -- the screen-reader reading of the chart's points, hidden from sight: nothing to sort, page or open; no basalt-ui gap */}
              {rows.map((r, i) => (
                <TableRow key={i}>
                  <TableHead scope="row">{r.label}</TableHead>
                  <TableCell>{r.value}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </div>
  )
}

/** "12 values from 3 to 40, latest 31" */
export function rangeSummary(name: string, values: number[], format: (value: number) => string): string {
  if (values.length === 0) return `${name}: no values`
  return `${name}: ${values.length} values from ${format(Math.min(...values))} to ${format(Math.max(...values))}, latest ${format(values[values.length - 1] ?? 0)}`
}
