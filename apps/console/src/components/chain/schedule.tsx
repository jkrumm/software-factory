import { type CSSProperties, useEffect, useRef, useState } from 'react'
import type { ChainNode } from '@software-factory/contract'
import { dateWords, scheduleOf, type ScheduleItem, untilWords, utcWords } from '@/lib/chain'
import { format } from '@/lib/format'
import { useNow } from 'basalt-ui'
import { chartLabels } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { Card } from 'basalt-ui/ui/card'
import { Section } from 'basalt-ui/page'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from 'basalt-ui/ui/table'

const CHIP_REM = 13
const LANE_REM = 5
const AXIS_REM = 2.5
/** the stem between the dot and the lowest chip */
const STEM_REM = 0.75
const REM_PX = 16
/** A mono label at 12 px is about 8 px a character; "Now" is the one label that is always there. */
const CHAR_PX = 8
const NOW_LABEL_PX = 3 * CHAR_PX

/** Secondary text on the band: one step stronger than the muted token, at 12 px. */
const TEXT2 = 'text-xs text-foreground'

const iso = (item: ScheduleItem): string => item.node.notBefore ?? ''

function Chip({
  item,
  now,
  className,
  style,
  testId = 'schedule-item',
}: {
  item: ScheduleItem
  now: number
  className?: string
  style?: CSSProperties
  testId?: string
}) {
  const { node } = item
  return (
    <Card flush data-testid={testId} className={className} style={style}>
      <div className="flex flex-col gap-0.5 px-2.5 py-1.5 text-xs">
        <span className="truncate text-sm/4 font-medium" title={node.title}>
          {node.title}
        </span>
        <time dateTime={iso(item)} title={utcWords(iso(item))} className="font-mono tabular-nums">
          {dateWords(iso(item), now)}
        </time>
        <span className={cn('truncate', TEXT2)}>
          {node.repo ?? 'No project'} · {untilWords(item.at - now)}
        </span>
      </div>
    </Card>
  )
}

/** Two short slashes across the axis: the scale breaks here. */
function BreakMark() {
  return (
    <svg viewBox="0 0 14 16" className="absolute bottom-(--axis) left-0 size-4 translate-y-1/2" aria-hidden="true">
      {/* the gap in the axis is painted in the page's own colour, so the line reads as broken */}
      <rect x="0" y="5" width="14" height="6" className="fill-background" />
      <line x1="2" y1="12" x2="6" y2="4" stroke="var(--basalt-ink)" strokeWidth="1.5" />
      <line x1="8" y1="12" x2="12" y2="4" stroke="var(--basalt-ink)" strokeWidth="1.5" />
    </svg>
  )
}

/** The plan rows and queued Issues that wait for a date, on a time axis from now. One past the horizon sits in the Later cell. */
export function Schedule({ nodes }: { nodes: ChainNode[] }) {
  const now = useNow(60_000)
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const gap = width > 0 ? Math.min(1, (CHIP_REM * REM_PX + 8) / width) : 0.2
  const schedule = scheduleOf(nodes, now, gap)
  const axis = chartLabels.axis({
    domain: [new Date(now), new Date(schedule.end)],
    nice: false,
    format: (date) => format.date(date, 'weekday', { day: 'numeric', timeZone: 'UTC' }),
    size: 12,
  })
  const onAxis = schedule.items.filter((item) => !item.later)
  const later = schedule.items.filter((item) => item.later)
  const lanes = Math.max(1, schedule.lanes)
  const height = `${lanes * LANE_REM + AXIS_REM + STEM_REM}rem`
  const pct = (position: number): string => `${position * 100}%`
  // the first tick can sit a day from Now: its label is left out when the two would touch
  const clearOfNow = (tick: { at: number; text: string }): boolean =>
    width === 0 || tick.at * width >= (NOW_LABEL_PX + tick.text.length * CHAR_PX) / 2 + 8
  // the axis thins its ticks for a proportional face, the labels are mono: walk back from the end tick and drop one a label's width short of the one kept after it
  const labelled: (typeof axis.ticks)[number][] = []
  for (const tick of axis.ticks.filter(clearOfNow).toReversed()) {
    const next = labelled.at(-1)
    const room = next === undefined ? 0 : ((tick.text.length + next.text.length) / 2) * CHAR_PX + 8
    if (next === undefined || width === 0 || (next.at - tick.at) * width >= room) labelled.push(tick)
  }
  labelled.reverse()

  return (
    // the container the axis and the phone list switch on, spaced off the graph above
    <div className="@container flex min-w-0 shrink-0 flex-col pt-6">
      <Section
        title="Schedule"
        summary={`${schedule.items.length} ${schedule.items.length === 1 ? 'waits' : 'wait'} for a date`}
      >
        {/* too narrow for an axis: the same cards, soonest first (the table below reads them out) */}
        <div aria-hidden="true" className="flex flex-col gap-2 @regular:hidden">
          {schedule.items.map((item) => (
            <Chip key={item.node.id} item={item} now={now} testId="schedule-row" />
          ))}
        </div>
        <div className="hidden @regular:block">
          <ScrollArea orientation="horizontal" aria-label="Time axis">
            <div
              className="flex min-w-3xl"
              // where the marks sit and how big they are: custom properties the classes below read
              style={
                {
                  '--height': height,
                  '--axis': `${AXIS_REM}rem`,
                  '--below': `${AXIS_REM - 1.6}rem`,
                  '--chip': `${CHIP_REM}rem`,
                  '--room': `${CHIP_REM + 1}rem`,
                } as CSSProperties
              }
            >
              {/* oxlint-disable-next-line basalt/primitive-bypass -- the plot of the time axis, as tall as its lanes of chips need: a box for them, not a bar sized by a value; no basalt-ui gap */}
              <div className="relative h-(--height) min-w-0 flex-1">
                <div className="absolute right-0 bottom-(--axis) left-6 h-px bg-foreground/60" />
                <div ref={box} aria-hidden="true" className="absolute inset-y-0 right-(--room) left-8">
                  <div className="absolute inset-x-0 top-2 bottom-(--axis)">
                    {axis.ticks.map((tick) => (
                      <div key={tick.value.getTime()} {...tick.line} />
                    ))}
                  </div>
                  <div className="absolute top-2 bottom-(--axis) left-0 w-px bg-foreground/60" />
                  <div
                    className={cn(
                      TEXT2,
                      'absolute bottom-(--below) left-0 -translate-x-1/2 font-mono font-medium whitespace-nowrap',
                    )}
                  >
                    Now
                  </div>
                  <div className="absolute inset-x-0 bottom-(--below) h-4">
                    {labelled.map((tick) => (
                      <div key={tick.value.getTime()} {...tick.label} className={cn(tick.label.className, 'font-mono')}>
                        {tick.text}
                      </div>
                    ))}
                  </div>
                  {onAxis.map((item) => (
                    <div
                      key={`stem-${item.node.id}`}
                      style={
                        {
                          '--at': pct(item.position),
                          '--stem': `${STEM_REM + item.lane * LANE_REM}rem`,
                        } as CSSProperties
                      }
                    >
                      {/* oxlint-disable-next-line basalt/primitive-bypass -- the stem from the axis up to a chip: as long as its lane is high, it states no quantity; no basalt-ui gap */}
                      <div className="absolute bottom-(--axis) left-(--at) h-(--stem) w-px bg-foreground/45" />
                      <div
                        className={cn(
                          'absolute bottom-(--axis) left-(--at) size-2 -translate-x-1/2 translate-y-1/2 rounded-full',
                          // oxlint-disable-next-line basalt/tw-off-law -- the dot where a dated item meets the axis, amber once due: a mark with no word of its own for a Status to carry; no basalt-ui gap
                          item.due ? 'bg-warn' : 'bg-brand',
                        )}
                      />
                    </div>
                  ))}
                  {onAxis.map((item) => (
                    <Chip
                      key={item.node.id}
                      item={item}
                      now={now}
                      className="absolute bottom-(--lift) left-(--at) w-(--chip)"
                      style={
                        {
                          '--at': pct(item.position),
                          '--lift': `${AXIS_REM + STEM_REM + item.lane * LANE_REM}rem`,
                        } as CSSProperties
                      }
                    />
                  ))}
                </div>
              </div>
              {later.length > 0 ? (
                // oxlint-disable-next-line basalt/primitive-bypass -- the Later cell stands as tall as the plot beside it, not sized by a value; no basalt-ui gap
                <div
                  aria-hidden="true"
                  className="relative flex min-h-(--height) w-60 shrink-0 flex-col gap-2 p-3 pb-13"
                >
                  <Section title="Later" headingLevel={3}>
                    {later.map((item) => (
                      <Chip key={item.node.id} item={item} now={now} />
                    ))}
                  </Section>
                  <div className="absolute right-3 bottom-(--axis) left-4 h-px bg-foreground/60 opacity-60" />
                  <BreakMark />
                  <span className={cn('absolute bottom-(--below) left-3', TEXT2)}>beyond 120 days</span>
                </div>
              ) : null}
            </div>
          </ScrollArea>
        </div>
        <div className="sr-only">
          <Table>
            <TableCaption>Plan rows and Issues that wait for a date, soonest first</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Project</TableHead>
                <TableHead>Not before</TableHead>
                <TableHead>UTC</TableHead>
                <TableHead>From now</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {/* oxlint-disable-next-line basalt/primitive-bypass -- the screen-reader reading of the axis above, hidden from sight: nothing to sort, page or open; no basalt-ui gap */}
              {schedule.items.map((item) => (
                <TableRow key={item.node.id}>
                  <TableCell>{item.node.title}</TableCell>
                  <TableCell>{item.node.repo ?? 'No project'}</TableCell>
                  <TableCell>{dateWords(iso(item), now)}</TableCell>
                  <TableCell>{utcWords(iso(item))}</TableCell>
                  <TableCell>{untilWords(item.at - now)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Section>
    </div>
  )
}
