import type { BottleneckModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { Bars, ChartCard } from 'basalt-ui/charts'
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
import type { PlaceBlock, PlacesView, RunLine } from '@/lib/places'
import { hhmm, type Reading } from '@/lib/sealed'

/** One block per machine with the fullest first, then GitHub's jobs and reads in small. */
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
            <div className="grid min-w-0 grid-cols-1 items-start gap-x-8 gap-y-8 @wide:grid-cols-3">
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
            <p className="text-xs text-muted-foreground">Mark and dashed line: the limit.</p>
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

/** Who holds the mini's cores, as one bar; the largest four by name, the others in one. */
function WhoUses({ mini }: { mini: NonNullable<BottleneckModel['mini']> }) {
  const rows = mini.rows.toSorted((a, b) => b.value - a.value)
  const rest = Math.round(rows.slice(4).reduce((sum, row) => sum + row.value, 0) * 10) / 10
  const parts = [...rows.slice(0, 4), ...(rest > 0 ? [{ name: 'rest', value: rest }] : [])]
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
    <>
      <Hours block={block} at={at} onAt={onAt} small={small} />
      <Runs title="Runs now" lines={block.running} more={block.runningMore} />
      <Runs title="Waits" why={block.waitingWhy} lines={block.waiting} more={block.waitingMore} />
      {children}
    </>
  )
  return (
    <div data-testid={`place-${block.key}`} className="flex min-w-0 flex-col gap-3">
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
      <div className={cn('min-w-0 flex-col gap-1', counted ? 'flex' : 'hidden')}>
        <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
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
            <div className="flex min-w-0 flex-col gap-3 pt-2">{rest}</div>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        rest
      )}
    </div>
  )
}

export function PlaceStatus({ block }: { block: PlaceBlock }) {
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
}: {
  block: PlaceBlock
  at: string
  onAt: (at: string) => void
  small: boolean
  tall?: boolean
}) {
  const kept = block.points.find((point) => point.key === at) ?? null
  return (
    <ChartCard
      title={tall ? 'Load against its limit, last 24 hours' : 'Last 24 hours'}
      headingLevel={small ? 4 : 3}
      flat
      height={tall ? 'tall' : 'short'}
      // a place's own page says the hours at the limit in its head, so its chart names only a clicked hour
      {...(tall && kept === null
        ? {}
        : {
            figure: {
              value: kept === null ? block.atLimit : kept.pct === null ? '–' : `${kept.pct} %`,
              period: kept === null ? block.atLimitWords : `at ${hhmm(kept.at)}`,
            },
          })}
      chart={(box) => (
        <Bars
          label={`${block.name}: share of its limit, by the hour`}
          height={box.height}
          data={block.points}
          x={{ value: (point) => point.at, format: (x) => hhmm(+x) }}
          y={{ domain: [0, block.top], format: (n) => `${n} %` }}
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
      )}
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
        {more === null ? null : <li className="text-muted-foreground">{lines.length === 0 ? more : `and ${more}`}</li>}
      </ul>
    </div>
  )
}
