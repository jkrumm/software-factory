import { Link } from '@tanstack/react-router'
import { MiniBars, type FocusScope } from 'basalt-ui/charts'
import { cn, vars } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { useState } from 'react'
import { InfoHint } from '@/components/kit/info-hint'
import { OldStamp, Part } from '@/components/overview/part'
import { AskAbout } from '@/components/talk/ask-about'
import { bucketName, type ClockPoint } from '@/lib/now'
import type { PlanLine, ProductRow, ProductsTable } from '@/lib/now-products'
import type { Reading } from '@/lib/sealed'
import { listOf } from '@/lib/shipped'
import { NOW_WORDS, STATE_LABELS } from '@software-factory/contract'

// The products under the clock: a list of links with fixed column widths, not a table, since its bars stand in the clock's
// own columns. The name column is the clock's axis gutter and the figure columns are the room the clock leaves at its right.

/**
 * The name column in px (`w-40`): with the card's own padding before it, the clock's left gutter while the bars are drawn.
 * It holds a name and, at its right end, the room of a product's chat control.
 */
export const NAME_WIDTH = 160
/**
 * What stands right of the bars, where the clock ends: lasts and three figures (`w-24 w-9 w-13 w-13`), and on a wide
 * container its own limit (`w-28`), which else stands under the name.
 */
export const TRAIL_ROOM = 'pr-59 @wide:pr-87'
/** The same room as a width, for what stands in it beside the clock. */
export const TRAIL_WIDTH = 'w-59 @wide:w-87'

/** The outline of 48 hours in px. */
const LASTS_PX = 48
const ROW = 'relative flex min-h-7 min-w-0 items-center pointer-coarse:min-h-11'
const NAME = 'min-w-0 truncate pr-2'
const nameWidth = (phone: boolean): string => (phone ? 'flex-1' : 'w-40 shrink-0')
const BUCKET_WORDS = { hour: 'by the hour', '3h': 'by 3 hours', day: 'by the day' } as const

interface ListProps {
  table: ProductsTable
  /** when the table was read, and the read that gave it */
  asked: { at: string | null; readArgs: string[] }
  scope: FocusScope<ClockPoint>
  phone: boolean
  plans: Reading<Record<string, PlanLine[]>>
}

function Bars({ row, table, scope }: { row: ProductRow } & Pick<ListProps, 'table' | 'scope'>) {
  return (
    // above the row's link, so an hour can be pointed at
    <div data-column="bars" className="relative z-1 min-w-0 flex-1">
      <MiniBars
        points={[
          ...table.points.map((point, i) => ({ value: row.bars[i] ?? 0, label: bucketName(point, table.bucket) })),
          // an old reading ends before the axis does
          ...Array.from({ length: table.gaps }, () => ({ value: null, label: 'not known' })),
        ]}
        max={table.most}
        height={20}
        highlight={-1}
        tooltip={false}
        focus={scope}
        sentence={`${row.name}: shipped per column of the clock, ${row.day} ${table.hours ? 'in the stretch' : 'in 24 hours'}`}
      />
    </div>
  )
}

function Lasts({ lasts }: Pick<ProductRow, 'lasts'>) {
  return (
    <div data-column="lasts" className="flex w-24 shrink-0 items-center gap-1 pl-1">
      {/* a pixel an hour, its figure right after it */}
      {lasts.share === null ? null : (
        <span
          aria-hidden
          className="block h-2 w-(--lasts) min-w-2 shrink-0 rounded-full border border-muted-foreground"
          style={vars({ '--lasts': `${lasts.share * LASTS_PX}px` })}
        />
      )}
      <span className="truncate text-xs text-muted-foreground tabular-nums">
        {lasts.words ? <span className="sr-only">Lasts </span> : null}
        {lasts.words}
      </span>
    </div>
  )
}

function Figures({
  day,
  atWork,
  queued,
  listed,
  hours,
}: Pick<ProductRow, 'day' | 'atWork' | 'queued'> &
  Pick<ProductsTable, 'hours'> & {
    /** the product whose count opens the list it counted */
    listed?: string
  }) {
  const span = hours ? 'in the stretch' : 'in 24 hours'
  return (
    <>
      <div data-column="day" className="w-9 shrink-0 text-right font-medium tabular-nums">
        {listed && day ? (
          // above the row's own link
          <Link
            {...listOf({ window: '24h', product: listed, ...hours })}
            className="relative z-1 inline-flex min-h-6 min-w-6 items-center justify-end rounded-sm focus-ring hover:underline pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          >
            {day}
            <span className="sr-only">
              {' '}
              shipped {span} by {listed}
            </span>
          </Link>
        ) : (
          <>
            {day}
            <span className="sr-only">{day ? ` shipped ${span}` : null}</span>
          </>
        )}
      </div>
      <div data-column="at-work" className="w-13 shrink-0 text-right tabular-nums">
        {atWork}
        <span className="sr-only"> {NOW_WORDS.atWork.word}</span>
      </div>
      <div data-column="queued" className="w-13 shrink-0 text-right text-muted-foreground tabular-nums">
        {queued}
        <span className="sr-only"> {NOW_WORDS.queued.word}</span>
      </div>
    </>
  )
}

function Row({ row, table, scope, phone, plans, asked }: { row: ProductRow } & ListProps) {
  const { project } = row
  return (
    <DividedItem>
      <div
        data-testid="product-row"
        data-product={row.name}
        className={cn(ROW, 'group/row', project && 'hover:bg-accent')}
      >
        {/* a product's name and its own line stop short of the chat control at the cell's right end */}
        <div className={cn(NAME, project && 'pr-14', 'pointer-coarse:pr-12', nameWidth(phone))}>
          {project ? (
            // the link is stretched over its row
            <Link to="/projects/$name" params={{ name: project }} className="after:absolute after:inset-0">
              {row.name}
            </Link>
          ) : (
            <span className="text-muted-foreground">{row.name}</span>
          )}
          {row.own ? (
            <span className="block truncate text-xs text-muted-foreground @wide:hidden">{row.own}</span>
          ) : null}
        </div>
        {/* at the end of the name's cell, off the bars so each stays pointable; with a mouse only under the pointer and by keyboard */}
        {project ? (
          <span className="relative w-0 shrink-0 self-stretch">
            <span className="absolute inset-y-0 right-0 z-1 flex items-center bg-background opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-data-open:opacity-100 pointer-coarse:bg-transparent pointer-coarse:opacity-100">
              <AskAbout
                quiet
                row
                label={row.name}
                value={`${row.day} shipped ${table.hours ? 'in the stretch' : 'in 24 hours'}, ${row.atWork} ${NOW_WORDS.atWork.word}, ${row.queued} ${NOW_WORDS.queued.word}`}
                read="now"
                args={asked.readArgs}
                at={asked.at}
              />
            </span>
          </span>
        ) : null}
        {phone ? null : (
          <>
            <Bars row={row} table={table} scope={scope} />
            <Lasts lasts={row.lasts} />
          </>
        )}
        <Figures
          day={row.day}
          atWork={row.atWork}
          queued={row.queued}
          hours={table.hours}
          {...(project ? { listed: row.name } : {})}
        />
        {phone ? null : (
          <div
            data-column="own"
            className="hidden w-28 shrink-0 truncate pl-3 text-xs text-muted-foreground @wide:block"
          >
            {row.own}
          </div>
        )}
      </div>
      {table.plans && project ? <Plans product={row.name} plans={plans} /> : null}
    </DividedItem>
  )
}

function Plans({ product, plans }: { product: string; plans: ListProps['plans'] }) {
  return (
    <Part name="plans" reading={plans} height={20} stamp={false} className="pl-3">
      {(byProduct) => (
        <ul aria-label={`Open plans of ${product}`} className="flex min-w-0 flex-col pb-1">
          {(byProduct[product] ?? []).map((line) => (
            <li key={line.plan} className="flex min-w-0 gap-2 text-xs text-muted-foreground">
              <Link
                to="/projects/$name/plan"
                params={{ name: line.project }}
                className="min-w-0 truncate pointer-coarse:leading-11"
              >
                {line.name}
              </Link>
              <span className="shrink-0 tabular-nums">{line.words}</span>
            </li>
          ))}
        </ul>
      )}
    </Part>
  )
}

/** The captions over the columns; each figure also names itself to a screen reader. */
function Captions({ table, phone, plans }: Pick<ListProps, 'table' | 'phone' | 'plans'>) {
  return (
    <div className="flex min-w-0 items-center border-b border-border pb-1 text-xs text-muted-foreground">
      <div className={cn(NAME, nameWidth(phone))}>
        Products
        {table.plans ? <OldStamp reading={plans} /> : null}
      </div>
      {phone ? null : (
        <>
          <div data-testid="products-scale" className="min-w-0 flex-1 truncate">
            Shipped {BUCKET_WORDS[table.bucket]}, one scale to {table.most}{' '}
          </div>
          <div className="flex w-24 shrink-0 items-center gap-1 pl-1">
            {table.hours ? null : (
              <>
                Lasts <InfoHint word="lasts" />
              </>
            )}
          </div>
        </>
      )}
      <div className="w-9 shrink-0 text-right">{table.hours ? 'Ships' : '24 h'}</div>
      <div className="w-13 shrink-0 text-right">{STATE_LABELS.atWork}</div>
      <div className="w-13 shrink-0 text-right">{STATE_LABELS.queued}</div>
      {phone ? null : (
        <div className="hidden w-28 shrink-0 truncate pl-3 @wide:block">{table.hours ? null : 'Its own limit'}</div>
      )}
    </div>
  )
}

// padded as the card of the clock pads its plot, so the columns meet
function ProductList(props: ListProps) {
  const { table, phone } = props
  const [open, setOpen] = useState(false)
  const { folded, other } = table
  return (
    <div className={cn('flex min-w-0 flex-col text-sm', !phone && 'px-4')}>
      {table.hours ? (
        <p className="pb-1 text-xs text-muted-foreground">At work and queued are averages over these hours.</p>
      ) : null}
      <Captions {...props} />
      <DividedList label="Products" padding="none">
        {table.rows.map((row) => (
          <Row key={row.key} row={row} {...props} />
        ))}
        {folded && open ? folded.rows.map((row) => <Row key={row.key} row={row} {...props} />) : null}
        {folded ? (
          <DividedItem>
            <div data-testid="products-fold" className={ROW}>
              <div className="min-w-0 flex-1">
                <Button variant="link" size="sm" data-basalt-hit="" aria-expanded={open} onClick={() => setOpen(!open)}>
                  {open ? 'Fold the quieter ones' : folded.label}
                </Button>
              </div>
              {open ? null : (
                <Figures day={folded.day} atWork={folded.atWork} queued={folded.queued} hours={table.hours} />
              )}
              {phone ? null : <div className="hidden w-28 shrink-0 @wide:block" />}
            </div>
          </DividedItem>
        ) : null}
        {other ? <Row row={other} {...props} /> : null}
      </DividedList>
    </div>
  )
}

/** Every product on the clock's hours, under it. */
export function Products({
  reading,
  readArgs,
  ...props
}: { reading: Reading<ProductsTable>; readArgs: string[] } & Omit<ListProps, 'table' | 'asked'>) {
  return (
    <div data-testid="overview-products" data-shot="overview-products" className="min-w-0">
      <Part name="products" reading={reading} height={360}>
        {(table) => <ProductList table={table} asked={{ at: reading.readAt, readArgs }} {...props} />}
      </Part>
    </div>
  )
}
