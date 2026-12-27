import { Link, linkOptions } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { Meter } from 'basalt-ui/ui/meter'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { type KeyboardEvent, useState, use } from 'react'
import { Part } from '@/components/overview/part'
import { PaneContext } from '@/lib/pane'
import { type BeltStation, SQUARES_MOST, type Square, type Station } from '@/lib/at-work'
import { listOf } from '@/lib/shipped'
import { agentHref } from '@/lib/rooms'
import type { Reading } from '@/lib/sealed'

/** Where a station leads: the list filtered to it, or the page that holds what it counts. */
export function stationLink(id: BeltStation) {
  if (id === 'queued') return linkOptions({ to: '/queue' })
  if (id === 'shipped') return linkOptions(listOf({ window: '24h' }))
  if (id === 'proving') return linkOptions({ to: '/at-work' })
  return linkOptions({ to: '/at-work', search: { station: id } as never })
}

const SQUARE_TONE = {
  plain: 'bg-muted-foreground/60',
  stuck: 'bg-muted-foreground',
  // oxlint-disable-next-line basalt/tw-off-law -- the amber outline is a state mark on a square, no part draws one; no basalt-ui gap
  act: 'bg-muted-foreground ring-2 ring-warn',
  live: 'rounded-full bg-muted-foreground/60',
} as const

/** The same where a square is big enough for a shape: longer than usual is a frame, not only another grey. */
export const PICTURE_TONE = { ...SQUARE_TONE, stuck: 'border-4 border-muted-foreground' } as const

/** The stations whose number counts agents at work. */
const AT_AGENTS = { building: 1, checking: 1, reviewing: 1, landing: 1, going_live: 1, unknown: 1 }

/** The keys that walk the squares, and how far each goes. */
const STEPS: Partial<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

export interface Roving {
  focused: string | null
  onFocus: (issue: string) => void
}

export function Squares({
  squares,
  old,
  roving,
  large = false,
}: {
  squares: Square[]
  old: boolean
  roving: Roving
  /** the Flow room's, big enough to follow */
  large?: boolean
}) {
  return (
    <div className={cn('flex min-w-0 flex-wrap', large ? 'gap-1' : 'gap-0.5')}>
      {squares.map((square) => (
        <Tooltip key={square.issue} label={square.words}>
          <Link
            {...agentHref(square)}
            data-square={square.issue}
            data-tone={square.tone}
            aria-label={square.words}
            tabIndex={roving.focused === square.issue ? 0 : -1}
            onFocus={() => roving.onFocus(square.issue)}
            // above the station's own link; by touch the whole station is the target and leads to the list
            className={cn(
              'relative z-1 flex focus-ring pointer-coarse:pointer-events-none',
              // a 10 px dot whose target is 26 px, the 24 px floor; the dot is what is drawn
              large ? 'size-3.5' : 'size-2.5 after:absolute after:-inset-2',
            )}
          >
            {/* the focus ring rounds its own box: the square is drawn inside it */}
            <span
              className={cn(
                'size-full',
                old ? 'bg-muted-foreground/40' : (large ? PICTURE_TONE : SQUARE_TONE)[square.tone],
              )}
            />
          </Link>
        </Tooltip>
      ))}
    </div>
  )
}

/** One station: its name and number, a square per agent, and past `SQUARES_MOST` a bar instead. */
function Cell(props: { station: Station; agents: number; old: boolean; roving: Roving; row: boolean }) {
  const { station, agents, old, roving, row } = props
  const { id, count, squares, limit, split } = station
  // Queued is never squares: its bar is the share that can start. A crowded station's bar is its share of all agents at
  // work. Shipped counts no agent and is the number alone
  const bar = count !== null && (id === 'queued' || (id in AT_AGENTS && count > SQUARES_MOST))
  const share =
    id === 'queued'
      ? { value: station.canStart, max: count, words: `${station.canStart} of ${count} can start` }
      : { value: count, max: agents, words: `${count} of ${agents} agents at ${station.name}` }
  return (
    <li
      data-station={id}
      data-limit={limit || undefined}
      className={cn(
        'relative flex min-w-0 items-center gap-3 rounded-lg bg-muted px-1.5 py-1 pointer-coarse:min-h-11',
        row && '@regular:flex-col @regular:items-stretch @regular:gap-1',
        // Proving stands apart and Not known is narrow: as wide as their words, the others share the rest
        row && (id === 'proving' || id === 'unknown' ? '@regular:flex-initial' : '@regular:flex-1'),
        // Proving is no step a change passes on the way: no fill, and in small
        id === 'proving' && 'bg-transparent',
        'border-2',
        limit ? 'border-foreground/60' : 'border-transparent',
      )}
    >
      <div
        className={cn(
          'flex w-32 shrink-0 flex-wrap items-baseline justify-between gap-x-1',
          row && '@regular:w-auto @regular:flex-col @regular:items-start',
        )}
      >
        <Link
          {...stationLink(id)}
          className="inline-flex min-h-6 min-w-0 items-center rounded-sm text-xs text-muted-foreground after:absolute after:inset-0 focus-ring"
        >
          {station.name}
        </Link>
        <span
          className={cn('font-semibold tabular-nums', id === 'proving' ? 'text-xs text-muted-foreground' : 'text-base')}
        >
          {count ?? '–'}
        </span>
      </div>
      <div className="flex min-h-3 min-w-0 flex-1 flex-col gap-1">
        {bar ? (
          <div aria-hidden data-testid="belt-bar">
            <Meter bare sentence={share.words} value={share.value} max={Math.max(share.max ?? 0, 1)} />
          </div>
        ) : (
          <Squares squares={squares} old={old} roving={roving} />
        )}
        {/* a crowded station says what its bar is a share of; Queued's is said by its split */}
        {bar && id !== 'queued' ? <p className="text-xs text-muted-foreground">of {agents} at work</p> : null}
        {split ? <p className="text-xs text-muted-foreground">{split}</p> : null}
      </div>
    </li>
  )
}

/** One tab stop for all squares; the arrows walk them. */
export function useSquareKeys(shown: readonly Square[]) {
  const [focused, setFocused] = useState<string | null>(null)
  const roving: Roving = {
    focused: shown.some((square) => square.issue === focused) ? focused : (shown[0]?.issue ?? null),
    onFocus: setFocused,
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = STEPS[event.key]
    const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-square]'))
    const at = all.indexOf(event.target as HTMLElement)
    if (step === undefined || at < 0) return
    event.preventDefault()
    all[Math.min(all.length - 1, Math.max(0, at + step))]?.focus()
  }
  return { roving, onKeyDown }
}

const ROW_PX = 700

function Stations({ stations, old }: { stations: Station[]; old: boolean }) {
  const shown = stations.flatMap((station) => ((station.count ?? 0) > SQUARES_MOST ? [] : station.squares))
  const { roving, onKeyDown } = useSquareKeys(shown)
  // beside a chat a row of nine stations has no room for their names
  const pane = use(PaneContext)
  const row = pane === null || pane >= ROW_PX
  const agents = stations.reduce((sum, s) => (s.id in AT_AGENTS ? sum + (s.count ?? 0) : sum), 0)
  return (
    <div role="toolbar" tabIndex={-1} aria-label="Stations" onKeyDown={onKeyDown}>
      <ul className={cn('flex min-w-0 flex-col gap-1', row && '@regular:flex-row')}>
        {stations.map((station) => (
          <Cell key={station.id} station={station} agents={agents} old={old} roving={roving} row={row} />
        ))}
      </ul>
    </div>
  )
}

/** The stations a change passes, one square per agent; grey as a whole where one of its answers is old. */
export function Belt({ reading }: { reading: Reading<Station[]> }) {
  return (
    <section aria-label="Belt" data-testid="overview-belt" data-shot="overview-belt" className="@container min-w-0">
      <Part name="belt" reading={reading} height={64}>
        {(stations, { old }) => <Stations stations={stations} old={old} />}
      </Part>
    </section>
  )
}
