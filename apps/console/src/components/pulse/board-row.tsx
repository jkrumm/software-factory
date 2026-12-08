import { PRODUCT_HEALTH, type RoadmapModel, type RoadmapProduct } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { MiniBars } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { Badge } from 'basalt-ui/ui/badge'
import { InfoHint } from 'basalt-ui/ui/info-hint'
import { Meter, type MeterPart } from 'basalt-ui/ui/meter'
import { CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react'
import type { MouseEvent } from 'react'
import { ProductPlan } from '@/components/pulse/product-plan'
import { isPlainClick, openPeek, peekSearch } from '@/lib/peek'
import {
  healthTone,
  HORIZON_BANDS,
  holdsLines,
  horizonSentence,
  horizonWords,
  reposLine,
  type StripPart,
  stripSegments,
  stripSentence,
  toggledOpen,
  weekBars,
  weekWords,
  workSearch,
} from '@/lib/roadmap-page'

/**
 * Six columns from the wide container. A regular one (the tablet) keeps five on a line and puts what holds the product
 * under them; below it a row's parts stack in two.
 */
export const COLUMNS =
  'grid grid-cols-2 gap-x-4 gap-y-1 @regular:grid-cols-24 @regular:items-center @regular:gap-x-2 @regular:gap-y-0 @wide:gap-x-3'
export const SPAN = {
  product: 'min-w-0 @regular:col-span-5 @wide:col-span-4',
  health: 'min-w-0 justify-self-end @regular:col-span-5 @regular:justify-self-start @wide:col-span-3',
  plan: 'col-span-2 min-w-0 @regular:col-span-5 @wide:col-span-3',
  horizon: 'min-w-0 @regular:col-span-4 @wide:col-span-3',
  week: 'min-w-0 @regular:col-span-5 @wide:col-span-4',
  holds: 'col-span-2 min-w-0 @regular:col-span-24 @wide:col-span-7',
} as const

/** Done is faint, in work the brand, ready its outline, a wait on the factory a faint warn, yours warn, held bad. */
const PAINT: Record<StripPart, Pick<MeterPart, 'tone' | 'quiet' | 'outline'>> = {
  done: { tone: 'neutral' },
  inWork: { tone: 'accent' },
  ready: { tone: 'accent', outline: true },
  waitingFactory: { tone: 'warn', quiet: true },
  onYou: { tone: 'warn' },
  held: { tone: 'bad' },
}

/** One part's swatch for the board's key, drawn as the strip draws it; the word beside it names it. */
export function PlanSwatch({ part, label }: { part: StripPart; label: string }) {
  return (
    <span aria-hidden="true" className="w-6 shrink-0">
      <Meter sentence={label} caption="" parts={[{ label, value: 1, ...PAINT[part] }]} />
    </span>
  )
}

/* The marks take no pointer: the row's link is stretched under them, and a positioned mark would cover it. */

function Strip({ product }: { product: RoadmapProduct }) {
  return (
    <div className="flex items-center gap-2">
      <div className="pointer-events-none min-w-0 flex-1">
        <Meter
          sentence={stripSentence(product)}
          caption=""
          max={100}
          parts={stripSegments(product.plan).map(({ key, label, width }) => ({ label, value: width, ...PAINT[key] }))}
        />
      </div>
      <span className="w-14 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{product.plan.label}</span>
    </div>
  )
}

function Horizon({ product, target }: { product: RoadmapProduct; target: RoadmapModel['target'] }) {
  return (
    <div className="flex items-center gap-2">
      <div className="pointer-events-none min-w-0 flex-1">
        <Meter
          bare
          sentence={horizonSentence(product, target)}
          value={product.horizon.days}
          max={target.scaleDays}
          target={target.home}
          bands={HORIZON_BANDS}
          format={(days) => `${days} d`}
        />
      </div>
      <span className="w-11 shrink-0 text-right text-xs tabular-nums">{horizonWords(product.horizon)}</span>
    </div>
  )
}

function Week({ product, most }: { product: RoadmapProduct; most: number }) {
  return (
    <div className="flex items-center gap-1.5">
      <div className="pointer-events-none w-9 shrink-0 @wide:w-12">
        <MiniBars
          points={weekBars(product.week, most).map((day) => ({ value: day.planned, stack: day.upkeep }))}
          max={most}
          height={20}
          sentence={`${product.name}: ${product.shipped7d} shipped in 7 days, ${product.planned7d} planned`}
          // the strip's own summary would read out the raised bars as counts
          summary=""
        />
      </div>
      <span className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">{weekWords(product)}</span>
    </div>
  )
}

function Holds({ product }: { product: RoadmapProduct }) {
  const { wait, next } = holdsLines(product)
  return (
    // whole on hover: the desk gives what holds it two lines, the tablet one line under the row, the wait before the next
    <div className="min-w-0 text-xs">
      {wait ? (
        <p className="min-w-0 truncate @wide:line-clamp-2 @wide:whitespace-normal" title={wait}>
          {wait}
        </p>
      ) : null}
      <p
        className={cn(
          'min-w-0 truncate text-muted-foreground',
          wait ? '@regular:@max-wide:hidden' : '@wide:line-clamp-2 @wide:whitespace-normal',
        )}
        title={next}
      >
        {next}
      </p>
    </div>
  )
}

const ROW =
  'relative rounded-md px-2 py-1 hover:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50 @regular:@max-wide:py-0.5'

const NAME = 'flex min-h-6 items-center gap-1 text-sm font-semibold outline-none after:absolute after:inset-0'

/** The phone's name; its link is stretched over the whole row. */
function Name({ product }: { product: RoadmapProduct }) {
  return (
    <Link to="/work" search={workSearch(product) as never} data-keynav="" className={NAME}>
      <span className="truncate">{product.name}</span>
    </Link>
  )
}

/** The desk's name: a click opens the plan's rows under the row, and the address keeps which are open. */
function Opener({ product, open }: { product: RoadmapProduct; open: boolean }) {
  const Caret = open ? CaretDownIcon : CaretRightIcon
  return (
    <Link
      to="/"
      search={((prev: Record<string, unknown>) => ({ ...prev, open: toggledOpen(prev.open, product.name) })) as never}
      replace
      resetScroll={false}
      aria-expanded={open}
      data-keynav=""
      className={NAME}
    >
      <span className="truncate">{product.name}</span>
      <Caret aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
    </Link>
  )
}

/** The tablet's name: the same click opens the plan's rows beside the page. */
function Peeker({ product }: { product: RoadmapProduct }) {
  const peek = { kind: 'plan', id: workSearch(product).project } as const
  return (
    <Link
      to="/"
      search={((prev: Record<string, unknown>) => ({ ...prev, ...peekSearch(peek) })) as never}
      resetScroll={false}
      onClick={(event: MouseEvent) => {
        if (!isPlainClick(event)) return
        // through the host, so that closing the panel is one step back
        event.preventDefault()
        openPeek(peek)
      }}
      data-keynav=""
      className={NAME}
    >
      <span className="truncate">{product.name}</span>
    </Link>
  )
}

/** The health word; the hint beside it sits above the row's link. */
function Health({ product }: { product: RoadmapProduct }) {
  const health = PRODUCT_HEALTH[product.health]
  return (
    <>
      <Badge tone={healthTone(product.health)}>{health.word}</Badge>
      <span className="relative z-1">
        <InfoHint label={health.word}>{health.meaning}</InfoHint>
      </span>
    </>
  )
}

/** The phone's row: the name and its health word. */
export function NameRow({ product }: { product: RoadmapProduct }) {
  return (
    <li data-testid="board-row" className={`${ROW} flex min-w-0 items-center justify-between gap-2`}>
      <div className="min-w-0">
        <Name product={product} />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Health product={product} />
      </div>
    </li>
  )
}

/** One product. */
export function BoardRow({
  product,
  target,
  most,
  desk,
  open,
}: {
  product: RoadmapProduct
  target: RoadmapModel['target']
  /** the board's busiest day */
  most: number
  /** at the desk the row opens in place, else beside the page */
  desk: boolean
  open: boolean
}) {
  const repos = reposLine(product)
  const expanded = desk && open
  return (
    <li className="flex min-w-0 flex-col">
      <div data-testid="board-row" className={`${COLUMNS} ${ROW}`}>
        <div className={SPAN.product}>
          {desk ? <Opener product={product} open={open} /> : <Peeker product={product} />}
          {/* the tablet has no room for a second line under the name */}
          {repos ? <p className="truncate text-xs text-muted-foreground @regular:@max-wide:hidden">{repos}</p> : null}
        </div>
        <div className={`${SPAN.health} flex items-center gap-1`}>
          <Health product={product} />
        </div>
        <div className={SPAN.plan}>
          <Strip product={product} />
        </div>
        <div className={SPAN.horizon}>
          <Horizon product={product} target={target} />
        </div>
        <div className={SPAN.week}>
          <Week product={product} most={most} />
        </div>
        <div className={SPAN.holds}>
          <Holds product={product} />
        </div>
      </div>
      {expanded ? (
        <div data-testid="board-plan" className="rounded-md bg-muted py-1.5">
          <ProductPlan projects={workSearch(product).project.split(',')} />
        </div>
      ) : null}
    </li>
  )
}
