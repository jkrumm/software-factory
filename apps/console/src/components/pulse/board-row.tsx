import { PRODUCT_HEALTH, type RoadmapModel, type RoadmapProduct } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { Badge } from 'basalt-ui/ui/badge'
import { InfoHint } from 'basalt-ui/ui/info-hint'
import {
  healthTone,
  holdsLines,
  horizonMark,
  horizonSentence,
  reposLine,
  type StripPart,
  stripSegments,
  stripSentence,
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
const PAINT: Record<StripPart, { fill: string; fillOpacity?: number; stroke?: string; transform?: string }> = {
  done: { fill: 'var(--basalt-ink-faint)', fillOpacity: 0.4 },
  // edged in the surface colour, so it never fuses with the outline of "ready" beside it
  inWork: { fill: 'var(--basalt-brand)', stroke: 'var(--basalt-card)' },
  // 2 px to the right, so a gap parts it from "in work"
  ready: { fill: 'transparent', stroke: 'var(--basalt-brand)', transform: 'translate(2 0)' },
  waitingFactory: { fill: 'var(--basalt-warn)', fillOpacity: 0.35 },
  onYou: { fill: 'var(--basalt-warn)' },
  held: { fill: 'var(--basalt-bad)' },
}

/** The segments of a strip, or the one swatch of its key, on a track as wide as its box. */
export function Segments({
  parts,
  label,
  className,
}: {
  parts: readonly { key: StripPart; x: number; width: number }[]
  /** the accessible name; without one the track is decoration */
  label?: string
  className: string
}) {
  return (
    <svg {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} className={className}>
      {parts.map((part) => (
        // oxlint-disable-next-line basalt/primitive-bypass -- Meter's parts take no outlined segment, which "ready" is drawn as
        <rect
          key={part.key}
          x={`${part.x}%`}
          width={`${part.width}%`}
          y="0.5"
          height="9"
          strokeWidth="1"
          {...PAINT[part.key]}
        />
      ))}
    </svg>
  )
}

function Strip({ product }: { product: RoadmapProduct }) {
  return (
    <div className="flex items-center gap-2">
      <Segments
        parts={stripSegments(product.plan)}
        label={stripSentence(product)}
        className="h-2.5 min-w-0 flex-1 overflow-visible"
      />
      <span className="w-14 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{product.plan.label}</span>
    </div>
  )
}

const BAND_OPACITY = [0.34, 0.2, 0.1]

function Horizon({ product, target }: { product: RoadmapProduct; target: RoadmapModel['target'] }) {
  const mark = horizonMark(product.horizon, target)
  const ends = [0, ...mark.bands, 100]
  return (
    <div
      className="flex items-center gap-2"
      title={product.horizon.days === null ? 'No supply row to count' : undefined}
    >
      <svg role="img" aria-label={horizonSentence(product, target)} className="h-3.5 min-w-0 flex-1 overflow-visible">
        {BAND_OPACITY.map((opacity, at) => (
          // oxlint-disable-next-line basalt/primitive-bypass -- Meter draws no bands behind a bar with a target and no off-scale caret
          <rect
            key={opacity}
            x={`${ends[at]}%`}
            width={`${(ends[at + 1] ?? 100) - (ends[at] ?? 0)}%`}
            height="100%"
            fill="var(--basalt-ink-faint)"
            fillOpacity={opacity}
          />
        ))}
        <rect y="5" height="4" width={`${mark.bar}%`} fill="var(--basalt-ink)" />
        <line
          x1={`${mark.target}%`}
          x2={`${mark.target}%`}
          y1="0"
          y2="100%"
          strokeWidth="4"
          stroke="var(--basalt-card)"
        />
        <line
          x1={`${mark.target}%`}
          x2={`${mark.target}%`}
          y1="0"
          y2="100%"
          strokeWidth="2"
          stroke="var(--basalt-brand)"
        />
        {mark.offScale ? (
          <svg x="100%" className="overflow-visible">
            <path d="M2 3 L8 7 L2 11 Z" fill="var(--basalt-ink)" />
          </svg>
        ) : null}
      </svg>
      <span className="w-11 shrink-0 text-right text-xs tabular-nums">{mark.words}</span>
    </div>
  )
}

const SLOT = 100 / 7

/** Each day as a baseline, its planned ships from the bottom and the upkeep on them. */
const dayRects = (week: RoadmapProduct['week'], most: number) =>
  weekBars(week, most).flatMap((day, at) => {
    const slot = { x: `${at * SLOT}%`, width: `${SLOT * 0.75}%` }
    return [
      { ...slot, key: `${day.day}-base`, y: '95%', height: '5%', fill: 'var(--basalt-ink-faint)', fillOpacity: 0.4 },
      {
        ...slot,
        key: `${day.day}-planned`,
        y: `${100 - day.planned}%`,
        height: `${day.planned}%`,
        fill: 'var(--basalt-ink)',
        fillOpacity: 1,
      },
      {
        ...slot,
        key: `${day.day}-upkeep`,
        y: `${100 - day.planned - day.upkeep}%`,
        height: `${day.upkeep}%`,
        fill: 'var(--basalt-ink-faint)',
        fillOpacity: 0.45,
      },
    ]
  })

function Week({ product, most }: { product: RoadmapProduct; most: number }) {
  return (
    <div className="flex items-center gap-1.5">
      <svg
        role="img"
        aria-label={`${product.name}: ${product.shipped7d} shipped in 7 days, ${product.planned7d} planned`}
        className="h-5 w-9 shrink-0 @wide:w-12"
      >
        {dayRects(product.week, most).map(({ key, ...rect }) => (
          // oxlint-disable-next-line basalt/primitive-bypass -- MiniBars stacks no second series: planned under upkeep
          <rect key={key} {...rect} />
        ))}
      </svg>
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

/** The product's name; its link is stretched over the whole row. */
function Name({ product }: { product: RoadmapProduct }) {
  return (
    <Link
      to="/work"
      search={workSearch(product) as never}
      data-keynav=""
      className="flex min-h-6 items-center text-sm font-semibold outline-none after:absolute after:inset-0"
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
}: {
  product: RoadmapProduct
  target: RoadmapModel['target']
  /** the board's busiest day */
  most: number
}) {
  const repos = reposLine(product)
  return (
    <li data-testid="board-row" className={`${COLUMNS} ${ROW}`}>
      <div className={SPAN.product}>
        <Name product={product} />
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
    </li>
  )
}
