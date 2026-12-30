import { Link, linkOptions } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { vars } from 'basalt-ui'
import { changeMarkVariants } from 'basalt-ui/ui/change-mark'
import { Swatch } from 'basalt-ui/ui/status'
import { type ReactNode } from 'react'
import { LAMP } from '@/components/project/parts'
import { PlanStrip } from '@/components/mark'
import { type DayFocus, type Hour, ProductDay } from '@/components/products/hours'
import { format } from '@/lib/format'
import { planPage } from '@/lib/plan-page'
import { type NextPlan, type TableRow } from '@/lib/products-table'
import { listOf } from '@/lib/shipped'
import { planEnd, planFigures } from '@/lib/talk'
import { NOW_WORDS, type PlanRoadmapModel, STATE_LABELS } from '@software-factory/contract'

/** A plan with more steps than this is one length: a mark a step would wrap into a second line. */
const MARKS_UP_TO = 14
const MUTED = 'text-muted-foreground'
const FIGURE = 'w-16 shrink-0 text-right tabular-nums'
const ROW = 'relative flex min-h-10 min-w-0 items-center gap-x-4 border-t border-border text-sm'
/** Name, then the day, then the figures; a column that is not named here stands from the start. */
const NAME = 'flex w-32 shrink-0 items-center gap-2 @wide:w-40'
const DAY = 'min-w-0 flex-3'
const PLAN = 'products-plan min-w-0 flex-2'
const END = 'products-end'
const MID = 'hidden @wide:block'

const figure = (n: number | null): string => (n === null ? '–' : n === 0 ? '' : format.number(n))

/** When the live change started: the time today, else the day. */
const sinceWords = (at: string | null, now: number): string => {
  if (at === null) return ''
  const then = new Date(at)
  return format.date(then) === format.date(new Date(now))
    ? format.time(then.getTime(), { hour: '2-digit', minute: '2-digit' })
    : format.date(then.getTime(), 'day')
}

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

function Name({ row }: { row: TableRow }) {
  const moving = movingWords(row)
  const sign = signWords(row)
  return (
    <span className={NAME}>
      <SignMark row={row} />
      <span className="flex min-w-0 flex-col">
        {row.work ? (
          <span className={cn('truncate', MUTED)}>{row.name}</span>
        ) : (
          // the link is stretched over its row
          <Link
            to="/products/$name"
            params={{ name: row.key }}
            data-keynav=""
            data-shot-cut="a name is one line; the product's page has it whole"
            className="truncate rounded-sm font-medium focus-ring after:absolute after:inset-0"
          >
            {row.name}
          </Link>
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

/** The next plan: its name and how far it is; the marks where they fit in one line, else one length. */
function Plan({ plan, roadmap }: { plan: NextPlan | null; roadmap: PlanRoadmapModel | undefined }) {
  if (plan === null) return null
  const { built, total } = plan
  return (
    <span className="relative z-1 flex min-w-0 items-center gap-3">
      <Link
        {...planPage(plan.plan)}
        className={cn('min-w-0 flex-1 truncate rounded-sm leading-6 focus-ring hover:underline', MUTED)}
        data-shot-cut="a plan's name is one line; its page has it whole"
      >
        {plan.name}
      </Link>
      {built === null || total === null || total === 0 ? null : (
        <span className={cn(END, 'flex shrink-0 items-center justify-end gap-2 whitespace-nowrap')}>
          {total <= MARKS_UP_TO && roadmap ? (
            <span className="shrink-0">
              <PlanStrip plan={plan.plan} name={plan.name} figures={planFigures(roadmap, plan.plan)} />
            </span>
          ) : (
            <span aria-hidden className="h-2 w-16 bg-muted">
              <span
                className={cn(changeMarkVariants({ state: 'shipped' }), 'block h-2 w-(--built)')}
                style={vars({ '--built': `${(built / total) * 100}%` })}
              />
            </span>
          )}
          <span className="tabular-nums">
            {built}/{total}
          </span>
        </span>
      )}
    </span>
  )
}

interface Props {
  rows: readonly TableRow[]
  /** the row the group without an agent starts at; -1: no such line */
  split: number
  hours: readonly Hour[]
  most: number
  focus: DayFocus
  roadmap: PlanRoadmapModel | undefined
  now: number
  /** the read of what is live failed: a dash, not an empty cell */
  liveUnread: boolean
}

function Row({ row, hours, most, focus, roadmap, now, liveUnread }: { row: TableRow } & Omit<Props, 'rows' | 'split'>) {
  const day = <ProductDay row={row} hours={hours} most={most} focus={focus} />
  const end = row.plan?.proving ? 'being proven' : row.plan?.end ? planEnd(row.plan.end, now) : null
  return (
    <li
      data-testid="products-row"
      data-product={row.name}
      data-thing-row=""
      className={cn(ROW, !row.work && 'hover:bg-accent')}
    >
      <Name row={row} />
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
      <span className={cn(FIGURE, 'font-medium')} data-column="shipped">
        {row.work || !row.day ? (
          figure(row.day)
        ) : (
          <Link
            {...listOf({ window: '24h', product: row.name })}
            className="relative z-1 inline-flex min-h-6 min-w-6 items-center justify-end rounded-sm focus-ring hover:underline"
          >
            {figure(row.day)}
            <span className="sr-only"> shipped in 24 hours by {row.name}</span>
          </Link>
        )}
      </span>
      <span className={cn(FIGURE, MID)} data-column="at-work">
        {figure(row.atWork)}
      </span>
      <span className={cn(FIGURE, MID, MUTED)} data-column="queued">
        {figure(row.queued)}
      </span>
      <span className={cn('w-24 shrink-0 truncate', MID, MUTED)} data-column="lasts">
        {row.lasts}
      </span>
      <span className={PLAN} data-column="plan">
        <Plan plan={row.plan} roadmap={roadmap} />
      </span>
      <span className={cn('w-28 shrink-0 truncate', END, MUTED)} data-column="ends">
        {end}
      </span>
      <span className={cn(FIGURE, MID, MUTED)} data-column="live">
        {liveUnread && !row.work ? '–' : sinceWords(row.liveSince, now)}
      </span>
      <span className={cn(FIGURE, PLAN, 'flex-none', MUTED)} data-column="upkeep">
        {figure(row.upkeep)}
      </span>
      <span className="w-10 shrink-0 text-right tabular-nums" data-column="yours">
        {row.his > 0 ? (
          <Link
            {...linkOptions({ to: '/yours' })}
            className="relative z-1 rounded-sm font-medium focus-ring hover:underline"
          >
            {row.his}
            <span className="sr-only"> wait for you</span>
          </Link>
        ) : null}
      </span>
    </li>
  )
}

/** The head of the columns; each figure is named to a screen reader by its caption too. */
function Captions({ hours, children }: { hours: readonly Hour[]; children: ReactNode }) {
  const from = hours[0]?.from
  return (
    <div className={cn('flex min-w-0 items-end gap-x-4 pb-1 text-xs', MUTED)} aria-hidden>
      <span className={NAME}>
        <span className="w-3 shrink-0" />
        Product
      </span>
      <span className={cn(DAY, 'flex justify-between tabular-nums')}>
        <span>{from ? format.time(from.getTime(), { hour: '2-digit', minute: '2-digit' }) : ''}</span>
        <span>now</span>
      </span>
      <span className={FIGURE}>Shipped</span>
      {children}
    </div>
  )
}

export function ProductsList(props: Props) {
  const { rows, split, hours } = props
  return (
    <div className="flex min-w-0 flex-col @container" data-testid="products-table" data-shot="products-table">
      <Captions hours={hours}>
        <span className={cn(FIGURE, MID)}>{STATE_LABELS.atWork}</span>
        <span className={cn(FIGURE, MID)}>{STATE_LABELS.queued}</span>
        <span className={cn('w-24 shrink-0', MID)}>Lasts</span>
        <span className={PLAN}>Next plan</span>
        <span className={cn('w-28 shrink-0', END)}>Ends</span>
        <span className={cn(FIGURE, MID)}>Live since</span>
        <span className={cn(FIGURE, PLAN, 'flex-none')}>Upkeep</span>
        <span className="w-10 shrink-0 text-right">Yours</span>
      </Captions>
      <ul className="min-w-0" aria-label="Products">
        {rows.map((row, i) => (
          <ProductsRowGroup key={row.key || 'work'} first={i === split} row={row} {...props} />
        ))}
      </ul>
    </div>
  )
}

function ProductsRowGroup({ first, row, ...props }: { first: boolean; row: TableRow } & Omit<Props, 'rows' | 'split'>) {
  return (
    <>
      {first ? (
        <li className={cn('border-t border-border pt-4 pb-1 text-xs', MUTED)} data-testid="products-quiet">
          No agent {NOW_WORDS.atWork.word}
        </li>
      ) : null}
      <Row row={row} {...props} />
    </>
  )
}
