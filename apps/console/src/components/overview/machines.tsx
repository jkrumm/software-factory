import type { BottleneckModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { Bars, ChartCard, Lines } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { Heading } from 'basalt-ui/page'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { Meter } from 'basalt-ui/ui/meter'
import { Status } from 'basalt-ui/ui/status'
import type { ReactNode } from 'react'
import { SERIES } from '@/components/kit/series'
import { LoadMeter } from '@/components/overview/load-meter'
import { Part } from '@/components/overview/part'
import { capital } from '@/lib/limit-room'
import { useRoomPhone } from '@/lib/pane'
import { placeAddress } from '@/lib/place-page'
import { one, type PlaceBlock, type PlacesView, type RunLine } from '@/lib/places'
import { hhmm, type Reading } from '@/lib/sealed'

/** The left margin of the bars and the lines under them, in px: one column, so both run on the same hours. */
const GUTTER = 40

const LANE_LEGEND = [
  // a square for the filled area, a line for the line: the two greys alone do not tell them apart
  { key: 'agents', label: 'Agents', color: SERIES.quiet, swatch: 'bar' as const },
  { key: 'checks', label: 'Checks', color: SERIES.ink, swatch: 'solid' as const },
]

/** One block per machine, each in its own place, then GitHub's jobs and reads in small. */
export function Machines({
  reading,
  uses,
  at,
  onAt,
}: {
  /** who holds the mini's cores now, shown in its column */
  uses: Reading<Pick<BottleneckModel, 'mini'>>
  reading: Reading<PlacesView>
  /** the kept hour, `''` for none */
  at: string
  onAt: (at: string) => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Part name="places" reading={reading} height={480} className="@container" stamp={false}>
        {(view) => (
          <div className="flex min-w-0 flex-col gap-4">
            <div
              className={cn(
                'grid min-w-0 grid-cols-1 items-start gap-x-6 gap-y-8',
                view.machines.length > 3 ? '@regular:grid-cols-2 @wide:grid-cols-4' : '@wide:grid-cols-3',
              )}
            >
              {view.machines.map((block) => (
                <Block key={block.key} block={block} at={at} onAt={onAt}>
                  {block.key === 'mini' ? (
                    <Part name="mini-uses" reading={uses} height={48} stamp={false}>
                      {({ mini }) => (mini === null ? null : <WhoUses mini={mini} />)}
                    </Part>
                  ) : null}
                </Block>
              ))}
            </div>
          </div>
        )}
      </Part>
      <Part name="places-github" reading={reading} height={32} className="@container" stamp={false}>
        {({ github }) => (
          <section aria-label="GitHub" className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1 border-y border-border py-2 text-sm">
              <Heading level={3}>GitHub</Heading>
              <p className="min-w-0 text-muted-foreground tabular-nums">{github.line}</p>
            </div>
            {github.over.length === 0 ? null : (
              <div className="grid min-w-0 grid-cols-1 items-start gap-x-8 gap-y-6 @wide:grid-cols-3">
                {github.over.map((block) => (
                  <Block key={block.key} block={block} at={at} onAt={onAt} small />
                ))}
              </div>
            )}
          </section>
        )}
      </Part>
    </div>
  )
}

/** Who holds the mini's cores, as one bar; the largest two by name, the others in one. */
function WhoUses({ mini }: { mini: NonNullable<BottleneckModel['mini']> }) {
  const rows = mini.rows.toSorted((a, b) => b.value - a.value)
  const rest = Math.round(rows.slice(2).reduce((sum, row) => sum + row.value, 0) * 10) / 10
  const parts = [...rows.slice(0, 2), ...(rest > 0 ? [{ name: 'others', value: rest }] : [])]
  const words = parts.map((part) => `${part.name} ${part.value}`).join(' · ')
  return (
    <div data-testid="who-uses" className="flex min-w-0 flex-col gap-1 text-sm">
      <p className="font-medium">Who uses it</p>
      <Meter
        sentence={`Cores of the mini by kind of work: ${words}`}
        format={(value) => `${Math.round(value * 10) / 10} cores`}
        max={mini.total}
        parts={parts.map((part, i) => ({
          label: part.name,
          value: part.value,
          tone: 'neutral' as const,
          quiet: i % 2 === 1,
        }))}
      />
      <p className="text-muted-foreground tabular-nums">{words}</p>
    </div>
  )
}

function Block({
  block,
  at,
  onAt,
  small = false,
  children,
}: {
  block: PlaceBlock
  at: string
  onAt: (at: string) => void
  small?: boolean
  children?: ReactNode
}) {
  const phone = useRoomPhone()
  const { load } = block
  // full for another reason than load: the reason stands where the figure stands
  const why = block.state === 'full' && load.share !== null && load.share < 1 ? block.reason : null
  // GitHub's column with no count of this hour is its 24 hours alone: the line above says how full it was
  const counted = !small || load.share !== null
  const note = [block.memory, why === null ? block.reason : null].filter((words) => words !== null).join(' · ')
  const rest: ReactNode = (
    <div className="flex min-w-0 flex-col gap-3 self-start">
      <Hours block={block} at={at} onAt={onAt} small={small} lanes />
      <Runs title="Runs now" lines={block.running} more={block.runningMore} />
      <Runs title="Waits" why={block.waitingWhy} lines={block.waiting} more={block.waitingMore} />
      {children}
    </div>
  )
  return (
    // head, figure and the rest sit on rows shared by the columns, so the charts start at one height
    <div data-testid={`place-${block.key}`} className="row-span-3 grid min-w-0 grid-rows-subgrid gap-y-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <Heading level={small ? 3 : 2}>
          <Link
            to="/limits/machines/$place"
            params={{ place: placeAddress(block) }}
            search={at === '' ? {} : { at }}
            className="rounded-sm focus-ring hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center"
          >
            {block.name}
          </Link>
        </Heading>
        {counted ? <PlaceStatus block={block} /> : null}
      </div>
      {/* an uncounted column keeps the row: its neighbours share it */}
      <div className={cn('min-w-0 flex-col gap-1', counted ? 'flex' : 'invisible flex h-0')}>
        {/* one height for a percent and for words, which stand smaller */}
        <p className="flex min-h-9 flex-wrap items-baseline gap-x-2 tabular-nums">
          <span className={cn('font-semibold', small || why !== null ? 'text-lg' : 'text-display')}>
            {why === null ? load.words : capital(why)}
          </span>
          <span className="text-sm text-muted-foreground">{block.usage}</span>
        </p>
        <LoadMeter name={block.name} load={load} full={load.full} />
        {note === '' ? null : <p className="text-sm break-words text-muted-foreground">{note}</p>}
      </div>
      {phone ? (
        <Collapsible>
          <CollapsibleTrigger variant="row">Hours and work</CollapsibleTrigger>
          <CollapsibleContent>
            <div className="pt-2">{rest}</div>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        rest
      )}
    </div>
  )
}

export function PlaceStatus({ block }: { block: PlaceBlock }) {
  if (block.stateWords === null) return null
  const tone = block.state === 'full' ? 'warn' : block.state === 'room' ? 'good' : 'neutral'
  return <Status tone={tone}>{block.stateWords}</Status>
}

/** The last 24 hours against the limit, on the one clock of all places; a click keeps the hour. */
export function Hours({
  block,
  at,
  onAt,
  small,
  tall = false,
  lanes = false,
}: {
  block: PlaceBlock
  at: string
  onAt: (at: string) => void
  small: boolean
  tall?: boolean
  /** the checks and agents under the bars, on the same hours */
  lanes?: boolean
}) {
  const lane = lanes ? block.lane : []
  // one cursor per machine: a hover on either pane reads both at that time
  const shared = lane.length === 0 ? {} : { cursor: `place-${block.key}`, tooltip: { follow: true } }
  const kept = block.points.find((point) => point.key === at) ?? null
  const bars = (box: { height: number | 'fill' }) => (
    <Bars
      {...shared}
      label={`${block.name}: share of its limit, by the hour`}
      height={box.height}
      data={block.points}
      x={{ value: (point) => point.at, format: (x) => hhmm(+x), ticks: 2 }}
      y={{
        domain: [0, block.top],
        format: (n) => `${n} %`,
        ticks: [0, 100],
        ...(lane.length === 0 ? {} : { gutter: GUTTER }),
      }}
      series={[
        {
          mark: 'bar',
          key: 'used',
          label: 'Of its limit',
          color: SERIES.bar,
          y: (point) => point.pct,
          highlight: (point) => (point.pct ?? 0) >= 100,
        },
      ]}
      refLines={[{ value: 100, color: SERIES.warn, dashed: true }]}
      selection={{ selected: kept, onSelect: (point) => onAt(point?.key ?? '') }}
    />
  )
  const head = {
    title: tall ? 'Load against its limit, last 24 hours' : kept === null ? 'At limit, 24 h' : 'Last 24 hours',
    headingLevel: small ? (4 as const) : (3 as const),
    flat: true,
    // a place's own page says the hours at the limit in its head, so its chart names only a clicked hour
    figure:
      tall && kept === null
        ? undefined
        : {
            value: kept === null ? block.atLimit : kept.pct === null ? '–' : `${kept.pct} %`,
            period: kept === null ? block.atLimitWords : `at ${hhmm(kept.at)}`,
          },
  }
  if (lane.length === 0) return <ChartCard {...head} height={tall ? 'tall' : 'short'} chart={bars} />
  return (
    <ChartCard
      {...head}
      height="tall"
      legend={LANE_LEGEND}
      panes={[
        { weight: 3, chart: bars },
        { weight: 2, chart: (box) => <Lane block={block} height={box.height} /> },
      ]}
    />
  )
}

/** The checks and agents of a machine, a point every 20 minutes on the hours of the bars above. */
function Lane({ block, height }: { block: PlaceBlock; height: number | 'fill' }) {
  const first = block.points[0]
  const last = block.points.at(-1)
  return (
    <Lines
      cursor={`place-${block.key}`}
      label={`${block.name}: checks running and agents at work`}
      height={height}
      data={block.lane}
      x={{
        value: (point) => point.at,
        format: (x) => hhmm(+x),
        // the hours are named on the bars above
        ticks: [],
        ...(first && last ? { domain: [first.at, new Date(last.at.getTime() + 3_600_000)] as const } : {}),
      }}
      y={{ domain: [0, block.laneTop], ticks: [block.laneTop], gutter: GUTTER }}
      // the card's legend row names the two lines
      naming="legend"
      tooltip={{
        follow: true,
        // one product a row: a joined list is wider than the card and pushes the counts out of it
        rows: (point) => point.products.map((product, i) => ({ label: i === 0 ? 'Checks of' : '', value: product })),
      }}
      series={[
        {
          mark: 'line',
          curve: 'linear',
          area: 'fade',
          legend: false,
          key: 'agents',
          label: 'Agents',
          color: SERIES.quiet,
          format: one,
          y: (point) => point.agents,
        },
        {
          mark: 'line',
          curve: 'linear',
          legend: false,
          key: 'checks',
          label: 'Checks',
          color: SERIES.ink,
          format: one,
          y: (point) => point.checks,
        },
      ]}
    />
  )
}

function Runs({
  title,
  why = null,
  lines,
  more,
}: {
  title: string
  why?: string | null
  lines: RunLine[]
  more: string | null
}) {
  if (lines.length === 0 && more === null) return null
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-sm font-medium">
        {title} {why === null ? null : <span className="font-normal text-muted-foreground">{why}</span>}
      </p>
      <ul className="flex min-w-0 flex-col text-sm tabular-nums">
        {lines.map((line) => (
          <li key={line.key} className="flex min-w-0 items-baseline justify-between gap-3">
            {line.issue === null ? (
              <span className="min-w-0 break-words">{line.words}</span>
            ) : (
              <Link
                to="/issues/$id"
                params={{ id: String(line.issue) }}
                className="min-w-0 rounded-sm break-words focus-ring hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
              >
                {line.words}
              </Link>
            )}
            <span className="shrink-0 text-muted-foreground">{line.since}</span>
          </li>
        ))}
        {more === null ? null : <li className="text-muted-foreground">{lines.length === 0 ? more : `+ ${more}`}</li>}
      </ul>
    </div>
  )
}
