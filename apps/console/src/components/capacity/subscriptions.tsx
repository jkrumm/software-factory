import type { AccountsView } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { ShortOrder } from './short-order.tsx'
import { EmptyState, DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import type { ReactNode } from 'react'
import { TONE_TEXT, type Tone } from '@/components/kit/tone'
import { Part } from '@/components/overview/part'
import { machineNotes, modeLabel } from '@/lib/accounts'
import { loginWarning } from '@/lib/capacity'
import { subscriptionFilters } from '@/lib/filters'
import { resetWords } from '@/lib/strip'
import {
  type AllRow,
  allRow,
  doneWithoutYou,
  lineName,
  offerLines,
  sizeWords,
  type SubscriptionRow,
  subscriptionRows,
  type Word,
} from '@/lib/subscriptions'
import { useQuotaReading } from '@/queries/now'
import { RowSteer } from './steer'
import { ControlHome } from 'basalt-ui/controls'
import { Checkbox } from 'basalt-ui/ui/checkbox'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from 'basalt-ui/ui/context-menu'
import { MenuItem } from 'basalt-ui/ui/menu'
import { cn, vars } from 'basalt-ui/core/cn'
import { lineInk } from '@/components/kit/line-color'
import { ALL, onlyPick, shownLines, toggledLine } from '@/lib/account-lines'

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

/** One grid for every row of the legend: box and name, what it is, the figure, its words, the act. */
const LINE =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 @regular:grid-cols-[minmax(0,4fr)_minmax(0,4fr)_minmax(0,2fr)_minmax(0,7fr)_minmax(0,2fr)]'

/** A legend row's box, name and menu. The box is in its line's colour; a right click offers that line alone. */
function Legend({
  id,
  ids,
  shown,
  pick,
  children,
}: {
  id: string
  ids: readonly string[]
  shown: readonly string[]
  pick: (lines: string[]) => void
  children: ReactNode
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger className="order-1 flex min-w-0 flex-wrap items-center">
        <span
          className="flex items-center justify-center px-1 pointer-coarse:size-11"
          style={vars({ '--basalt-brand-fill': lineInk(id, ids), '--basalt-on-brand': 'var(--basalt-canvas)' })}
        >
          <ControlHome home="cell">
            <Checkbox
              aria-label={`Draw ${lineName(id)}`}
              checked={shown.includes(id)}
              onCheckedChange={() => pick(toggledLine(shown, id))}
            />
          </ControlHome>
        </span>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <MenuItem onClick={() => pick(onlyPick([id]))} closeOnClick>
          Only this one
        </MenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function Used({ used, muted }: { used: number | null; muted?: boolean }) {
  return (
    <span
      className={cn(
        'order-2 text-right whitespace-nowrap text-md font-semibold tabular-nums @regular:order-3',
        muted && 'text-muted-foreground',
      )}
    >
      {used === null ? '–' : `${used} %`}
      {used === null ? null : <span className={cn('pl-1 font-normal', QUIET)}>used</span>}
    </span>
  )
}

function AccountLine({
  view,
  row,
  now,
  old,
  open,
  legend,
}: {
  view: AccountsView
  row: SubscriptionRow
  now: Date
  old: boolean
  open: (id: string) => void
  legend: LegendProps
}) {
  const note = [
    row.plan.charAt(0).toUpperCase() + row.plan.slice(1),
    row.account.mode.kind === 'normal' ? null : modeLabel(row.account.mode),
    row.account.leads.length === 0 ? null : `${row.account.leads.length} running`,
    loginWarning(view, row.id, now),
  ].filter((part) => part !== null)
  const size = sizeWords(row.units)
  const time =
    row.readAt !== null
      ? `read ${resetWords(row.readAt, now, 'short', true)}`
      : row.reset === null
        ? 'no reset'
        : `resets ${resetWords(row.reset, now, 'short', true)}`
  return (
    <DividedItem>
      <div data-account={row.id} data-word={row.word} className={LINE}>
        <Legend id={row.id} {...legend}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="pointer-coarse:min-w-11"
            data-keynav
            data-basalt-hit=""
            onClick={() => open(row.id)}
          >
            <span className="font-semibold">{row.id}</span>
            {size ? <span className="text-muted-foreground">{size}</span> : null}
          </Button>
        </Legend>
        <span
          className={cn(
            'order-3 min-w-0 px-7 pointer-coarse:px-11 @regular:order-2 @regular:px-0 @regular:pointer-coarse:px-0',
            QUIET,
          )}
        >
          {note.join(' · ')}
        </span>
        <Used used={row.used} muted={row.word === 'none'} />
        <span
          className={cn(
            'order-4 col-span-2 min-w-0 px-7 pointer-coarse:px-11 @regular:col-span-1 @regular:px-0 @regular:pointer-coarse:px-0',
            QUIET,
          )}
        >
          <span className={TONE_TEXT[TONES[row.word]]}>{row.words}</span>, {time}
        </span>
        <div className="order-5 col-start-2 justify-self-end @regular:col-start-auto">
          {old ? null : (
            <span data-act>
              <RowSteer account={row.account} />
            </span>
          )}
        </div>
      </div>
    </DividedItem>
  )
}

type LegendProps = Omit<Parameters<typeof Legend>[0], 'id' | 'children'>

function AllLine({ row, legend }: { row: AllRow; legend: LegendProps }) {
  return (
    <DividedItem>
      <div data-line={ALL} className={LINE}>
        <Legend id={ALL} {...legend}>
          <span className="px-3 text-sm font-semibold">{lineName(ALL)}</span>
        </Legend>
        <span
          className={cn(
            'order-3 min-w-0 px-7 pointer-coarse:px-11 @regular:order-2 @regular:px-0 @regular:pointer-coarse:px-0',
            QUIET,
          )}
        >
          {row.of}
        </span>
        <Used used={row.used} />
        <span
          className={cn(
            'order-4 col-span-2 min-w-0 px-7 pointer-coarse:px-11 @regular:col-span-1 @regular:px-0 @regular:pointer-coarse:px-0',
            QUIET,
          )}
        >
          {row.words}
        </span>
      </div>
    </DividedItem>
  )
}

/**
 * The chart, the accounts soonest reset first, then the offers that run and what ends by itself, which stand beside them
 * where the page is wide. A row opens its account beside the page; an `old` reading offers no Fill first, which rests on
 * its figures.
 */
export function Accounts({
  view,
  now,
  old,
  chart,
}: {
  view: AccountsView
  now: Date
  old: boolean
  chart: (shown: readonly string[], figures: Readonly<Record<string, number | null>>) => ReactNode
}) {
  const [, setOpen] = useControl(subscriptionFilters.field.account)
  const [picked, pick] = useControl(subscriptionFilters.field.lines)
  const quota = useQuotaReading()
  const rows = subscriptionRows(view, now)
  const all = allRow(view, now)
  const ids = view.accounts.map((a) => a.id)
  const shown = shownLines(
    picked,
    rows.map((row) => row.id),
  )
  const figures = Object.fromEntries([[ALL, all.used], ...rows.map((row) => [row.id, row.used] as const)])
  const legend = { ids, shown, pick }
  const offers = offerLines(view.offers ?? [])
  const done = doneWithoutYou(view, now)
  const notes = machineNotes(view, now)
  const off = view.accounts.filter((a) => !a.enabled)
  return (
    <div className="subscriptions-columns grid min-w-0 items-start gap-6">
      <div className="grid min-w-0 gap-4 @container">
        {chart(shown, figures)}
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
          <EmptyState tier="line" cause="No account is in service. Add one with claude-account add, then verify it." />
        ) : (
          <DividedList label="Accounts">
            <AllLine row={all} legend={legend} />
            {rows.map((row) => (
              <AccountLine
                key={row.id}
                view={view}
                row={row}
                now={now}
                old={old}
                open={(id) => setOpen(id)}
                legend={legend}
              />
            ))}
          </DividedList>
        )}
        <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
          <span className="text-muted-foreground">Quota used at reset</span>
          <Part name="quota" reading={quota} height={20} className="flex items-baseline gap-2">
            {(words) => <span>{words}</span>}
          </Part>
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
            <EmptyState tier="line" cause="Nothing is set that ends by itself." />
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
