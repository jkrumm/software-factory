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
import {
  chunkSentence,
  donePercent,
  estimateBar,
  estimateWords,
  marksOnAxis,
  percentOf,
  projectOfPlan,
  type RoadmapAxis,
  rowsLabel,
  sentenceOf,
  SHIPPED_PERCENT,
  shippedDays,
  shippedSentence,
  shippedValues,
  STATE_WORDS,
  stateTone,
} from '@/lib/plan-roadmap'

/**
 * One grid for the row, its chunks and the header: name, rows done, the axis, the state word. A phone has no axis: the
 * name and the state stand on one line and the bar under them.
 */
export const GRID = 'grid grid-cols-2 items-center gap-x-3 gap-y-1 @regular:grid-cols-24 @regular:gap-y-0'
export const SPAN = {
  name: 'min-w-0 @regular:col-span-7 @wide:col-span-6',
  bar: 'col-span-2 row-start-2 min-w-0 @regular:col-span-4 @regular:row-start-auto @wide:col-span-3',
  axis: 'hidden min-w-0 @regular:col-span-9 @regular:block @wide:col-span-11',
  state:
    'col-start-2 row-start-1 min-w-0 justify-self-end @regular:col-span-4 @regular:col-start-auto @regular:row-start-auto @regular:justify-self-start',
} as const

export type Axis = ReturnType<typeof chartLabels.axis>

/** The series colours as the variables the pair declares: the gates amber, the estimate blue, one kind one colour. */
const GATE = 'var(--basalt-console-s4)'
const ESTIMATE = 'var(--basalt-console-s1)'
/** Today's rule is the brand, the one accent of the Console. */
const TODAY = 'var(--basalt-brand)'

const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

function DoneBar({ rows, sentence }: { rows: { done: number; total: number }; sentence: string }) {
  return (
    <div className="flex items-center gap-2">
      <Progress value={donePercent(rows)} aria-label={sentence} className="min-w-0 flex-1" />
      <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{rowsLabel(rows)}</span>
    </div>
  )
}

/** Gates are amber diamonds, dated reads open circles; each a 24 px target with its tooltip. */
function Marks({ entry, axis }: { entry: PlanRoadmapEntry; axis: RoadmapAxis }) {
  const { shown, off } = marksOnAxis(entry, axis)
  return (
    <>
      {shown.map(({ mark, at, words }, index) => (
        <span
          key={`${mark.row ?? ''}-${mark.kind}-${index}`}
          style={vars({ '--at': `${at}%`, '--tone': mark.kind === 'owner' ? GATE : ESTIMATE })}
          className="absolute top-1/2 left-(--at) z-1 size-6 -translate-x-1/2 -translate-y-1/2"
        >
          <Tooltip label={words}>
            <Pressable
              size="fill"
              aria-label={words}
              data-testid={mark.kind === 'owner' ? 'roadmap-gate' : 'roadmap-read'}
            >
              <span className="flex size-full items-center justify-center">
                {mark.kind === 'owner' ? (
                  <span aria-hidden="true" className="size-2.5 shrink-0 rotate-45 bg-(--tone)" />
                ) : (
                  <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full border-2 border-(--tone)" />
                )}
              </span>
            </Pressable>
          </Tooltip>
        </span>
      ))}
      {off.length > 0 ? (
        <span className="absolute top-1/2 right-0 z-1 h-6 -translate-y-1/2">
          <Tooltip label={off.map((mark) => mark.title).join('; ')}>
            <Pressable size="fill" aria-label={`${off.length} more beyond the axis`}>
              <span className="px-1 text-xs text-muted-foreground tabular-nums">{`+${off.length}`}</span>
            </Pressable>
          </Tooltip>
        </span>
      ) : null}
    </>
  )
}

/** The time axis of one plan: the grid, today, the shipped days, the estimate, then the marks ahead. */
function Track({
  entry,
  axis,
  ticks,
  most,
}: {
  entry: PlanRoadmapEntry
  axis: RoadmapAxis
  ticks: Axis
  most: number
}) {
  const days = shippedDays(entry, axis)
  const estimate = estimateBar(entry, axis)
  return (
    <div data-testid="roadmap-track" className="relative h-9">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        {ticks.ticks.map((tick) => (
          <span key={tick.at} {...tick.line} />
        ))}
        <span
          style={vars({ '--at': `${percentOf(axis, axis.now)}%`, '--tone': TODAY })}
          className="absolute inset-y-0 left-(--at) w-px bg-(--tone)"
        />
      </div>
      <div
        style={vars({ '--shipped': `${SHIPPED_PERCENT}%` })}
        className="pointer-events-none absolute bottom-1 left-0 w-(--shipped)"
      >
        <MiniBars
          points={shippedValues(days, most).map((value) => ({ value: value === 0 ? null : value }))}
          max={most}
          height={24}
          sentence={shippedSentence(entry, days)}
          summary=""
        />
      </div>
      {estimate ? (
        <span
          style={vars({ '--from': `${estimate.from}%`, '--span': `${estimate.span}%`, '--tone': ESTIMATE })}
          className="absolute top-1/2 left-(--from) h-6 w-(--span) -translate-y-1/2"
        >
          <Tooltip label={estimateWords(entry)}>
            <Pressable size="fill" aria-label={estimateWords(entry)} data-testid="roadmap-estimate">
              <span aria-hidden="true" className="flex size-full items-center">
                <span className="w-full border-t-2 border-dashed border-(--tone)" />
              </span>
            </Pressable>
          </Tooltip>
        </span>
      ) : null}
      <Marks entry={entry} axis={axis} />
    </div>
  )
}

function ChunkLine({ chunk }: { chunk: PlanRoadmapChunk }) {
  const sentence = chunkSentence(chunk)
  return (
    <li data-testid="roadmap-chunk" className={cn(GRID, 'rounded-md px-2 py-1')}>
      <div className={cn(SPAN.name, 'pl-7')}>
        <span className="block min-h-6 min-w-0 content-center">
          <Tooltip label={sentence}>
            <Pressable size="none">
              <span className="block truncate text-left text-sm">{chunk.name}</span>
            </Pressable>
          </Tooltip>
        </span>
      </div>
      <div className={SPAN.bar}>
        <DoneBar rows={chunk} sentence={sentence} />
      </div>
    </li>
  )
}

/** One plan: a caret that opens its chunks, its name (a link to the project's Plan tab), the rows done, the axis, its state. */
export function RoadmapRow({
  entry,
  axis,
  ticks,
  most,
}: {
  entry: PlanRoadmapEntry
  axis: RoadmapAxis
  ticks: Axis
  most: number
}) {
  const sentence = sentenceOf(entry)
  return (
    <li data-testid="roadmap-row" className="flex min-w-0 flex-col">
      <Collapsible>
        <div className={cn(GRID, 'rounded-md px-2 py-0.5 hover:bg-muted')}>
          <div className={cn(SPAN.name, 'flex items-center gap-1')}>
            {entry.chunks.length > 0 ? (
              <CollapsibleTrigger
                aria-label={`Chunks of ${entry.title}`}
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
            <Link
              to="/projects/$name/plan"
              params={{ name: projectOfPlan(entry.plan) }}
              title={entry.title}
              className={cn(LINK, 'min-h-6 min-w-0 truncate content-center text-sm font-semibold')}
            >
              {entry.title}
            </Link>
          </div>
          <div className={SPAN.bar}>
            <DoneBar rows={entry.rows} sentence={sentence} />
          </div>
          <div className={SPAN.axis}>
            <Track entry={entry} axis={axis} ticks={ticks} most={most} />
          </div>
          <div className={SPAN.state}>
            <Badge tone={stateTone(entry.state)}>{STATE_WORDS[entry.state]}</Badge>
          </div>
        </div>
        {entry.chunks.length > 0 ? (
          <CollapsibleContent>
            <ul aria-label={`Chunks of ${entry.title}`} className="flex flex-col">
              {entry.chunks.map((chunk) => (
                <ChunkLine key={chunk.name} chunk={chunk} />
              ))}
            </ul>
          </CollapsibleContent>
        ) : null}
      </Collapsible>
    </li>
  )
}
