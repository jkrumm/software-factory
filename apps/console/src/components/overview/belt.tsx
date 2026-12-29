import { Link, linkOptions } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { Meter } from 'basalt-ui/ui/meter'
import { use, useRef } from 'react'
import { Mark, type Roving, useMarkKeys } from '@/components/mark'
import { Part } from '@/components/overview/part'
import { PaneContext } from '@/lib/pane'
import { type BeltStation, QUEUED_MARKS_MOST, SQUARES_MOST, type Square, type Station } from '@/lib/at-work'
import { listOf, type PageWindow } from '@/lib/shipped'
import { useMoves } from '@/lib/flow-moves'
import { changeId, SQUARE_STATE } from '@/lib/mark'
import type { Reading } from '@/lib/sealed'
import { NOW_WORDS } from '@software-factory/contract'

/** Where a station leads: the list filtered to it, or the page that holds what it counts. */
export function stationLink(id: BeltStation, window: PageWindow = '24h') {
  if (id === 'queued') return linkOptions({ to: '/work/queued' })
  if (id === 'shipped') return linkOptions(listOf({ window }))
  if (id === 'proving') return linkOptions({ to: '/work/at-work' })
  return linkOptions({ to: '/work/at-work', search: { station: id } as never })
}

/** The stations whose number counts agents at work. */
const AT_AGENTS = { building: 1, checking: 1, reviewing: 1, landing: 1, going_live: 1, unknown: 1 }

export function Squares({ squares, old, roving }: { squares: Square[]; old: boolean; roving: Roving }) {
  return (
    <div className={cn('mark-row flex min-w-0 flex-wrap', old && 'opacity-50')}>
      {squares.map((square) => (
        <Mark
          key={square.issue}
          change={changeId(square.number)}
          issue={square.number}
          label={square.words}
          state={SQUARE_STATE[square.tone]}
          data-square={square.issue}
          tabIndex={roving.focused === square.issue ? 0 : -1}
          onFocus={() => roving.onFocus(square.issue)}
          // above the station's own link; by touch the whole station is the target and leads to the list
          className="z-1 pointer-coarse:pointer-events-none"
        />
      ))}
    </div>
  )
}

/** One station: its name and number, a square per agent, and past `SQUARES_MOST` a bar instead. */
function Cell(props: { station: Station; agents: number; old: boolean; roving: Roving; row: boolean }) {
  const { station, agents, old, roving, row } = props
  const { id, count, squares, limit, split } = station
  const queued = id === 'queued'
  // Queued is a mark per change unless there are too many to read; then, or where they are not read, its bar is the share
  // that can start. A crowded station's bar is its share of all agents at work. Shipped is the number alone
  const unmarked = queued && (squares.length === 0 || squares.length > QUEUED_MARKS_MOST)
  const bar = count !== null && ((unmarked && count > 0) || (id in AT_AGENTS && count > SQUARES_MOST))
  const share =
    id === 'queued'
      ? { value: station.canStart, max: count, words: `${station.canStart} of ${count} ${NOW_WORDS.canStart.word}` }
      : { value: count, max: agents, words: `${count} of ${agents} agents at ${station.name}` }
  return (
    <li
      data-station={id}
      data-place={id}
      data-limit={limit || undefined}
      className={cn(
        'relative flex min-w-0 items-center gap-3 rounded-lg bg-muted px-1.5 py-1 pointer-coarse:min-h-11',
        row && '@regular:flex-col @regular:items-stretch @regular:gap-1',
        // Proving stands apart and Not known is narrow: as wide as their words, the others share the rest
        row && (id === 'proving' || id === 'unknown' ? '@regular:flex-initial' : '@regular:flex-1'),
        // Queued holds a mark a change and its causes
        row && queued && '@regular:flex-3',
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
          {...stationLink(id, station.window === '14d' ? '30d' : station.window)}
          className="inline-flex min-h-6 min-w-0 items-center rounded-sm text-xs text-muted-foreground after:absolute after:inset-0 focus-ring"
        >
          {station.name}
        </Link>
        <span
          data-testid="belt-count"
          className={cn(
            'font-semibold tabular-nums',
            id === 'proving' ? 'text-xs text-muted-foreground' : 'text-base',
            (queued || id === 'shipped') && 'text-lg',
          )}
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
        {bar && !queued ? <p className="text-xs text-muted-foreground">of {agents} at work</p> : null}
        {queued ? <Causes split={split} causes={station.causes} /> : null}
      </div>
    </li>
  )
}

const ROW_PX = 700

const CAUSE =
  'relative z-1 inline-flex min-h-6 items-center rounded-sm underline-offset-4 focus-ring hover:underline pointer-coarse:min-h-11'

/** How many can start and why the rest cannot, each a link into the Queued list with its filter. */
function Causes({ split, causes }: { split: string | null; causes: Station['causes'] }) {
  if (split === null && causes.length === 0) return null
  return (
    <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
      {split === null ? null : (
        <Link to="/work/queued" className={CAUSE}>
          {split}
        </Link>
      )}
      {causes.map((cause) => (
        <Link key={cause.kind} to="/work/queued" search={{ reason: cause.kind } as never} className={CAUSE}>
          {cause.count} {cause.words}
        </Link>
      ))}
    </p>
  )
}

function Stations({ stations, old }: { stations: Station[]; old: boolean }) {
  const shown = stations.flatMap((station) => {
    const most = station.id === 'queued' ? QUEUED_MARKS_MOST : SQUARES_MOST
    return Math.max(station.count ?? 0, station.squares.length) > most ? [] : station.squares
  })
  const { roving, onKeyDown } = useMarkKeys(shown.map((square) => square.issue))
  const root = useRef<HTMLDivElement>(null)
  useMoves(root, stations, old)
  // beside a chat a row of nine stations has no room for their names
  const pane = use(PaneContext)
  const row = pane === null || pane >= ROW_PX
  const agents = stations.reduce((sum, s) => (s.id in AT_AGENTS ? sum + (s.count ?? 0) : sum), 0)
  return (
    <div
      ref={root}
      role="toolbar"
      tabIndex={-1}
      aria-label="Stations"
      onKeyDown={onKeyDown}
      // the box a moving mark is measured in
      className="relative"
    >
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
