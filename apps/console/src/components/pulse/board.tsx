import type { RoadmapModel } from '@software-factory/contract'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { BoardRow, COLUMNS, Segments, SPAN } from '@/components/pulse/board-row'
import { busiestDay, fleetWords, foldedLine, STRIP_PARTS } from '@/lib/roadmap-page'
import { useRoadmap } from '@/queries/roadmap'

const INFO =
  'The head counts the rows the factory can build without you and the days they last at the planned pace. One row per product, in your Herdr groups. Plan: its rows by where they stand, done of all. Horizon: the days its supply lasts at the planned pace of the last 7 days, with the target tick; the bands behind end at 1 and 2 days. 7 days: ships by day, planned under upkeep. Last, the wait that holds the most of it and the row that starts next. A row opens Work for that product.'

const HEADS = [
  [SPAN.product, 'Product'],
  [SPAN.health, 'Health'],
  [SPAN.plan, 'Plan rows done'],
  [SPAN.horizon, 'Horizon, 0 to 5 d'],
  [SPAN.week, 'Shipped, 7 d'],
  [SPAN.holds, 'What holds it, then next'],
] as const

function Swatch({ fill, opacity = 1, tick = false }: { fill: string; opacity?: number; tick?: boolean }) {
  return (
    <svg aria-hidden="true" className="size-2.5">
      <rect x={tick ? 4 : 0} width={tick ? 2 : '100%'} height="100%" fill={fill} fillOpacity={opacity} />
    </svg>
  )
}

/** The strip's colours, the target tick and the week's two parts, once for every row. A group never splits. */
function Key({ target }: { target: number }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 text-xs text-muted-foreground">
      <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">Plan rows</span>
        {STRIP_PARTS.map((part) => (
          <span key={part.key} className="flex items-center gap-1">
            <Segments parts={[{ key: part.key, x: 0, width: 100 }]} className="size-2.5" />
            {part.label}
          </span>
        ))}
      </li>
      <li className="flex items-center gap-1">
        <span className="font-semibold">Horizon</span>
        <Swatch fill="var(--basalt-brand)" tick />
        Target {target} d
      </li>
      <li className="flex items-center gap-1">
        <span className="font-semibold">Shipped a day</span>
        <Swatch fill="var(--basalt-ink)" />
        Planned
        <Swatch fill="var(--basalt-ink-faint)" opacity={0.45} />
        Upkeep
      </li>
      <li className="basis-full @wide:hidden">
        Each row: plan rows done of all, days of supply, ships in 7 days and how many of them were planned.
      </li>
    </ul>
  )
}

function Folded({ group }: { group: RoadmapModel['groups'][number] }) {
  if (!group.folded) return null
  const [who, shipped] = foldedLine(group.folded, group.products.length > 0)
  return (
    <p
      className="flex flex-wrap gap-x-1 px-2 py-1 text-xs text-muted-foreground tabular-nums"
      title={group.folded.names.join(', ')}
    >
      {/* a name never breaks at its hyphen */}
      <span>{who.replaceAll('-', '\u2011')}</span>
      <span className="basis-full @wide:basis-auto">
        <span className="hidden @wide:inline">· </span>
        {shipped}
      </span>
    </p>
  )
}

function Groups({ model }: { model: RoadmapModel }) {
  const most = busiestDay(model)
  return (
    <div className="@container flex flex-col gap-3 py-3 pr-3">
      <Key target={model.target.home} />
      <div aria-hidden="true" className={`${COLUMNS} hidden px-2 text-xs text-muted-foreground @wide:grid`}>
        {HEADS.map(([span, word]) => (
          <p key={word} className={`${span} truncate`}>
            {word}
          </p>
        ))}
      </div>
      {model.groups.map((group) => (
        <section key={group.group} aria-label={group.group} className="flex min-w-0 flex-col">
          <p className="px-2 text-xs font-semibold text-muted-foreground">{group.group}</p>
          <ul className="flex flex-col">
            {group.products.map((product) => (
              <BoardRow key={product.name} product={product} target={model.target} most={most} />
            ))}
          </ul>
          {group.folded ? <Folded group={group} /> : null}
        </section>
      ))}
    </div>
  )
}

/** The roadmap of every product on one card. It reads no visit marker and writes nothing. */
export function Board() {
  const query = shotState(useRoadmap())
  const compact = useSizeClass() === 'compact'
  const model = query.data
  const empty = model?.groups.length === 0
  return (
    <Card flush data-testid="pulse-board" data-shot="pulse-board" className="min-w-0">
      <CardBand
        title="Products"
        headingLevel={2}
        wrap
        info={INFO}
        {...(model && !empty ? { subtitle: fleetWords(model) } : {})}
      />
      <CardPhase
        phase={query}
        empty={{
          when: () => empty,
          cause: 'No products yet. A product shows here once the factory has read its project.',
        }}
        className="flex flex-col"
        skeleton={{ height: compact ? 1600 : 840 }}
      >
        <Inset className="grow">{model ? <Groups model={model} /> : null}</Inset>
      </CardPhase>
    </Card>
  )
}
