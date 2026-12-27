import { Link } from '@tanstack/react-router'
import { Bars, ChartCard } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { Heading, usePhone } from 'basalt-ui/page'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { Meter } from 'basalt-ui/ui/meter'
import { Status } from 'basalt-ui/ui/status'
import type { ReactNode } from 'react'
import { SERIES } from '@/components/kit/series'
import { Part } from '@/components/overview/part'
import { placeAddress } from '@/lib/place-page'
import { METER_END, type PlaceBlock, type PlacesView, type RunLine } from '@/lib/places'
import { hhmm, type Reading } from '@/lib/sealed'

/** The sentence, one block per machine with the fullest first, then GitHub's jobs and reads in small. */
export function Machines({
  reading,
  at,
  onAt,
}: {
  reading: Reading<PlacesView>
  /** the kept hour, `''` for none */
  at: string
  onAt: (at: string) => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Part name="places-head" reading={reading} height={64}>
        {(view, { old }) => (
          <div data-testid="machines-head" className="flex min-w-0 flex-col gap-1">
            <Heading level={1} size="headline">
              <span className={cn('text-display text-balance', old && 'text-muted-foreground')}>{view.title}</span>
            </Heading>
            {view.line === null ? null : <p className="text-sm text-muted-foreground tabular-nums">{view.line}</p>}
            <p className="text-xs text-muted-foreground">The mark on a meter and the dashed line are the limit.</p>
          </div>
        )}
      </Part>
      <Part name="places" reading={reading} height={480} className="@container" stamp={false}>
        {(view) => (
          <div className="grid min-w-0 grid-cols-1 items-start gap-x-8 gap-y-8 @wide:grid-cols-3">
            {view.machines.map((block) => (
              <Block key={block.key} block={block} at={at} onAt={onAt} />
            ))}
          </div>
        )}
      </Part>
      <Part name="places-github" reading={reading} height={240} className="@container" stamp={false}>
        {(view) => (
          <section aria-label="GitHub" className="flex min-w-0 flex-col gap-4">
            <Heading level={2}>GitHub</Heading>
            <div className="grid min-w-0 grid-cols-1 items-start gap-x-8 gap-y-6 @wide:grid-cols-3">
              {view.github.map((block) => (
                <Block key={block.key} block={block} at={at} onAt={onAt} small />
              ))}
            </div>
          </section>
        )}
      </Part>
    </div>
  )
}

function Block({
  block,
  at,
  onAt,
  small = false,
}: {
  block: PlaceBlock
  at: string
  onAt: (at: string) => void
  small?: boolean
}) {
  const phone = usePhone()
  const { load } = block
  const note = [block.memory, block.reason].filter((words) => words !== null).join(' · ')
  const rest: ReactNode = (
    <>
      <Hours block={block} at={at} onAt={onAt} small={small} />
      <Runs title="Runs now" lines={block.running} more={block.runningMore} />
      <Runs title="Waits" lines={block.waiting} more={block.waitingMore} />
    </>
  )
  return (
    <div data-testid={`place-${block.key}`} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <Heading level={small ? 3 : 2}>
          <Link
            to="/machines/$place"
            params={{ place: placeAddress(block) }}
            search={at === '' ? {} : { at }}
            className="rounded-sm focus-ring hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center"
          >
            {block.name}
          </Link>
        </Heading>
        <PlaceStatus block={block} />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
          <span className={cn('font-semibold', small ? 'text-lg' : 'text-display')}>{load.words}</span>
          <span className="text-sm text-muted-foreground">{block.usage}</span>
        </p>
        <LoadMeter block={block} />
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

/** The load now against its limit, the tick on the track; nothing without a figure. */
export function LoadMeter({ block }: { block: PlaceBlock }) {
  const { load } = block
  return load.share === null ? null : (
    <Meter
      bare
      sentence={`${block.name}: ${load.words} of its limit`}
      value={Math.min(load.share, METER_END)}
      max={METER_END}
      target={1}
      tone={load.full ? 'warn' : 'neutral'}
    />
  )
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
              color: SERIES.quiet,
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

function Runs({ title, lines, more }: { title: string; lines: RunLine[]; more: string | null }) {
  if (lines.length === 0 && more === null) return null
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-sm font-medium">{title}</p>
      <ul className="flex min-w-0 flex-col text-sm tabular-nums">
        {lines.map((line) => (
          <li key={line.key} className="flex min-w-0 items-baseline justify-between gap-3">
            <span className="min-w-0 break-words">{line.words}</span>
            <span className="shrink-0 text-muted-foreground">{line.since}</span>
          </li>
        ))}
        {more === null ? null : <li className="text-muted-foreground">{lines.length === 0 ? more : `and ${more}`}</li>}
      </ul>
    </div>
  )
}
