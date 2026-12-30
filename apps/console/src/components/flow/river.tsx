import { BAND, MARK, HEAD, COUNT, SHIPPED_WIDE, STRETCH } from '@/components/flow/frame'
import { Link } from '@tanstack/react-router'
import { cn, vars } from 'basalt-ui/core/cn'
import { Status, statusVariants } from 'basalt-ui/ui/status'
import { Return } from '@/components/flow/back'
import { DotLabel, Dot } from '@/components/flow/dot'
import { Outs } from '@/components/flow/shipped-fan'
import type { Roving } from '@/components/mark'
import { stationLink } from '@/components/overview/belt'
import { listLink } from '@/lib/flow-links'
import { timeWords } from '@/lib/sealed'
import {
  BACK_LISTS,
  type FlowPicture,
  minutesWords,
  agentsAtWork,
  namedOf,
  refusedWords,
  scaleOf,
  type Station,
  STEP,
  swarm,
  USUAL,
} from '@/lib/flow-picture'

const SHIPPED_MID = 152

/** Where the ticks of 2, 4 and 8 times the usual stand in a track of `width`. */
export function Ticks({ station, width }: { station: Station; width: number }) {
  return (
    <div aria-hidden className="relative h-5">
      {station.usual === null
        ? null
        : [1, 2, 3].map((step) => (
            <span
              key={step}
              className="absolute top-0 left-(--tick) flex -translate-x-1/2 flex-col items-center text-xs text-muted-foreground"
              style={vars({ '--tick': `${10 + (USUAL + STEP * step) * (width - 20)}px` })}
            >
              <span className="h-1 border-l border-border" />
              {step === 2 && STEP * (width - 20) < 17 ? '' : `${2 ** step}x`}
            </span>
          ))}
    </div>
  )
}

/** The dashed line at the usual time of a track. */
export const UsualLine = ({ station, width }: { station: Station; width: number }) =>
  station.usual === null ? null : (
    <span
      aria-hidden
      className="absolute inset-y-0 left-(--usual) border-l border-dashed border-muted-foreground/50"
      style={vars({ '--usual': `${10 + USUAL * (width - 20)}px` })}
    />
  )

/** Where one station hands to the next: a chevron cut out of the band. */
const Seam = () => (
  <svg aria-hidden viewBox="0 0 10 128" className="absolute inset-y-0 left-0 h-32 w-2.5 fill-none stroke-card">
    <path d="M0 0 L8 64 L0 128" strokeWidth={2} />
  </svg>
)

/** The amber mark of a stay that stands long: its word is left out where the line above already says long. */
function StuckMark({ wordless }: { wordless: boolean }) {
  return wordless ? (
    <span aria-hidden className={statusVariants({ tone: 'warn' })} />
  ) : (
    <Status tone="warn">long here</Status>
  )
}

/** The one that stands longest at a station, named under it. */
export function Longest({ station, agents, now }: { station: Station; agents: number; now: number }) {
  const worst = namedOf(station, agents)
  if (!worst) return null
  const wordless = worst.until === null && worst.long?.stay.saysLong === true
  return (
    <Link
      to="/issues/$id"
      params={{ id: String(worst.number) }}
      className="relative z-2 block rounded-sm text-xs focus-ring hover:underline pointer-coarse:min-h-11"
    >
      <span className="block text-sm font-semibold tabular-nums">
        {worst.until !== null
          ? `until ${timeWords(worst.until, now)}`
          : worst.long
            ? worst.long.stay.words
            : worst.minutes === null
              ? 'for some time'
              : minutesWords(worst.minutes)}
      </span>
      {worst.stuck ? <StuckMark wordless={wordless} /> : null}
      <span className="line-clamp-2 break-words">{worst.name}</span>
    </Link>
  )
}

/**
 * The band from left to right: one column a station, a mark an agent placed by its time against the usual, ticks at 2, 4
 * and 8 times, the longest named under its station, what landing sent back, then who can see what shipped.
 */
export function River({
  picture,
  width,
  top,
  old,
  now,
  roving,
}: {
  picture: FlowPicture
  width: number
  /** the px above the station names, so that the band's middle meets the middle of what stands beside it */
  top: number
  old: boolean
  now: number
  roving: Roving
}) {
  const { stations, shipped, back } = picture
  const side = width >= 900 ? SHIPPED_WIDE : SHIPPED_MID
  const column = Math.max(56, (width - side) / stations.length)
  const agents = agentsAtWork(stations)
  const landing = stations.findIndex((station) => station.id === 'landing')
  return (
    <div className="flex min-w-0 pt-(--top)" style={vars({ '--top': `${top}px` })}>
      <div className="relative min-w-0">
        <ul className="flex">
          {stations.map((station, i) => {
            const placed = swarm(station, column, BAND, MARK)
            const named = namedOf(station, agents)
            const lead = named ? placed.find((dot) => dot.issue === named.issue) : undefined
            return (
              <li
                key={station.id}
                data-place={station.id}
                data-station={station.id}
                className="relative flex w-(--column) shrink-0 flex-col"
                style={vars({ '--column': `${column}px` })}
              >
                <div className="flex h-12 min-w-0 flex-col justify-end pb-1 pl-2">
                  <p className="flex min-w-0 items-baseline gap-1.5">
                    <Link
                      {...stationLink(station.id)}
                      className={cn(
                        'min-w-0 truncate rounded-sm text-sm focus-ring hover:underline pointer-coarse:overflow-visible',
                        STRETCH,
                      )}
                    >
                      {station.name}
                    </Link>
                    <span
                      className={cn(
                        'text-xl font-semibold tabular-nums',
                        station.dots.length === 0 && 'text-muted-foreground',
                      )}
                    >
                      {station.dots.length}
                    </span>
                  </p>
                  <p className="truncate text-xs text-muted-foreground tabular-nums">
                    {station.figure ?? 'no usual time yet'}
                  </p>
                </div>
                {lead ? (
                  // from the named mark down to its words
                  <span
                    aria-hidden
                    className="absolute top-(--y) left-(--x) z-1 h-(--high) border-l border-muted-foreground/60"
                    style={vars({
                      '--x': `${lead.x}px`,
                      '--y': `${HEAD + lead.y}px`,
                      '--high': `${BAND - lead.y + 44}px`,
                    })}
                  />
                ) : null}
                <div className="relative h-32 bg-muted">
                  {i > 0 ? <Seam /> : null}
                  <UsualLine station={station} width={column} />
                  {placed.map((dot) => (
                    <Dot key={dot.issue} dot={dot} station={station} now={now} roving={roving} />
                  ))}
                  <DotLabel dots={placed} usual={station.usual} width={column} />
                </div>
                <Ticks station={station} width={column} />
                <div className="min-h-20 px-2 pt-8">
                  <Longest station={station} agents={agents} now={now} />
                </div>
              </li>
            )
          })}
        </ul>
        {back.refused > 0 && landing > 0 ? (
          // from Landing back to Building, in a row of its own under the names: it lies on no line and no words
          <div className="pb-3 pointer-coarse:pb-6">
            <Return
              className="left-(--from) h-6 w-(--span)"
              style={vars({ '--from': `${column * 0.4}px`, '--span': `${column * landing}px` })}
            >
              <Link
                {...listLink(BACK_LISTS.refused)}
                data-back={BACK_LISTS.refused}
                className={cn(COUNT, 'text-xs whitespace-nowrap')}
              >
                {refusedWords(back.refused)}
              </Link>
            </Return>
          </div>
        ) : null}
      </div>
      <div
        data-place="live"
        data-testid="flow-live"
        className="w-(--side) shrink-0"
        style={vars({ '--side': `${side}px` })}
      >
        <Outs shipped={shipped} old={old} scale={scaleOf(picture, BAND)} />
      </div>
    </div>
  )
}
