import { Link } from '@tanstack/react-router'
import {
  WAY_PARTS,
  type WayLost,
  type WayModel,
  type WayPart,
  type WayParts,
  type WayRow,
} from '@software-factory/contract'
import { useControl, useNow } from 'basalt-ui'
import { cn, vars } from 'basalt-ui/core/cn'
import { filters, filter } from 'basalt-ui/controls'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { PageStamp, Part } from '@/components/overview/part'
import { RoomsEdge } from '@/components/overview/rooms'
import { Page, PageHeader } from '@/components/page'
import { useRoomPhone } from '@/lib/pane'
import { useConnection } from '@/lib/connection'
import { deliveryFilters } from '@/lib/filters'
import { ROOMS } from '@/lib/rooms'
import {
  causeWords,
  countWords,
  gateWords,
  headWords,
  isWait,
  minuteWords,
  nothingLost,
  PART_LEGEND,
  type Piece,
  piecesOf,
  productName,
  repairWords,
  restWords,
  rowWords,
  scaleOf,
  shipWords,
  sumOfParts,
} from '@/lib/delivery'
import { useWayReading, useWhereReading } from '@/queries/now'

const [, , , , , , ROOM] = ROOMS

/** Solid is work, a grey for the agent, our machines and GitHub; hatched is waiting. */
const FILL: Record<WayPart | 'waits', string> = {
  agent: 'bg-foreground/75',
  review: 'bg-foreground/75',
  checks: 'bg-muted-foreground/80',
  live: 'bg-muted-foreground/80',
  github: 'bg-muted-foreground/35',
  start: 'hatch-wait',
  owner: 'hatch-wait',
  slot: 'hatch-wait',
  merge: 'hatch-wait',
  waits: 'hatch-wait',
}

/** The key of one bar: each look with its words and its time. */
export function PartKey({ parts }: { parts: WayParts }) {
  const sums = PART_LEGEND.map(({ part, words }) => ({
    part,
    words,
    minutes: WAY_PARTS.reduce((sum, one) => (FILL[one] === FILL[part] ? sum + parts[one] : sum), 0),
  }))
  return (
    <ul aria-label="Key" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
      {sums
        .filter((sum) => sum.minutes > 0)
        .map(({ part, words, minutes }) => (
          <li key={part} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn('size-2.5 rounded-chip', FILL[part])} />
            {words} {minuteWords(minutes)}
          </li>
        ))}
    </ul>
  )
}

export function Bar({ pieces }: { pieces: readonly Piece[] }) {
  return (
    <span aria-hidden="true" data-testid="way-bar" className="flex h-4 w-full min-w-0 gap-px">
      {pieces.map((piece) => (
        <span
          key={piece.part}
          data-part-of-way={piece.part}
          data-wait={isWait(piece.part) || undefined}
          className={cn('h-full w-(--share) shrink first:rounded-l-sm last:rounded-r-sm', FILL[piece.part])}
          style={vars({ '--share': `${piece.share * 100}%` })}
        />
      ))}
    </span>
  )
}

const partsSentence = (pieces: readonly Piece[]): string => pieces.map((piece) => piece.words).join(', ')

function Head({ model, old }: { model: WayModel; old: boolean }) {
  const words = headWords(model)
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p data-testid="way-head" className={cn('text-2xl font-semibold tabular-nums', old && 'text-muted-foreground')}>
        {words.title}
      </p>
      <p className="text-sm text-muted-foreground tabular-nums">{words.facts}</p>
      {words.split ? (
        <>
          <span aria-hidden="true" className="flex h-5 w-full gap-px">
            <span
              className="h-full w-(--share) rounded-l-sm bg-muted-foreground"
              style={vars({ '--share': `${words.split.worked * 100}%` })}
            />
            <span
              className="hatch-wait h-full w-(--share) rounded-r-sm"
              style={vars({ '--share': `${words.split.waited * 100}%` })}
            />
          </span>
          <p className="flex flex-wrap gap-x-6 text-sm text-muted-foreground tabular-nums">
            <span>
              <span className="text-base font-semibold text-foreground">{words.worked}</span> worked
            </span>
            <span>
              <span className="text-base font-semibold text-foreground">{words.waited}</span> idle
            </span>
          </p>
        </>
      ) : null}
    </div>
  )
}

function Ships({ row, scale }: { row: WayRow; scale: number }) {
  const phone = useRoomPhone()
  return (
    <ol aria-label={`Slowest ships of ${productName(row.product)}`} className="flex min-w-0 flex-col gap-2 pt-2">
      {row.list.map((ship) => {
        const pieces = piecesOf(ship.parts, scale)
        const took = (
          <span className={cn('shrink-0 text-right text-sm tabular-nums', !phone && 'w-64')}>
            {ship.toLive === null ? 'not seen live' : minuteWords(ship.toLive)}
          </span>
        )
        return (
          <li key={ship.issue} data-testid="way-ship" className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 items-baseline justify-between gap-3">
              <Link
                to="/issues/$id"
                params={{ id: ship.issue.replace('issue_', '') }}
                className="min-w-0 truncate py-1 pl-2.5 text-sm focus-ring"
                data-shot-cut="one line a title; the whole title is in the panel the row opens"
              >
                {ship.title}
              </Link>
              {phone ? took : null}
            </div>
            {phone ? (
              <Bar pieces={pieces} />
            ) : (
              <span className="flex min-w-0 items-center gap-x-3">
                <span aria-hidden="true" className="w-40 shrink-0" />
                <span className="flex min-w-0 flex-1">
                  <Bar pieces={pieces} />
                </span>
                {took}
              </span>
            )}
            <span className="sr-only">{partsSentence(pieces)}</span>
          </li>
        )
      })}
    </ol>
  )
}

function Product({ row, scale, open, toggle }: { row: WayRow; scale: number; open: boolean; toggle: () => void }) {
  const phone = useRoomPhone()
  const name = productName(row.product)
  const pieces = row.parts ? piecesOf(row.parts, scale) : []
  const gate = gateWords(row)
  const opens = row.parts !== null || row.list.length > 0
  const figure = row.sum === null ? null : minuteWords(row.sum)
  return (
    <DividedItem>
      <div data-testid="way-product" data-product={name} className="flex min-w-0 flex-col">
        <div className={cn('flex min-w-0 gap-x-3 gap-y-1', phone ? 'flex-col' : 'items-center')}>
          <span className={cn('flex min-w-0 items-center justify-between gap-2', !phone && 'w-40 shrink-0')}>
            {opens ? (
              <Button type="button" variant="ghost" size="sm" aria-expanded={open} onClick={toggle} className="min-w-0">
                <span className="truncate">{name}</span>
              </Button>
            ) : (
              <span className="min-w-0 truncate px-2.5 text-xs font-medium">{name}</span>
            )}
            {phone && figure ? <span className="shrink-0 text-sm tabular-nums">{figure}</span> : null}
          </span>
          {row.parts ? (
            <span className={cn('flex min-w-0 flex-col', !phone && 'flex-1')}>
              <Bar pieces={pieces} />
              <span className="sr-only">{partsSentence(pieces)}</span>
            </span>
          ) : (
            <span className={cn('text-xs text-muted-foreground tabular-nums', !phone && 'flex-1')}>
              {countWords(row)}
            </span>
          )}
          {phone ? (
            <span className="flex flex-col text-xs text-muted-foreground tabular-nums">
              {row.parts ? <span>{rowWords(row)}</span> : null}
              {gate ? <span>{gate}</span> : null}
            </span>
          ) : (
            <span className="flex w-64 shrink-0 flex-col items-end text-right tabular-nums">
              <span className="text-sm">
                {figure ? `${figure}, ` : ''}
                <span className="text-muted-foreground">{shipWords(row.ships)}</span>
              </span>
              {row.median === null ? null : (
                <span className="text-xs text-muted-foreground">median to live {minuteWords(row.median)}</span>
              )}
              {gate ? <span className="text-xs text-muted-foreground">{gate}</span> : null}
            </span>
          )}
        </div>
        {open ? (
          <>
            <p data-testid="way-parts" className="pt-2 pl-2.5 text-xs text-muted-foreground tabular-nums">
              {partsSentence(pieces)}
            </p>
            {row.list.length > 0 ? <Ships row={row} scale={scale} /> : null}
          </>
        ) : null}
      </div>
    </DividedItem>
  )
}

function Products({ model }: { model: WayModel }) {
  const [open, setOpen] = useControl(deliveryFilters.field.product)
  const rows = model.other ? [...model.products, model.other] : model.products
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No product shipped in this time.</p>
  // one scale for every bar on the page: an opened product's slowest ship may be longer than any average
  const ships = rows.find((row) => productName(row.product) === open)?.list ?? []
  const scale = Math.max(scaleOf(rows), ...ships.map((ship) => sumOfParts(ship.parts)))
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul aria-label="Key" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {PART_LEGEND.map(({ part, words }) => (
          <li key={part} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn('size-2.5 rounded-chip', FILL[part])} />
            {words}
          </li>
        ))}
      </ul>
      <p className="text-right text-xs text-muted-foreground">Average recorded time of one ship</p>
      <DividedList label="Products" padding="compact">
        {rows.map((row) => {
          const name = productName(row.product)
          return (
            <Product
              key={name}
              row={row}
              scale={scale}
              open={open === name}
              toggle={() => setOpen(open === name ? '' : name)}
            />
          )
        })}
      </DividedList>
    </div>
  )
}

function Line({ line }: { line: WayLost }) {
  const now = useNow(60_000)
  const phone = useRoomPhone()
  const repair = line.repair ? (
    <Link
      to="/issues/$id"
      params={{ id: line.repair.issue.replace('issue_', '') }}
      className="w-fit shrink-0 py-1 text-sm underline underline-offset-4 focus-ring"
    >
      {repairWords(line.repair, now)}
    </Link>
  ) : null
  const minutes = minuteWords(line.minutes)
  return (
    <DividedItem>
      <div data-testid="way-lost-line" className="flex min-w-0 items-baseline gap-x-4">
        {phone ? null : <span className="w-20 shrink-0 text-sm font-semibold tabular-nums">{minutes}</span>}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm">{causeWords(line)}</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {phone ? <span className="font-semibold text-foreground">{minutes}, </span> : null}
            {productName(line.product)}, {shipWords(line.ships)}
          </span>
          {phone ? repair : null}
        </span>
        {phone ? null : repair}
      </div>
    </DividedItem>
  )
}

function Lost({ lost }: { lost: WayModel['lost'] }) {
  if (nothingLost(lost))
    return <p className="text-sm text-muted-foreground">No cause cost a product more than 30 minutes.</p>
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <DividedList label="Where time was lost" padding="compact">
        {lost.lines.map((line) => (
          <Line key={`${line.cause} ${line.product}`} line={line} />
        ))}
      </DividedList>
      {lost.rest.lines > 0 ? (
        <p className="text-xs text-muted-foreground tabular-nums">{restWords(lost.rest)}</p>
      ) : null}
    </div>
  )
}

/**
 * Delivery: how long a change takes from filed to live, a bar of the way per product, and the minutes that were for
 * nothing with their repair.
 */
export function DeliveryRoom() {
  const [window] = useControl(deliveryFilters.field.window)
  const { reading, note } = useWayReading(window)
  const { label } = useConnection()
  const where = useWhereReading()
  const controls = filters([filter(deliveryFilters.field.window, 'Window', { as: 'segmented' })])
  return (
    <Page wide>
      <PageHeader title={ROOM.name} {...(note ? { note } : {})} controls={controls} />
      <div className="flex min-w-0 flex-col gap-8">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <RoomsEdge here={ROOM} />
          <PageStamp reading={reading} way={label} />
        </div>
        <Part name="way-head" reading={reading} height={140}>
          {(model, { old }) => <Head model={model} old={old} />}
        </Part>
        <Section title="By product">
          <Part name="way-products" reading={reading} height={360}>
            {(model) => <Products model={model} />}
          </Part>
        </Section>
        <Section title="Where time was lost">
          <Part name="way-lost" reading={reading} height={160}>
            {(model) => <Lost lost={model.lost} />}
          </Part>
        </Section>
        <Part name="way-where" reading={where} height={24}>
          {(title, { old }) => (
            <p data-testid="way-where" className={cn('text-sm', old && 'text-muted-foreground')}>
              <span className="text-muted-foreground">Where it runs: </span>
              <Link to="/machines" className="underline underline-offset-4 focus-ring">
                {title}
              </Link>
            </p>
          )}
        </Part>
      </div>
    </Page>
  )
}
