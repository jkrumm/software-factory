import type { AccountsView } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { useControl } from 'basalt-ui'
import { ShortOrder } from './short-order.tsx'
import { cn, vars } from 'basalt-ui/core/cn'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import type { ReactNode } from 'react'
import { TONE_TEXT, type Tone } from '@/components/kit/tone'
import { Part } from '@/components/overview/part'
import { machineNotes, modeLabel } from '@/lib/accounts'
import { loginWarning } from '@/lib/capacity'
import { subscriptionFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { resetWords } from '@/lib/strip'
import {
  doneWithoutYou,
  answer,
  offerLines,
  type SubscriptionRow,
  subscriptionRows,
  type Word,
} from '@/lib/subscriptions'
import { useQuotaReading } from '@/queries/now'
import { RowSteer } from './steer'

const QUIET = 'text-sm text-muted-foreground'
const TONES: Record<Word, Tone> = {
  fine: 'good',
  unused: 'neutral',
  full: 'neutral',
  short: 'warn',
  none: 'neutral',
  paused: 'warn',
  open: 'neutral',
}

/** The week of one account: used solid, the forecast at its reset outlined, a tick where even use would stand. */
function WeekBar({ row }: { row: SubscriptionRow }) {
  if (row.used === null) return <div aria-hidden className="h-2 rounded-full bg-muted" />
  const dead = row.word === 'none'
  return (
    <div
      data-bar
      className="relative h-2 rounded-full bg-muted"
      style={vars({ '--used': `${row.used}%`, '--ahead': `${row.ahead ?? 0}%`, '--even': `${row.even ?? 0}%` })}
    >
      <span className="sr-only">
        {[
          row.ahead === null ? null : `${row.ahead} % at the reset`,
          row.even === null ? null : `even use stands at ${row.even} %`,
        ]
          .filter((part) => part !== null)
          .join(', ')}
      </span>
      {row.ahead === null ? null : (
        <span className="absolute inset-y-0 left-0 w-(--ahead) rounded-full border border-muted-foreground" />
      )}
      <span
        className={cn(
          'absolute inset-y-0 left-0 w-(--used) rounded-full',
          dead ? 'bg-muted-foreground' : 'bg-foreground',
        )}
      />
      {row.even === null ? null : <span className="absolute -inset-y-1 left-(--even) w-0.5 bg-primary" />}
    </div>
  )
}

/** What the outline and the tick of a week bar are, for a reader with no pointer to ask them; only what some bar draws. */
function WeekBarKey({ rows }: { rows: readonly SubscriptionRow[] }) {
  const outline = rows.some((row) => row.ahead !== null)
  const tick = rows.some((row) => row.even !== null)
  if (!outline && !tick) return null
  return (
    <ul aria-label="Week bar" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {outline ? (
        <li className="flex items-center gap-2">
          <span aria-hidden className="h-2 w-4 rounded-full border border-muted-foreground" />
          Expected at the reset
        </li>
      ) : null}
      {tick ? (
        <li className="flex items-center gap-2">
          <span aria-hidden className="h-4 w-0.5 bg-primary" />
          Even use by now
        </li>
      ) : null}
    </ul>
  )
}

function AccountLine({
  view,
  row,
  now,
  old,
  open,
}: {
  view: AccountsView
  row: SubscriptionRow
  now: Date
  old: boolean
  open: (id: string) => void
}) {
  const note = [
    row.plan.charAt(0).toUpperCase() + row.plan.slice(1),
    row.account.mode.kind === 'normal' ? null : modeLabel(row.account.mode),
    row.account.leads.length === 0 ? null : `${row.account.leads.length} running`,
    loginWarning(view, row.id, now),
  ].filter((part) => part !== null)
  return (
    <DividedItem className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 @regular:grid-cols-[minmax(0,3fr)_minmax(0,5fr)_minmax(0,2fr)_minmax(0,5fr)_minmax(0,2fr)]">
      <div data-account={row.id} data-word={row.word} className="order-1 flex min-w-0 flex-wrap items-center">
        <Button type="button" variant="ghost" size="sm" data-keynav data-basalt-hit="" onClick={() => open(row.id)}>
          <span className="font-semibold">{row.id}</span>
        </Button>
        <span className={cn('px-1', QUIET)}>{note.join(' · ')}</span>
      </div>
      <div className="order-3 col-span-2 min-w-0 px-3 @regular:order-2 @regular:col-span-1">
        <WeekBar row={row} />
      </div>
      <span
        className={cn(
          'order-2 text-right whitespace-nowrap text-md font-semibold tabular-nums @regular:order-3',
          row.word === 'none' && 'text-muted-foreground',
        )}
      >
        {row.used === null ? '–' : `${row.used} %`}
        {row.used === null ? null : <span className={cn('pl-1 font-normal', QUIET)}>used</span>}
      </span>
      <div className="order-4 grid min-w-0 gap-0.5 px-3">
        <span className={cn('text-sm', TONE_TEXT[TONES[row.word]])}>{row.words}</span>
        <span className={QUIET}>
          {row.readAt !== null
            ? `read ${resetWords(row.readAt, now, 'short', true)}`
            : row.reset === null
              ? 'no reset'
              : `resets ${resetWords(row.reset, now, 'short', true)}`}
        </span>
      </div>
      <div className="order-5 justify-self-end">
        {old ? null : (
          <span data-act>
            <RowSteer account={row.account} />
          </span>
        )}
      </div>
    </DividedItem>
  )
}

/**
 * The chart, the accounts soonest reset first, then the offers that run and what ends by itself, which stand beside them
 * where the page is wide. A row opens its account beside the page; an `old` reading offers no Fill first, which rests on
 * its figures.
 */
export function Accounts({ view, now, old, chart }: { view: AccountsView; now: Date; old: boolean; chart: ReactNode }) {
  const [, setOpen] = useControl(subscriptionFilters.field.account)
  const quota = useQuotaReading()
  const rows = subscriptionRows(view, now)
  const offers = offerLines(view.offers ?? [])
  const done = doneWithoutYou(view, now)
  const notes = machineNotes(view, now)
  const off = view.accounts.filter((a) => !a.enabled)
  return (
    <div className="subscriptions-columns grid min-w-0 items-start gap-6">
      <div className="grid min-w-0 gap-4 @container">
        {chart}
        {notes.length === 0 ? null : (
          <ul aria-label="Machines" className="grid gap-1 text-sm">
            {notes.map((note) => (
              <li key={note.key} className={note.tone === 'neutral' ? 'text-muted-foreground' : TONE_TEXT[note.tone]}>
                {note.words}
              </li>
            ))}
          </ul>
        )}
        {rows.length === 0 ? (
          <p className={QUIET}>No account is in service. Add one with claude-account add, then verify it.</p>
        ) : (
          <DividedList label="Accounts">
            {rows.map((row) => (
              <AccountLine key={row.id} view={view} row={row} now={now} old={old} open={(id) => setOpen(id)} />
            ))}
          </DividedList>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
            <span className="text-muted-foreground">Quota used at reset</span>
            <Part name="quota" reading={quota} height={20} className="flex items-baseline gap-2">
              {(words) => <span>{words}</span>}
            </Part>
          </div>
          <WeekBarKey rows={rows} />
        </div>
        {off.length === 0 ? null : <p className={QUIET}>Not in service: {off.map((a) => a.id).join(', ')}</p>}
      </div>
      <div className="grid min-w-0 gap-6">
        {view.short_order ? <ShortOrder short={view.short_order} old={old} /> : null}
        {offers.length === 0 ? null : (
          <Section title="Offers that run">
            <ul aria-label="Offers" className="grid gap-1 text-sm">
              {offers.map((offer) => (
                <li key={offer.key}>{offer.words}</li>
              ))}
            </ul>
          </Section>
        )}
        <Section title="Done without you">
          {done.length === 0 ? (
            <p className={QUIET}>Nothing is set that ends by itself.</p>
          ) : (
            <ul aria-label="Done without you" className="grid gap-1 text-sm">
              {done.map((line) => (
                <li key={line.key} className="flex flex-wrap items-baseline gap-x-3">
                  <span className="min-w-0">{line.words}</span>
                  <span className="text-muted-foreground">{line.ends}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  )
}

/** The Figures page's part of it: the answer in a sentence, which opens the page. */
export function SubscriptionsLink({ query, now }: { query: UseQueryResult<AccountsView>; now: Date }) {
  return (
    <Section title="Subscriptions">
      <p>
        <Link to="/subscriptions" className="underline underline-offset-4">
          {query.data ? answer(query.data, now).head : format.number(Number.NaN)}
        </Link>
      </p>
    </Section>
  )
}
