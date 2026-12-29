import { STRETCH } from '@/components/flow/frame'
import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { CameBack } from '@/components/flow/back'
import { Dot } from '@/components/flow/dot'
import { QueueBox } from '@/components/flow/queue'
import { Longest, Ticks, UsualLine } from '@/components/flow/river'
import { SourceRows } from '@/components/flow/sources'
import type { Roving } from '@/components/mark'
import { stationLink } from '@/components/overview/belt'
import { agentsAtWork, type FlowPicture, minutesWords, type Station, swarm } from '@/lib/flow-picture'
import { format } from '@/lib/format'
import { listOf } from '@/lib/shipped'

function Track({
  station,
  width,
  now,
  agents,
  roving,
}: {
  station: Station
  width: number
  now: number
  agents: number
  roving: Roving
}) {
  const tall = station.dots.length > 8
  const placed = swarm(station, width, tall ? 56 : 28, 12)
  return (
    <li data-place={station.id} data-station={station.id} className="relative flex min-w-0 flex-col gap-1">
      <p className="flex items-baseline justify-between gap-2">
        <span className="flex items-baseline gap-1.5">
          <Link {...stationLink(station.id)} className={cn('rounded-sm text-sm focus-ring hover:underline', STRETCH)}>
            {station.name}
          </Link>
          <span
            className={cn('text-sm font-semibold tabular-nums', station.dots.length === 0 && 'text-muted-foreground')}
          >
            {station.dots.length}
          </span>
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {station.usual === null ? '' : `usually ${minutesWords(station.usual)}`}
        </span>
      </p>
      {station.dots.length === 0 ? null : (
        <>
          <div className={cn('relative rounded-sm bg-muted', tall ? 'h-14' : 'h-7')}>
            <UsualLine station={station} width={width} />
            {placed.map((dot) => (
              <Dot key={dot.issue} dot={dot} station={station} now={now} roving={roving} />
            ))}
          </div>
          <Ticks station={station} width={width} />
          <Longest station={station} agents={agents} now={now} />
        </>
      )}
    </li>
  )
}

/** The picture from top to bottom: sources, queue, one track a station, who sees what shipped, what came back. */
export function Narrow({
  picture,
  width,
  now,
  roving,
}: {
  picture: FlowPicture
  width: number
  now: number
  roving: Roving
}) {
  const { sources, queue, stations, shipped, back } = picture
  const agents = agentsAtWork(stations)
  return (
    <>
      <SourceRows sources={sources} />
      <QueueBox queue={queue} />
      <ul className="flex flex-col gap-3">
        {stations.map((station) => (
          <Track key={station.id} station={station} width={width} now={now} agents={agents} roving={roving} />
        ))}
      </ul>
      <section aria-label="Shipped" data-place="live" data-testid="flow-live" className="flex flex-col">
        <Link
          {...listOf({ window: '24h' })}
          className="flex items-baseline justify-between rounded-sm text-sm focus-ring hover:underline pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          <span>Shipped in 24 hours</span>
          <span className="font-semibold tabular-nums">
            {shipped.total === null ? '–' : format.number(shipped.total)}
          </span>
        </Link>
        {shipped.outs === null ? <p className="text-xs text-muted-foreground">who sees it: not read</p> : null}
        {shipped.outs?.map((out) => {
          const words = (
            <>
              <span>{out.name}</span>
              <span className="tabular-nums">{format.number(out.count)}</span>
            </>
          )
          const look =
            'flex justify-between text-xs text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:items-center'
          return out.id === 'otherWork' ? (
            <p key={out.id} className={look}>
              {words}
            </p>
          ) : (
            <Link
              key={out.id}
              {...listOf({ window: '24h', seenBy: out.id })}
              className={cn(look, 'rounded-sm focus-ring hover:underline')}
            >
              {words}
            </Link>
          )
        })}
      </section>
      <CameBack back={back} refused />
    </>
  )
}
