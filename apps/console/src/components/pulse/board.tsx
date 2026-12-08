import type { RoadmapModel } from '@software-factory/contract'
import { useSearch } from '@tanstack/react-router'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { BoardRow, COLUMNS, NameRow, Segments, SPAN } from '@/components/pulse/board-row'
import { busiestDay, foldedLine, openProducts, STRIP_PARTS } from '@/lib/roadmap-page'
import { useRoadmap } from '@/queries/roadmap'

const INFO =
  'One row per product, in your Herdr groups. Plan: its rows by where they stand, done of all. Horizon: the days its planned supply lasts at what it shipped a day in the last 7 days, with the target tick; the bands behind end at 1 and 2 days. 7 days: ships by day, planned under upkeep. Last, the wait that holds the most of it and the row that starts next. At the desk a click on a row opens its plan rows under it, on a tablet beside the page; on a phone it opens Work.'

const HEADS = [
  [SPAN.product, 'Product'],
  [SPAN.health, 'Health'],
  [SPAN.plan, 'Plan rows done'],
  [SPAN.horizon, 'Horizon, 0 to 5 d'],
  [SPAN.week, 'Shipped, 7 d'],
  // the tablet puts it under each row, where its own words name it
  [`${SPAN.holds} hidden @wide:block`, 'What holds it, then next'],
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
      <li className="basis-full @regular:hidden">
        Each row: plan rows done of all, days of supply, ships in 7 days and how many of them were planned.
      </li>
    </ul>
  )
}

/** A group's name and, beside it, its products with no open row in one line, whole on hover. */
function Head({ group }: { group: RoadmapModel['groups'][number] }) {
  const folded = group.folded ? foldedLine(group.folded, group.products.length > 0) : null
  return (
    <div className="flex min-w-0 flex-col gap-x-3 px-2 text-xs text-muted-foreground @regular:flex-row">
      <p className="shrink-0 font-semibold">{group.group}</p>
      {folded && group.folded ? (
        <p className="hidden min-w-0 truncate tabular-nums @regular:block" title={group.folded.names.join(', ')}>
          {/* a name never breaks at its hyphen */}
          {folded[0].replaceAll('-', '\u2011')} · {folded[1]}
        </p>
      ) : null}
    </div>
  )
}

/** `names`: the phone's board, a product's name and health word per row and nothing to explain. */
function Groups({ model, names, desk }: { model: RoadmapModel; names: boolean; desk: boolean }) {
  const most = busiestDay(model)
  const open = openProducts(useSearch({ strict: false, select: (search: Record<string, unknown>) => search.open }))
  return (
    <div className="@container flex flex-col gap-1.5 py-2 pr-3">
      {names ? null : (
        <>
          <Key target={model.target.home} />
          <div aria-hidden="true" className={`${COLUMNS} hidden px-2 text-xs text-muted-foreground @regular:grid`}>
            {HEADS.map(([span, word]) => (
              <p key={word} className={`${span} truncate`}>
                {word}
              </p>
            ))}
          </div>
        </>
      )}
      {/* the phone lists the products with a health word: a group with none has nothing to show */}
      {model.groups
        .filter((group) => !names || group.products.length > 0)
        .map((group) => (
          <section key={group.group} aria-label={group.group} className="flex min-w-0 flex-col">
            <Head group={group} />
            <ul className="flex flex-col">
              {group.products.map((product) =>
                names ? (
                  <NameRow key={product.name} product={product} />
                ) : (
                  <BoardRow
                    key={product.name}
                    product={product}
                    target={model.target}
                    most={most}
                    desk={desk}
                    open={open.includes(product.name)}
                  />
                ),
              )}
            </ul>
          </section>
        ))}
    </div>
  )
}

/** The roadmap of every product on one card. It reads no visit marker and writes nothing. */
export function Board() {
  const query = shotState(useRoadmap())
  const size = useSizeClass()
  const compact = size === 'compact'
  const model = query.data
  const empty = model?.groups.length === 0
  return (
    <Card flush id="pulse-board" data-testid="pulse-board" data-shot="pulse-board" className="min-w-0">
      <CardBand title="Products" headingLevel={2} wrap info={INFO} />
      <CardPhase
        phase={query}
        empty={{
          when: () => empty,
          cause: 'No products yet. A product shows here once the factory has read its project.',
        }}
        className="flex flex-col"
        skeleton={{ height: compact ? 480 : 640 }}
      >
        <Inset className="grow">
          {model ? <Groups model={model} names={compact} desk={size === 'expanded'} /> : null}
        </Inset>
      </CardPhase>
    </Card>
  )
}
