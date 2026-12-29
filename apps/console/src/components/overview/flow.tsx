import {
  ArrowDownIcon,
  CaretRightIcon,
  BellIcon,
  BookmarkSimpleIcon,
  ChatCircleIcon,
  type Icon,
  ListChecksIcon,
  PauseIcon,
  PlayIcon,
  QuestionIcon,
  RobotIcon,
  WrenchIcon,
} from '@phosphor-icons/react'
import type { FlowListKey, FlowSourceKey } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import { cn, vars } from 'basalt-ui/core/cn'
import { navTarget } from 'basalt-ui/router'
import { Button } from 'basalt-ui/ui/button'
import { Card, CardLink } from 'basalt-ui/ui/card'
import { type ReactNode, useRef, useState } from 'react'
import { PICTURE_TONE, Squares, stationLink, useSquareKeys } from '@/components/overview/belt'
import { Part } from '@/components/overview/part'
import { flowFilters } from '@/lib/filters'
import { LIVE_PLACE, QUEUE_PLACE, useMoves } from '@/lib/flow-moves'
import {
  type BackLine,
  drawingOf,
  type FlowPicture,
  type QueueBox,
  type Region,
  type SourceBox,
  type StandingCard,
  type StandingPanel,
  type StationBox,
} from '@/lib/flow-room'
import type { Reading } from '@/lib/sealed'
import { listOf } from '@/lib/shipped'

const SOURCE_ICON = {
  chats: ChatCircleIcon,
  plans: ListChecksIcon,
  alerts: BellIcon,
  upkeep: WrenchIcon,
  marks: BookmarkSimpleIcon,
  agents: RobotIcon,
  other: QuestionIcon,
} as const satisfies Record<FlowSourceKey, Icon>

const listLink = (of: FlowListKey) => linkOptions({ to: '/flow', ...flowFilters.field.list.link(of) })

/** The line under a count: it opens the list it counted. */
const OPENS = 'underline decoration-muted-foreground/40 underline-offset-4'
const COUNT = cn(
  OPENS,
  'rounded-sm font-semibold tabular-nums focus-ring hover:decoration-foreground pointer-coarse:py-2',
)
const BOX = 'flex min-w-0 flex-col gap-2 rounded-lg border-2 bg-muted p-3 @wide:px-2'
/** A zero opens an empty list: it stays a link and does not ask for the click. */
const quietZero = (count: string | number) => String(count) === '0' && 'no-underline'
/** By touch a square is too small to hit: the whole box opens the list, as on the Overview's belt. */
const TOUCH_BOX = 'pointer-coarse:after:absolute pointer-coarse:after:inset-0'
const BOX_NAME = 'text-sm font-medium whitespace-nowrap'

/** The one thing worth knowing: where it jams, or that nothing does. */
export function FlowHead({ reading }: { reading: Reading<FlowPicture> }) {
  return (
    <Part name="flow-head" reading={reading} height={32} stamp={false}>
      {({ head: { jam, words } }) => (
        <p data-testid="flow-head" className="text-2xl font-semibold text-balance tabular-nums">
          {jam ? `${jam.count} ${jam.words}` : words}
        </p>
      )}
    </Part>
  )
}

const STATE_DOT = {
  awake: 'bg-foreground',
  asleep: 'border-2 border-muted-foreground',
  paused: 'hatch-wait border border-muted-foreground',
  off: 'border border-border',
} as const

/** A standing agent where it acts: what it does, and its last words or why it is paused. */
function Standing({ card }: { card: StandingCard }) {
  return (
    <Card edge="compact" fill={false}>
      <CardLink
        href={navTarget(linkOptions({ to: '/flow', ...flowFilters.field.agent.link(card.id) }))}
        label={card.name}
      />
      <div data-standing={card.id} data-state={card.state} className="flex min-w-0 flex-col gap-1">
        <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <span aria-hidden className={cn('size-2 shrink-0 rounded-full', STATE_DOT[card.state])} />
          {card.name}
          <CaretRightIcon aria-hidden className="ml-auto size-icon shrink-0 text-muted-foreground" />
        </p>
        <p className="text-xs text-muted-foreground tabular-nums">
          {card.at ? `${card.stateWords} · ${card.at}` : card.stateWords}
        </p>
        <p className="line-clamp-2 text-xs">{card.does}</p>
        {card.reason ? (
          <p className="line-clamp-3 text-xs font-medium">{card.reason}</p>
        ) : card.line ? (
          <p className="line-clamp-2 text-xs text-muted-foreground">{card.line}</p>
        ) : null}
      </div>
    </Card>
  )
}

function Panel({ panel, columns = 1 }: { panel: StandingPanel; columns?: number }) {
  return (
    <section aria-label={panel.title} data-panel={panel.region} className="flex min-w-0 flex-col gap-2">
      <p className="text-xs text-muted-foreground">{panel.title}</p>
      <div
        className="grid grid-cols-(--columns) gap-2"
        style={vars({ '--columns': `repeat(${columns}, minmax(0, 1fr))` })}
      >
        {panel.cards.map((card) => (
          <Standing key={card.id} card={card} />
        ))}
      </div>
    </section>
  )
}

/** A place of the picture with, where the picture runs down, its standing agents beside or under it. */
function Place({ region, standing, children }: { region: Region; standing: StandingPanel[]; children: ReactNode }) {
  const panel = standing.find((one) => one.region === region)
  return (
    <div className={cn('grid min-w-0 gap-3 @wide:block @wide:h-full', panel && '@regular:grid-cols-2')}>
      {children}
      {panel ? (
        <div className="min-w-0 @wide:hidden">
          <Panel panel={panel} />
        </div>
      ) : null}
    </div>
  )
}

/** The way on, where the picture runs down. */
const Down = () => (
  <div aria-hidden className="flex justify-center text-muted-foreground @regular:w-1/2 @wide:hidden">
    <ArrowDownIcon className="size-icon" />
  </div>
)

function Sources({ sources, cameIn, dropped }: { sources: SourceBox[]; cameIn: string; dropped: boolean }) {
  return (
    <section aria-label="Where work comes from" className="relative flex h-full min-w-0 flex-col gap-1">
      <ul className="grid @wide:flex-1 @wide:auto-rows-fr">
        {sources.map((source) => {
          const Glyph = SOURCE_ICON[source.id]
          return (
            <li key={source.id} className="flex min-w-0 items-center py-1">
              <Link
                {...listLink(source.id)}
                data-source={source.id}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 focus-ring hover:bg-muted"
              >
                <Glyph aria-hidden className="size-icon shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm font-medium">{source.name}</span>
                  <span className="text-xs text-muted-foreground">{source.does}</span>
                </span>
                <span
                  className={cn(
                    'text-base tabular-nums',
                    source.count === 0 ? 'text-muted-foreground' : cn(OPENS, 'font-semibold'),
                  )}
                >
                  {source.words}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
      {/* under the rows, not in their column: a stream leaves the middle of its row */}
      <p className="px-2 text-xs text-muted-foreground tabular-nums @wide:absolute @wide:top-full @wide:pt-2">
        <Link {...listLink('all')} className={cn(COUNT, quietZero(cameIn))} data-testid="flow-came-in">
          {cameIn}
        </Link>{' '}
        came in within 24 hours{dropped ? ', not all led to work' : ''}
      </p>
    </section>
  )
}

function Queue({ queue }: { queue: QueueBox }) {
  const { ready, later, each } = queue
  return (
    <section
      aria-label="Queue"
      data-place={QUEUE_PLACE}
      data-testid="flow-queue"
      className={cn(BOX, 'h-full border-transparent')}
    >
      <div className="flex min-w-0 flex-col">
        <p className={BOX_NAME}>Queue</p>
        <Link
          to="/queue"
          className={cn(COUNT, 'w-fit text-2xl pointer-coarse:min-w-11', quietZero(queue.count ?? '–'))}
        >
          {queue.count ?? '–'}
        </Link>
      </div>
      {queue.count === null ? (
        <p className="text-xs text-muted-foreground">not read yet</p>
      ) : (
        <>
          <div aria-hidden className="flex flex-wrap gap-0.5">
            {Array.from({ length: ready + later }, (_, i) => (
              <span
                key={i}
                className={cn('size-2 border', i < ready ? 'hatch-wait border-muted-foreground/60' : 'mark-cannot')}
              />
            ))}
          </div>
          {each > 1 ? <p className="text-xs text-muted-foreground">One small square is {each} changes</p> : null}
          <p className="text-xs text-muted-foreground tabular-nums">
            <Link to="/queue" className={COUNT}>
              {queue.canStart}
            </Link>{' '}
            can start and wait for a free place
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            <Link to="/queue" className={COUNT}>
              {queue.cannotYet}
            </Link>{' '}
            wait for a date, a rule or another change
          </p>
        </>
      )}
      {queue.aside > 0 ? (
        <p className="text-xs text-muted-foreground tabular-nums">
          <Link to="/at-work" className={COUNT}>
            {queue.aside}
          </Link>{' '}
          more begun, then set aside
        </p>
      ) : null}
    </section>
  )
}

type Keys = ReturnType<typeof useSquareKeys>['roving']

function StationCell({ station, old, roving }: { station: StationBox; old: boolean; roving: Keys }) {
  return (
    <section
      aria-label={station.name}
      data-place={station.id}
      data-station={station.id}
      data-jam={station.jam || undefined}
      className={cn(BOX, 'relative h-full', station.jam ? 'border-foreground' : 'border-transparent')}
    >
      <div className="flex min-w-0 items-baseline justify-between gap-2 @wide:flex-col @wide:gap-0">
        <p className={BOX_NAME}>{station.name}</p>
        <Link {...stationLink(station.id)} className={cn(COUNT, TOUCH_BOX, 'text-2xl', quietZero(station.count))}>
          {station.count}
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">{station.does}</p>
      <Squares squares={station.squares} old={old} roving={roving} large />
      {station.jam ? <p className="text-sm font-semibold whitespace-nowrap @wide:text-xs">It jams here</p> : null}
    </section>
  )
}

function Live({ live, old, roving }: { live: FlowPicture['live']; old: boolean; roving: Keys }) {
  return (
    <section
      aria-label="Live"
      data-place={LIVE_PLACE}
      data-testid="flow-live"
      className={cn(BOX, 'relative h-full border-transparent')}
    >
      <div className="flex min-w-0 items-baseline justify-between gap-2 @wide:flex-col @wide:gap-0">
        <p className={BOX_NAME}>Live</p>
        <Link {...listOf({ window: '24h' })} className={cn(COUNT, TOUCH_BOX, 'text-2xl', quietZero(live.count))}>
          {live.count}
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">Finished within 24 hours</p>
      {live.proving > 0 ? (
        <p className="text-xs text-muted-foreground tabular-nums">
          <Link to="/at-work" className={cn(COUNT, 'relative z-1')}>
            {live.proving}
          </Link>{' '}
          more watched for faults
        </p>
      ) : null}
      {live.squares.length > 0 ? <p className="text-xs text-muted-foreground">The latest to arrive:</p> : null}
      <Squares squares={live.squares} old={old} roving={roving} large />
    </section>
  )
}

/** What came back, on its way from live to the queue. */
function Back({ back }: { back: BackLine[] }) {
  return (
    <section
      aria-label="What came back"
      data-testid="flow-back"
      className="relative flex min-w-0 justify-center @wide:pt-6"
    >
      <div
        aria-hidden
        className="absolute top-0 right-(--back-right) left-(--back-left) hidden h-1/2 rounded-b-xl border-2 border-t-0 border-border @wide:block"
      />
      {/* the head of the line, where it enters the queue */}
      <ArrowDownIcon
        aria-hidden
        className="absolute top-0 left-(--back-left) hidden size-icon -translate-x-1/2 rotate-180 text-muted-foreground @wide:block"
      />
      <Card edge="compact" fill={false} className="relative z-1 w-full min-w-0 @wide:w-auto">
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <p className="font-medium">What came back within 24 hours</p>
          <ul className="flex min-w-0 flex-col gap-x-4 gap-y-1 text-muted-foreground tabular-nums @wide:flex-row @wide:flex-wrap">
            {back.map((line) => (
              <li key={line.id}>
                <Link
                  {...listLink(line.id)}
                  data-back={line.id}
                  className={cn(COUNT, 'text-foreground', quietZero(line.count))}
                >
                  {line.count}
                </Link>{' '}
                {line.words}
              </li>
            ))}
          </ul>
        </div>
      </Card>
    </section>
  )
}

const SWATCH = 'size-3 shrink-0'
/** What a square is, for someone who has never seen one. */
const Legend = () => (
  <ul aria-label="What the squares mean" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
    {(
      [
        [PICTURE_TONE.plain, 'one agent with its change'],
        [PICTURE_TONE.stuck, 'here longer than usual'],
        [PICTURE_TONE.act, 'waits for you'],
        [PICTURE_TONE.live, 'a change that is live'],
        ['hatch-wait border border-muted-foreground/60', 'can start'],
        ['border mark-cannot', 'cannot start yet'],
      ] as const
    ).map(([look, words]) => (
      <li key={words} className="flex items-center gap-2">
        <span aria-hidden className={cn(SWATCH, look)} />
        {words}
      </li>
    ))}
  </ul>
)

/** A band between two boxes, as wide as what passed it. */
const Through = () => (
  <div aria-hidden className="hidden items-center @wide:flex">
    <div className="h-(--through) min-h-0.5 w-full bg-muted-foreground/20" />
  </div>
)

/** The connectors of the picture as one shape: they state what the boxes beside them count, and carry no target of their own. */
const Strokes = ({ d, className }: { d: string[]; className: string }) => (
  <path d={d.join(' ')} className={className} vectorEffect="non-scaling-stroke" />
)

function Drawn({ picture, old }: { picture: FlowPicture; old: boolean }) {
  const [still, setStill] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useMoves(root, picture, still || old)
  const { sources, queue, stations, live, standing } = picture
  const drawing = drawingOf(picture)
  const [wide, dry] = [
    drawing.streams.filter((stream) => !stream.none),
    drawing.streams.filter((stream) => stream.none),
  ]
  const { roving, onKeyDown } = useSquareKeys([...stations.flatMap((station) => station.squares), ...live.squares])
  const elsewhere = standing.find((panel) => panel.region === 'all')
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <p className="min-w-0 flex-1 basis-80 text-sm text-pretty text-muted-foreground">
          In this software factory run by agents, each change queues, is built by one agent, tested, read by a second,
          then joins the product and goes live. What breaks returns as new work.
        </p>
        <Button variant="secondary" size="sm" onClick={() => setStill(!still)}>
          {still ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
          {still ? 'Let it move' : 'Hold still'}
        </Button>
      </div>
      <div
        ref={root}
        role="toolbar"
        tabIndex={-1}
        aria-label="The factory"
        data-testid="flow-picture"
        onKeyDown={onKeyDown}
        className="relative flex min-w-0 flex-col gap-3 @wide:gap-0"
        style={vars({
          '--belt': drawing.belt,
          '--panels': drawing.panels,
          '--through': drawing.through,
          '--back-left': drawing.back.left,
          '--back-right': drawing.back.right,
        })}
      >
        <div data-testid="flow-standing" className="hidden grid-cols-(--panels) items-end @wide:grid">
          {standing.map((panel, i) => (
            <div key={panel.region} className="min-w-0 px-1">
              <Panel panel={panel} columns={drawing.columns[i] ?? 1} />
            </div>
          ))}
        </div>
        <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="hidden h-10 w-full @wide:block">
          <Strokes d={drawing.ties.map((tie) => tie.path)} className="fill-none stroke-muted-foreground/60" />
        </svg>
        <div className="flex min-w-0 flex-col gap-3 @wide:grid @wide:grid-cols-(--belt) @wide:gap-0">
          <Place region="sources" standing={standing}>
            <Sources sources={sources} cameIn={picture.cameIn} dropped={picture.dropped} />
          </Place>
          <Down />
          <svg
            aria-hidden
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="hidden size-full @wide:block"
            data-testid="flow-streams"
          >
            <Strokes d={wide.map((stream) => stream.path)} className="fill-muted-foreground/20" />
            <Strokes d={dry.map((stream) => stream.path)} className="fill-none stroke-border" />
          </svg>
          <Place region="queue" standing={standing}>
            <Queue queue={queue} />
          </Place>
          <Down />
          <Through />
          {stations.map((station) => (
            <div key={station.id} className="min-w-0 @wide:h-full @wide:px-0.5">
              <Place region={station.id} standing={standing}>
                <StationCell station={station} old={old} roving={roving} />
              </Place>
            </div>
          ))}
          <Down />
          <Through />
          <Place region="live" standing={standing}>
            <Live live={live} old={old} roving={roving} />
          </Place>
        </div>
        <Back back={picture.back} />
        {elsewhere ? (
          <div className="@wide:hidden">
            <Panel panel={elsewhere} />
          </div>
        ) : null}
      </div>
      <Legend />
    </div>
  )
}

/** The factory as one picture: what comes in, where each change stands, what is live, what came back, and who acts where. */
export function Flow({ reading }: { reading: Reading<FlowPicture> }) {
  return (
    <section aria-label="Flow" data-shot="flow" className="@container min-w-0">
      <Part name="flow" reading={reading} height={720}>
        {(picture, { old }) => (
          <div className={cn(old && 'grayscale')}>
            <Drawn picture={picture} old={old} />
          </div>
        )}
      </Part>
    </section>
  )
}
