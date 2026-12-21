import type { PlanRoadmapChunk, PlanRoadmapEntry } from '@software-factory/contract'
import { CaretRightIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { type chartLabels, MiniBars } from 'basalt-ui/charts'
import { cn, vars } from 'basalt-ui/core/cn'
import { Badge } from 'basalt-ui/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { Pressable } from 'basalt-ui/ui/button'
import { Progress } from 'basalt-ui/ui/progress'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import type { SizeClass } from 'basalt-ui/page'
import {
  chunkSentence,
  clusterMarks,
  donePercent,
  estimateBar,
  estimateWords,
  type LegendKind,
  marksOnAxis,
  percentOf,
  phaseWords,
  projectOfPlan,
  type RoadmapAxis,
  rowsLabel,
  sentenceOf,
  SHIPPED_PERCENT,
  shippedDays,
  shippedSentence,
  shippedValues,
} from '@/lib/plan-roadmap'

/**
 * One grid for the row, its chunks and the header: name, rows built, the axis, the phase word. A phone has no axis: the
 * name and the phase stand on one line and the bar under them. The desk keeps the bar under the name too, so the name has
 * room beside the axis; the tablet's row is one line of four columns.
 */
export const gridOf = (dense: boolean) => ({
  row: cn(
    'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 @regular:gap-y-0',
    dense
      ? '@regular:grid-cols-[minmax(0,7fr)_minmax(--spacing(24),4fr)_minmax(0,9fr)_--spacing(32)]'
      : '@regular:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_--spacing(32)]',
  ),
  name: 'min-w-0',
  bar: cn(
    'col-span-2 row-start-2 min-w-0 pl-7 @regular:col-span-1',
    dense ? '@regular:row-start-auto @regular:pl-0' : '@regular:col-start-1',
  ),
  axis: cn(
    'hidden min-w-0 items-center @regular:flex',
    !dense && '@regular:col-start-2 @regular:row-span-2 @regular:row-start-1',
  ),
  phase: cn(
    'col-start-2 row-start-1 min-w-0 justify-self-end @regular:justify-self-start',
    dense ? '@regular:col-start-auto @regular:row-start-auto' : '@regular:col-start-3 @regular:row-span-2',
  ),
})

export type Axis = ReturnType<typeof chartLabels.axis>

/** The series colours as the variables the pair declares: the gates amber, the estimate blue, one kind one colour. */
const GATE = 'var(--basalt-console-s4)'
const ESTIMATE = 'var(--basalt-console-s1)'
/** The ground the marks stand on, so the estimate's line does not run through an open one. */
const SURFACE = 'var(--basalt-inset)'
export const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** The rows done as a bar and its figure; the roadmap row and the Pulse's plan line draw it the same. */
export function DoneBar({
  rows,
  sentence,
  figureId,
  unit,
  unitAlways,
}: {
  rows: { done: number; total: number }
  sentence: string
  figureId?: string
  /** what the figure counts, said where no column header does */
  unit?: string
  /** say the unit at every width: a list with no column header above the figure */
  unitAlways?: boolean
}) {
  return (
    <div className="flex items-center gap-2">
      <Progress value={donePercent(rows)} aria-label={sentence} className="min-w-0 flex-1" />
      <span
        data-testid={figureId}
        className="min-w-14 shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums"
      >
        {rowsLabel(rows)}
        {unit ? <span className={unitAlways ? undefined : '@regular:hidden'}> {unit}</span> : null}
      </span>
    </div>
  )
}

/** The shapes of the axis, drawn once for the rows and their legend; each takes its `--tone` from the box around it. */
const DIAMOND = <span aria-hidden="true" className="size-2.5 shrink-0 rotate-45 bg-(--tone)" />
const RING = (
  <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full border-2 border-(--tone) bg-(--surface)" />
)
const DASHES = 'border-t-2 border-dashed border-(--tone)'

/** One legend entry's mark, 16 px, as the axis draws it; "+N beyond the axis" starts with its own. */
export function Glyph({ kind }: { kind: Exclude<LegendKind, 'beyond'> }) {
  return (
    <span
      aria-hidden="true"
      style={vars({ '--tone': kind === 'gate' ? GATE : ESTIMATE, '--surface': SURFACE })}
      className="flex size-4 shrink-0 items-center justify-center"
    >
      {kind === 'shipped' ? (
        <span className="w-full">
          <MiniBars points={[{ value: 1 }, { value: 3 }, { value: 2 }]} max={3} height={16} sentence="" summary="" />
        </span>
      ) : null}
      {kind === 'estimate' ? <span className={cn('w-full', DASHES)} /> : null}
      {kind === 'gate' ? DIAMOND : null}
      {kind === 'read' ? RING : null}
    </span>
  )
}

/** Gates are amber diamonds, dated reads open circles; each a 24 px target with its tooltip. */
function Marks({ entry, axis }: { entry: PlanRoadmapEntry; axis: RoadmapAxis }) {
  const { shown } = marksOnAxis(entry, axis)
  return (
    <>
      {clusterMarks(shown).map(({ kind, at, count, words }) => (
        <span
          key={`${kind}-${at}`}
          style={vars({ '--at': `${at}%`, '--tone': kind === 'owner' ? GATE : ESTIMATE, '--surface': SURFACE })}
          className="absolute top-1/2 left-(--at) z-1 size-6 -translate-x-1/2 -translate-y-1/2"
        >
          <Tooltip label={words}>
            <Pressable size="fill" aria-label={words} data-testid={kind === 'owner' ? 'roadmap-gate' : 'roadmap-read'}>
              <span className="flex size-full items-center justify-center">
                {count > 1 ? (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full border border-(--tone) bg-(--surface) text-xs tabular-nums">
                    {count}
                  </span>
                ) : kind === 'owner' ? (
                  DIAMOND
                ) : (
                  RING
                )}
              </span>
            </Pressable>
          </Tooltip>
        </span>
      ))}
    </>
  )
}

/** The gates and reads the axis has no day for, as a count in the gutter beside it, so no line of the axis crosses it. */
function Beyond({ entry, axis }: { entry: PlanRoadmapEntry; axis: RoadmapAxis }) {
  const { off } = marksOnAxis(entry, axis)
  return (
    <span className="flex h-6 w-8 shrink-0 justify-end">
      {off.length > 0 ? (
        <Tooltip label={off.map((mark) => mark.title).join('; ')}>
          <Pressable size="none" aria-label={`${off.length} more beyond the axis`} data-testid="roadmap-beyond">
            <span className="flex h-6 min-w-6 items-center justify-end px-1 text-xs text-muted-foreground tabular-nums">{`+${off.length}`}</span>
          </Pressable>
        </Tooltip>
      ) : null}
    </span>
  )
}

/** The time axis of one plan: the grid, today, the shipped days, the estimate, then the marks ahead. */
function Track({
  entry,
  axis,
  ticks,
  most,
  dense,
}: {
  entry: PlanRoadmapEntry
  axis: RoadmapAxis
  ticks: Axis
  most: number
  dense: boolean
}) {
  const days = shippedDays(entry, axis)
  const estimate = estimateBar(entry, axis)
  return (
    <div data-testid="roadmap-track" className={cn('relative min-w-0 flex-1', dense ? 'h-6' : 'h-9')}>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        {ticks.ticks.map((tick) => (
          <span key={tick.at} {...tick.line} />
        ))}
        {/* today is a reference, not a series: the ink, no hue of its own */}
        <span
          style={vars({ '--at': `${percentOf(axis, axis.now)}%` })}
          className="absolute inset-y-0 left-(--at) w-px bg-muted-foreground"
        />
      </div>
      <div
        style={vars({ '--shipped': `${SHIPPED_PERCENT}%` })}
        className={cn('pointer-events-none absolute left-0 w-(--shipped)', dense ? 'bottom-0.5' : 'bottom-1')}
      >
        <MiniBars
          points={shippedValues(days, most).map((value) => ({ value: value === 0 ? null : value }))}
          max={most}
          height={dense ? 20 : 24}
          sentence={shippedSentence(entry, days)}
          summary=""
        />
      </div>
      {estimate ? (
        <span
          style={vars({ '--from': `${estimate.from}%`, '--span': `${estimate.span}%`, '--tone': ESTIMATE })}
          className="absolute top-1/2 left-(--from) h-6 w-(--span) min-w-6 -translate-y-1/2"
        >
          <Tooltip label={estimateWords(entry)}>
            <Pressable size="fill" aria-label={estimateWords(entry)} data-testid="roadmap-estimate">
              <span aria-hidden="true" className="block size-full" />
            </Pressable>
          </Tooltip>
        </span>
      ) : null}
      {/* the line is as long as the estimate, 12 px at least so a few hours still show; its target above is 24 px */}
      {estimate ? (
        <span
          aria-hidden="true"
          style={vars({ '--from': `${estimate.from}%`, '--span': `${estimate.span}%`, '--tone': ESTIMATE })}
          className={cn('pointer-events-none absolute top-1/2 left-(--from) w-(--span) min-w-3', DASHES)}
        />
      ) : null}
      {estimate === null ? (
        <span
          style={vars({ '--at': `${percentOf(axis, axis.now)}%` })}
          className="absolute top-1/2 left-(--at) size-6 -translate-y-1/2"
        >
          <Tooltip label={estimateWords(entry)}>
            <Pressable size="fill" aria-label={estimateWords(entry)} data-testid="roadmap-unknown">
              <span aria-hidden="true" className="flex size-full items-center pl-1 text-xs text-muted-foreground">
                –
              </span>
            </Pressable>
          </Tooltip>
        </span>
      ) : null}
      <Marks entry={entry} axis={axis} />
    </div>
  )
}

function ChunkLine({ chunk, dense }: { chunk: PlanRoadmapChunk; dense: boolean }) {
  const grid = gridOf(dense)
  const sentence = chunkSentence(chunk)
  return (
    <li data-testid="roadmap-chunk" className={cn(grid.row, 'rounded-md px-2 py-1')}>
      <div className={cn(grid.name, 'pl-7')}>
        <span className="block min-h-6 min-w-0 content-center">
          <Tooltip label={sentence}>
            <Pressable size="none">
              <span className="block truncate text-left text-sm">{chunk.name}</span>
            </Pressable>
          </Tooltip>
        </span>
      </div>
      <div className={grid.bar}>
        <DoneBar rows={chunk} sentence={sentence} />
      </div>
    </li>
  )
}

/** One plan: a caret that opens its chunks, its name (a link to the project's Plan tab), the rows built, the axis, its phase. */
export function RoadmapRow({
  entry,
  axis,
  ticks,
  most,
  size,
}: {
  entry: PlanRoadmapEntry
  axis: RoadmapAxis
  ticks: Axis
  most: number
  /** the tablet's row is one line of 24 px, so every plan's phase stands on one screen; the desk has room for a long name */
  size: SizeClass
}) {
  const dense = size === 'medium'
  const grid = gridOf(dense)
  const sentence = sentenceOf(entry)
  // a long name is cut at every width, so the tooltip holds it whole, with the outcome behind it
  const hint = [entry.name, entry.outcome].filter(Boolean).join(': ')
  const name = (
    <Link
      to="/projects/$name/plan"
      params={{ name: projectOfPlan(entry.plan) }}
      className={cn(LINK, 'flex min-h-6 min-w-6 items-center text-sm font-semibold')}
    >
      <span className={cn('min-w-0', size === 'expanded' ? 'line-clamp-3 wrap-anywhere' : 'truncate')}>
        {entry.name}
      </span>
    </Link>
  )
  return (
    <li data-testid="roadmap-row" className="flex min-w-0 flex-col">
      <Collapsible>
        <div className={cn(grid.row, 'rounded-md px-2 hover:bg-muted', dense ? 'py-0' : 'py-2 @regular:py-1.5')}>
          <div className={cn(grid.name, 'flex items-center gap-1')}>
            {entry.chunks.length > 0 ? (
              <CollapsibleTrigger
                aria-label={`Chunks of ${entry.name}`}
                className="group flex size-6 shrink-0 items-center justify-center"
              >
                <CaretRightIcon
                  aria-hidden="true"
                  className="size-3 text-muted-foreground group-aria-expanded:rotate-90"
                />
              </CollapsibleTrigger>
            ) : (
              <span aria-hidden="true" className="size-6 shrink-0" />
            )}
            <Tooltip label={hint}>{name}</Tooltip>
          </div>
          <div className={grid.bar}>
            <DoneBar rows={{ done: entry.built, total: entry.buildTotal }} sentence={sentence} unit="built" />
          </div>
          <div className={grid.axis}>
            <Track entry={entry} axis={axis} ticks={ticks} most={most} dense={dense} />
            <Beyond entry={entry} axis={axis} />
          </div>
          <div className={grid.phase}>
            <Badge tone="neutral">{phaseWords(entry)}</Badge>
          </div>
        </div>
        {entry.chunks.length > 0 ? (
          <CollapsibleContent>
            <ul aria-label={`Chunks of ${entry.name}`} className="flex flex-col">
              {entry.chunks.map((chunk) => (
                <ChunkLine key={chunk.name} chunk={chunk} dense={dense} />
              ))}
            </ul>
          </CollapsibleContent>
        ) : null}
      </Collapsible>
    </li>
  )
}
