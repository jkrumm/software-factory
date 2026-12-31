import { Link, linkOptions } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { Facts } from 'basalt-ui/page'
import { changeMarkVariants } from 'basalt-ui/ui/change-mark'
import { Swatch } from 'basalt-ui/ui/status'
import { RichTooltip } from 'basalt-ui/ui/tooltip'
import { type ReactNode } from 'react'
import { LAMP } from '@/components/project/parts'
import { type DayFocus, type Hour, ProductDay } from '@/components/products/hours'
import { paceFacts, type PaceUnread, sinceWords } from '@/components/products/pace'
import { format } from '@/lib/format'
import { planPage } from '@/lib/plan-page'
import { type TableRow } from '@/lib/products-table'
import { listOf } from '@/lib/shipped'
import { AT_WORK_STATIONS, NOW_WORDS, STATE_LABELS } from '@software-factory/contract'

const MUTED = 'text-muted-foreground'
const FIGURE = 'w-16 shrink-0 text-right tabular-nums'
const ROW = 'relative flex min-h-9 min-w-0 items-center gap-x-4 border-t border-border text-sm'
/** Name, then the day, then the figures; a column that is not named here stands from the start. */
const NAME = 'flex w-36 shrink-0 items-center gap-2 @wide:w-40'
const DAY = 'min-w-0 flex-3'
const PLAN = 'products-plan min-w-0 flex-2'
const END = 'products-end'
const MID = 'hidden @wide:block'

const figure = (n: number | null): string => (n === null ? '–' : n === 0 ? '' : format.number(n))

const signWords = (row: TableRow): string | null =>
  row.sign === 'broken'
    ? 'broken'
    : row.sign === 'stuck'
      ? `${row.stuck} stuck`
      : row.sign === 'report'
        ? `${row.reports} open in production`
        : null

/** The open sign before a name; its words stand under the name where the table is wide, else only for a screen reader. */
function SignMark({ row }: { row: TableRow }) {
  const words = signWords(row)
  return (
    <span className="flex w-3 shrink-0 justify-center">
      {words === null ? null : (
        <>
          {row.sign === 'stuck' ? (
            <span aria-hidden className={changeMarkVariants({ state: 'stuck' })} />
          ) : (
            <Swatch color={row.sign === 'broken' ? LAMP.bad : LAMP.warn} />
          )}
          <span className="sr-only">{words}</span>
        </>
      )}
    </span>
  )
}

/** What a narrow row says under the name, where its columns are gone. */
const movingWords = (row: TableRow): string =>
  [
    row.atWork ? `${row.atWork} ${NOW_WORDS.atWork.word}` : null,
    row.queued ? `${row.queued} ${NOW_WORDS.queued.word}` : null,
  ]
    .filter((words) => words !== null)
    .join(', ')

/** A last ship links to the list of 30 days while it is safely inside it; an older one is only its day. */
const inList = (at: string, now: number): boolean => now - Date.parse(at) < 29 * 86_400_000

/** What has no column: how long the work lasts, the plan's end, since when it is live and what is to tidy up. */
const hoverFacts = (row: TableRow, now: number, unread: PaceUnread) => [
  ...paceFacts(row, now, unread),
  ...(row.upkeep > 0 ? [{ label: 'To tidy up', value: format.number(row.upkeep) }] : []),
]

function Name({ row, now, unread }: { row: TableRow; now: number; unread: PaceUnread }) {
  const moving = movingWords(row)
  const sign = signWords(row)
  const facts = row.work ? [] : hoverFacts(row, now, unread)
  return (
    <span className={NAME}>
      <SignMark row={row} />
      <span className="flex min-w-0 flex-col">
        {row.work ? (
          <span className={cn('truncate', MUTED)}>{row.name}</span>
        ) : (
          // the link is stretched over its row, so a hover anywhere on it shows what has no column
          <RichTooltip
            title={row.name}
            disabled={facts.length === 0}
            body={
              <div className="w-64">
                <Facts rows={facts} />
              </div>
            }
          >
            <Link
              to="/products/$name"
              params={{ name: row.key }}
              data-keynav=""
              data-shot-cut="a name is one line; the product's page has it whole"
              className="truncate rounded-sm font-medium focus-ring after:absolute after:inset-0"
            >
              {row.name}
            </Link>
          </RichTooltip>
        )}
        {moving ? <span className={cn('truncate text-xs @wide:hidden', MUTED)}>{moving}</span> : null}
        {sign ? (
          <span aria-hidden className={cn(END, 'truncate text-xs', MUTED)}>
            {sign}
          </span>
        ) : null}
      </span>
    </span>
  )
}

/** The next plan by name; a product he stopped says that instead. */
function Plan({ row }: { row: TableRow }) {
  if (row.stopped) return <span className={cn('truncate', MUTED)}>Stopped by you</span>
  if (row.plan === null) return null
  return (
    <Link
      {...planPage(row.plan.plan)}
      className={cn('relative z-1 min-w-0 truncate rounded-sm leading-6 focus-ring hover:underline', MUTED)}
      data-shot-cut="a plan's name is one line; its page has it whole"
    >
      {row.plan.name}
    </Link>
  )
}

/** A figure that opens what it counts; above the row's own link. */
const OPENS =
  'relative z-1 inline-flex min-h-6 min-w-6 items-center justify-end rounded-sm focus-ring hover:underline pointer-coarse:min-h-10'

/** A product's Work list at these stations. */
const workAt = (row: TableRow, stations: readonly string[]) => ({
  to: '/products/$name/work' as const,
  params: { name: row.key },
  search: { station: stations.join(',') } as never,
})

interface Props {
  rows: readonly TableRow[]
  /** the row the quiet group starts at; -1: no such line */
  split: number
  hours: readonly Hour[]
  most: number
  focus: DayFocus
  /** what stands over the day column: the key of its marks, or the hour pointed at */
  key24: ReactNode
  now: number
  /** the reads that failed, which the hover says */
  unread: PaceUnread
}

type RowProps = { row: TableRow } & Pick<Props, 'hours' | 'most' | 'focus' | 'now' | 'unread'>

/** One count of a row: blank at zero, a link to what it counts, plain for the work repos. */
function Count({ row, n, says, to }: { row: TableRow; n: number | null; says: string; to: object }) {
  if (row.work || !n) return figure(n)
  return (
    <Link {...(to as { to: '/yours' })} className={OPENS}>
      {figure(n)}
      <span className="sr-only">
        {' '}
        {says} {row.name}
      </span>
    </Link>
  )
}

function Row({ row, hours, most, focus, now, unread }: RowProps) {
  const day = <ProductDay row={row} hours={hours} most={most} focus={focus} />
  return (
    <li
      data-testid="products-row"
      data-product={row.name}
      data-thing-row=""
      className={cn(ROW, !row.work && 'hover:bg-accent')}
    >
      <Name row={row} now={now} unread={unread} />
      <span className={DAY} data-column="day">
        {row.work ? (
          day
        ) : (
          // above the row's link so an hour can be pointed at, and a press on it opens the product too
          <Link to="/products/$name" params={{ name: row.key }} tabIndex={-1} className="relative z-1 block">
            {day}
          </Link>
        )}
      </span>
      <span className={cn(FIGURE, MID)} data-column="at-work">
        <Count row={row} n={row.atWork} says="agents at work on" to={workAt(row, AT_WORK_STATIONS)} />
      </span>
      <span className={cn(FIGURE, 'font-medium')} data-column="shipped">
        <Count row={row} n={row.day} says="shipped in 24 hours by" to={listOf({ window: '24h', product: row.name })} />
      </span>
      <span className={cn(FIGURE, MID, MUTED)} data-column="queued">
        <Count row={row} n={row.queued} says="changes queued for" to={workAt(row, ['can_start', 'cannot'])} />
      </span>
      <span className={cn(PLAN, 'flex')} data-column="plan">
        <Plan row={row} />
      </span>
      <span className={cn(FIGURE, MID, MUTED)} data-column="chats">
        <Count
          row={row}
          n={row.chats}
          says="open chats about"
          to={linkOptions({ to: '/chats', search: { show: 'open', product: row.name } })}
        />
      </span>
      <span className={cn(FIGURE, MID, MUTED)} data-column="last-ship">
        {row.lastShipAt !== null && inList(row.lastShipAt, now) ? (
          <Link {...listOf({ window: '30d', product: row.name })} className={OPENS}>
            {sinceWords(row.lastShipAt, now)}
            <span className="sr-only"> last ship of {row.name}</span>
          </Link>
        ) : (
          sinceWords(row.lastShipAt, now)
        )}
      </span>
      <span className="w-10 shrink-0 text-right tabular-nums" data-column="yours">
        <Count
          row={row}
          n={row.his}
          says="matters wait for you in"
          to={linkOptions({ to: '/products/$name', params: { name: row.key } })}
        />
      </span>
    </li>
  )
}

/** The head of the columns; each figure is named to a screen reader by its own link too. */
function Captions({ hours, key24 }: Pick<Props, 'hours' | 'key24'>) {
  const from = hours[0]?.from
  return (
    <div className={cn('flex min-w-0 items-end gap-x-4 pb-1 text-xs', MUTED)}>
      <span className={NAME}>
        <span className="w-3 shrink-0" />
        Product
      </span>
      <span className={cn(DAY, 'flex min-h-5 items-end justify-between gap-2 tabular-nums')}>
        <span className={cn(END, 'tabular-nums')}>
          {from ? format.time(from.getTime(), { hour: '2-digit', minute: '2-digit' }) : ''}
        </span>
        <span className="hidden min-w-0 @wide:block">{key24}</span>
        <span className={END}>now</span>
      </span>
      <span className={cn(FIGURE, MID)}>{STATE_LABELS.atWork}</span>
      <span className={FIGURE}>Shipped</span>
      <span className={cn(FIGURE, MID)}>{STATE_LABELS.queued}</span>
      <span className={PLAN}>Next plan</span>
      <span className={cn(FIGURE, MID)}>Chats</span>
      <span className={cn(FIGURE, MID)}>Last ship</span>
      <span className="w-10 shrink-0 text-right">Yours</span>
    </div>
  )
}

export function ProductsList(props: Props) {
  const { rows, split, hours, key24 } = props
  return (
    <div className="flex min-w-0 flex-col @container" data-testid="products-table" data-shot="products-table">
      {/* a narrow table's day column has no room for the key, so it takes a line of its own */}
      <div className={cn('flex justify-end pb-2 text-xs tabular-nums @wide:hidden', MUTED)}>{key24}</div>
      <Captions hours={hours} key24={key24} />
      <ul className="min-w-0" aria-label="Products">
        {rows.map((row, i) => (
          <ProductsRowGroup
            key={row.key || 'work'}
            first={i === split}
            quiet={split < 0 ? 0 : rows.slice(split).filter((one) => !one.work).length}
            {...props}
            row={row}
          />
        ))}
      </ul>
    </div>
  )
}

function ProductsRowGroup({ first, quiet, row, ...props }: { first: boolean; quiet: number } & RowProps) {
  return (
    <>
      {first ? (
        <li className="flex items-baseline gap-2 border-t border-border pt-2 pb-1 text-sm" data-testid="products-quiet">
          <span className="font-medium">Quiet for a day</span>
          <span className={cn('text-xs tabular-nums', MUTED)}>{quiet}</span>
        </li>
      ) : null}
      <Row row={row} {...props} />
    </>
  )
}
