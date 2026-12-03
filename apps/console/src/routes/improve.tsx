import type {
  FindersModel,
  FrictionModel,
  Kpi,
  KpiKey,
  KpiModel,
  JudgmentsModel,
  SeatsModel,
} from '@software-factory/contract'
import { THRESHOLDS } from '@software-factory/contract'
import { HandPointingIcon, HourglassIcon, type Icon, SealCheckIcon, TimerIcon, WrenchIcon } from '@phosphor-icons/react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { useWindowKeys } from '@/components/shortcuts'
import { Fold, InfoHint, MenuPopover, Section, Sparkline, StatCard } from '@/components/kit'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { SidebarEntry, SidebarSection, useSidebarCollapsed } from '@/components/sidebar'
import { TONE_MARK, TONE_TEXT } from '@/components/kit/tone'
import { buttonVariants } from '@/components/ui/button'
import {
  chartTarget,
  finderIsQuiet,
  finderRow,
  finderWords,
  judgmentsLineWords,
  missWords,
  overTheLine,
  shareWords,
  comparisonWords,
  DEFAULT_WINDOW,
  besideWords,
  drawsHistory,
  formatKpi,
  formatValue,
  frictionRanking,
  groupKpis,
  historyLabels,
  historyValues,
  historyXLabels,
  kpiChange,
  KPI_HINT,
  kpiFooter,
  partWords,
  subWords,
  lineTone,
  seatCells,
  seatLabelOf,
  type FrictionRow,
  MEANING,
  PARTS_ON_CARD,
  partRows,
  targetTally,
  reviewerCells,
  reviewerTripwireWords,
  REVIEWER_LABEL,
  tripwireWords,
  deliveryRows,
  WINDOW_DAYS,
  windowOf,
  windowWords,
} from '@/lib/improve'
import { ImproveSkeleton } from '@/components/skeletons'
import { useScreen, useScreenNote } from '@/lib/screen'
import { useFinders, useFriction, useJudgments, useKpis, useSeats } from '@/lib/queries'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/improve')({
  /** `days` is one of the three windows; a missing or other value is the default and stays out of the URL. */
  validateSearch: (search: Record<string, unknown>): { days?: number } =>
    search.days === undefined ? {} : { days: windowOf(search.days) },
  component: Improve,
})

/** Every card band shares one lattice: 1 column, 2 from `@3xl`, 4 from `@7xl`. */
const LATTICE = 'grid-cols-1 @3xl:grid-cols-2 @7xl:grid-cols-4'

/** A card spans a header, a body and a footer row of the band's grid, so a row shares one height per part; the grid's `gap-4` sits between rows, the card `gap-y-1` between its parts. */
const BAND_CARD = 'row-span-3 grid grid-rows-subgrid gap-y-1 self-stretch'

const KPI_ICON: Record<KpiKey, Icon> = {
  owner_acts: HandPointingIcon,
  errands_reached: HandPointingIcon,
  first_verification_passes: SealCheckIcon,
  fix_follow_72h: WrenchIcon,
  cycle_p50: TimerIcon,
  queue_wait_p90: HourglassIcon,
}

/** A surface card that is not a StatCard: a panel step with the faint card shadow, no border. */
const PANEL = 'rounded-xl bg-card'
const PANEL_SHADOW = { boxShadow: 'var(--basalt-shadow-card)' }

function WindowSwitch({ days }: { days: number }) {
  const collapsed = useSidebarCollapsed()
  return (
    <nav aria-label="Window" className={cn('mb-6 flex gap-2', !collapsed && 'md:hidden')}>
      {WINDOW_DAYS.map((choice) => (
        <Link
          key={choice}
          to="/improve"
          search={{ days: choice }}
          aria-current={choice === days ? 'page' : undefined}
          className={cn(buttonVariants({ variant: choice === days ? 'secondary' : 'outline', size: 'sm' }))}
        >
          {choice} days
        </Link>
      ))}
    </nav>
  )
}

function WindowSection({ days }: { days: number }) {
  return (
    <SidebarSection title="Window">
      {WINDOW_DAYS.map((choice) => (
        <SidebarEntry
          key={choice}
          label={`${choice} days`}
          current={choice === days}
          render={(props) => <Link to="/improve" search={{ days: choice }} {...props} />}
        />
      ))}
    </SidebarSection>
  )
}

function KpiCard({ kpi, model, className }: { kpi: Kpi; model: KpiModel; className?: string }) {
  const change = kpiChange(kpi)
  const known = drawsHistory(kpi)
  return (
    <StatCard
      id={`kpi-${kpi.key}`}
      className={cn(BAND_CARD, className)}
      icon={KPI_ICON[kpi.key]}
      title={kpi.label}
      hint={KPI_HINT[kpi.key]}
      subtitle={comparisonWords(model.days)}
      value={formatKpi(kpi)}
      delta={
        kpi.measured && kpi.value !== null
          ? { value: change.text, direction: change.direction, tone: change.tone }
          : undefined
      }
      sub={subWords(kpi) ?? undefined}
      meaning={MEANING[kpi.key]}
      extra={PARTS_ON_CARD.has(kpi.key) ? <PartsList kpi={kpi} /> : undefined}
      chart={
        known ? (
          <Sparkline
            values={historyValues(kpi)}
            labels={historyLabels(kpi, model.windows)}
            target={chartTarget(kpi.target)}
            tone={lineTone(kpi)}
            name={kpi.label}
            format={(value) => formatValue(kpi.unit, value)}
          />
        ) : kpi.measured ? (
          <NoHistory />
        ) : null
      }
      xLabels={known ? historyXLabels(model.days, model.windows) : undefined}
      footer={kpiFooter(kpi)}
      menu={
        <MenuPopover label={`${kpi.label}: what is counted`} title="What is counted">
          <span className="block">{kpi.definition}</span>
          {kpi.parts.length > 0 ? (
            <ul className="mt-2 list-disc pl-4">
              {partWords(kpi).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          {kpi.beside.length > 0 ? (
            <>
              <span className="mt-2 block font-medium">Read beside it</span>
              <ul className="mt-1 list-disc pl-4">
                {besideWords(kpi).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          ) : null}
        </MenuPopover>
      }
    />
  )
}

/** What a figure is made of: the largest part named, then every part with its share of the parts, largest first. */
function PartsList({ kpi }: { kpi: Kpi }) {
  const rows = partRows(kpi)
  const [largest] = rows
  if (!largest) return null
  return (
    <div className="flex flex-col gap-1.5 text-[length:var(--basalt-text-sm)]">
      <p className="font-medium">
        Mostly {largest.label.toLowerCase()}, {Math.round(largest.share * 100)} % of the parts
      </p>
      <ul aria-label={`${kpi.label}: by part`} className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.key} className="flex flex-col gap-0.5">
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 [overflow-wrap:anywhere]">{row.label}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {row.value}, {Math.round(row.share * 100)} %
              </span>
            </span>
            <Bar share={row.share} />
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A bar of a share of the largest, on the muted track: width is the only encoding. */
function Bar({ share, tone = 'accent' }: { share: number; tone?: keyof typeof TONE_MARK }) {
  return (
    <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-muted">
      <span
        className="block h-full rounded-full"
        style={{ width: `${Math.max(2, Math.round(share * 100))}%`, backgroundColor: TONE_MARK[tone] }}
      />
    </span>
  )
}

const CHART_HEIGHT = 88

/** The chart's place on a measured KPI that has too few windows to draw: a dashed baseline and the reason, no chart role. */
function NoHistory() {
  return (
    <div style={{ height: CHART_HEIGHT }} className="flex flex-col justify-end gap-2">
      <div className="border-t border-dashed border-border" />
      <p className="text-xs text-muted-foreground">Not enough windows yet to draw a line</p>
    </div>
  )
}

function CardGrid({ kpis, model }: { kpis: Kpi[]; model: KpiModel }) {
  return (
    <div className={cn('grid gap-4', LATTICE)}>
      {kpis.map((kpi) => (
        <KpiCard key={kpi.key} kpi={kpi} model={model} />
      ))}
    </div>
  )
}

/** The KPIs of the catalogue in one band, ordered by what needs attention: off target first, then those with no target yet, those on target and those with no figure (each says why). */
function KpiSections({ model }: { model: KpiModel }) {
  const groups = groupKpis(model.kpis)
  const { met, judged } = targetTally(model.kpis)
  return (
    <div data-shot="improve-target">
      <Section title="KPIs" aside={judged > 0 ? `${met} of ${judged} targets met` : 'No target could be judged'}>
        <CardGrid kpis={[...groups.off, ...groups.trend, ...groups.met, ...groups.unmeasured]} model={model} />
      </Section>
    </div>
  )
}

function FrictionRowItem({ row, compared }: { row: FrictionRow; compared: boolean }) {
  return (
    <li className="flex flex-col gap-1 py-2">
      <span className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 [overflow-wrap:anywhere]">{row.label}</span>
        <span className="flex shrink-0 items-baseline gap-4 tabular-nums">
          <span aria-label="Count" className="w-10 text-right font-semibold">
            {row.count}
          </span>
          {compared ? (
            <span aria-label="Change" data-tone={row.tone} className={cn('w-36 text-right', TONE_TEXT[row.tone])}>
              {row.change}
            </span>
          ) : null}
        </span>
      </span>
      <Bar share={row.share} tone={row.tone === 'good' ? 'neutral' : 'accent'} />
    </li>
  )
}

/** The friction kinds ranked by what they counted: the top five in words with their change, the tail folded. */
function FrictionBody({ model }: { model: FrictionModel }) {
  const ranking = frictionRanking(model.counts)
  if (ranking.top.length === 0) {
    return (
      <div className={cn(PANEL, 'p-4')} style={PANEL_SHADOW}>
        <EmptyState
          title="Nothing counted"
          cause="No friction was recorded in this window. Choose a longer window above."
        />
      </div>
    )
  }
  return (
    <div className={cn(PANEL, 'flex flex-col gap-2 p-4 text-sm')} style={PANEL_SHADOW}>
      <p className="flex justify-end gap-4 text-xs text-muted-foreground">
        <span className="w-10 text-right">Count</span>
        {ranking.compared ? (
          <span className="w-36 text-right">Against the {model.days} days before</span>
        ) : (
          <span>Counting began too recently to compare with the {model.days} days before</span>
        )}
      </p>
      <ul aria-label="Friction, most first" className="divide-y">
        {ranking.top.map((row) => (
          <FrictionRowItem key={row.key} row={row} compared={ranking.compared} />
        ))}
      </ul>
      {ranking.tail.length > 0 ? (
        <Fold title="Everything else that counted" count={ranking.tail.length}>
          <ul aria-label="Friction, the rest" className="divide-y">
            {ranking.tail.map((row) => (
              <FrictionRowItem key={row.key} row={row} compared={ranking.compared} />
            ))}
          </ul>
        </Fold>
      ) : null}
      {ranking.quiet > 0 ? (
        <p className="text-xs text-muted-foreground">{ranking.quiet} more kinds counted nothing in the window.</p>
      ) : null}
    </div>
  )
}

function FrictionSection({ model, pending }: { model: FrictionModel | undefined; pending: boolean }) {
  const aside = model
    ? `${model.issues} Issues filed, ${model.closed} closed in the window${model.since ? `. Counted since ${model.since.slice(0, 10)}` : ''}`
    : undefined
  return (
    <div data-shot="improve-friction">
      <Section title="Friction" aside={aside}>
        {model ? (
          <FrictionBody model={model} />
        ) : (
          <p className="text-sm text-muted-foreground">{pending ? 'Loading' : 'No data yet'}</p>
        )}
      </Section>
    </div>
  )
}

/** What became of each judge's answers: counts by outcome, the share that did not stand and the newest that did not. */
function JudgmentsSection({ model }: { model: JudgmentsModel | undefined }) {
  return (
    <div data-shot="improve-judgments">
      <Section title="Judges checked against what happened" aside={model ? judgmentsLineWords(model) : undefined}>
        {model === undefined ? (
          <p className="text-sm text-muted-foreground">Loading</p>
        ) : (
          <PanelTable
            caption="What became of each judge's answers"
            heads={['Judge', 'Answers', 'Decided', 'Stood', 'Too early to say', 'Did not stand', 'Share']}
          >
            {model.judges.flatMap((ledger) => {
              const over = overTheLine(ledger, model)
              return [
                <tr key={ledger.judge} className="border-t" data-judge={ledger.judge}>
                  <th scope="row" className={ROW_HEAD}>
                    {ledger.label}
                  </th>
                  <td className={CELL}>{ledger.answers}</td>
                  <td className={CELL}>{ledger.decided}</td>
                  <td className={CELL}>{ledger.stood}</td>
                  <td className={CELL}>{ledger.unknown}</td>
                  <td className={CELL}>{ledger.didNotStand}</td>
                  <td
                    className={cn(CELL, over && cn('font-medium', TONE_TEXT.bad))}
                    data-tone={over ? 'bad' : 'neutral'}
                  >
                    {shareWords(ledger.share)}
                  </td>
                </tr>,
                ...ledger.newest.map((answer) => (
                  <tr key={`${ledger.judge}/${answer.at}/${answer.subject}`} className="text-muted-foreground">
                    <td colSpan={7} className="px-4 pb-2 pl-8 text-xs">
                      {answer.at.slice(0, 10)} · {missWords(answer)}
                    </td>
                  </tr>
                )),
              ]
            })}
          </PanelTable>
        )}
      </Section>
    </div>
  )
}

/** Every finder with the figure it is judged by, when that figure is read again, what became of the figures and what its Issues cost. */
function FindersTable({ model }: { model: FindersModel | undefined }) {
  return (
    <div data-shot="improve-finders">
      <Section title="Finders">
        {model === undefined ? (
          <p className="text-sm text-muted-foreground">Loading</p>
        ) : (
          <PanelTable
            caption="Finders"
            heads={[
              'Loop · finder',
              'Status',
              'Figure',
              'Read again',
              'Issues',
              'Moved',
              'Flat',
              'Worse',
              'Unmeasured',
              'Cost',
            ]}
            left={[1, 2]}
          >
            {model.finders.map((finder) => {
              const row = finderRow(finder)
              return (
                <tr key={`${finder.loop}/${finder.finder}`} className="border-t" data-finder={finder.finder}>
                  <th scope="row" className={ROW_HEAD}>
                    {finder.loop} · {finder.finder}
                  </th>
                  <td className="px-4 py-2">{row.status}</td>
                  <td className="px-4 py-2 text-muted-foreground">{finder.figure}</td>
                  <td className={CELL}>{row.readAfter}</td>
                  <td className={CELL}>{finder.issues}</td>
                  <td className={CELL}>{row.moved}</td>
                  <td className={CELL}>{finder.flat}</td>
                  <td className={CELL}>{finder.worse}</td>
                  <td className={CELL}>{finder.unmeasured}</td>
                  <td className={CELL}>{row.dollars}</td>
                </tr>
              )
            })}
          </PanelTable>
        )}
      </Section>
    </div>
  )
}

function FindersSection({ model }: { model: FindersModel | undefined }) {
  const quiet = (model?.finders ?? []).filter(finderIsQuiet)
  return (
    <div data-shot="improve-muted">
      <Section title="Muted finders">
        {quiet.length === 0 ? (
          <p className="text-sm text-muted-foreground">{model ? 'No finder is muted.' : 'Loading'}</p>
        ) : (
          <ul aria-label="Muted finders" className={cn(PANEL, 'divide-y px-4 text-sm')} style={PANEL_SHADOW}>
            {quiet.map((c) => (
              <li key={`${c.loop}/${c.finder}`} className="flex flex-col gap-0.5 py-2">
                <span>
                  {c.loop} · {c.finder}{' '}
                  <span className="text-muted-foreground">{c.status === 'muted' ? 'muted' : 'on probation'}</span>
                </span>
                <span className="text-muted-foreground">{finderWords(c)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}

const SEAT_COLUMNS = [
  { key: 'issues', label: 'Issues' },
  { key: 'firstPass', label: 'First verification pass' },
  { key: 'regressions', label: 'Regressions' },
  { key: 'refusals', label: 'Refusals' },
  { key: 'cycle', label: 'Cycle time p50' },
  { key: 'working', label: 'Active time p50' },
  { key: 'cost', label: 'Cost per Issue' },
  { key: 'movedUp', label: 'Moved up' },
] as const

const REVIEWER_COLUMNS = [
  { key: 'seat', label: 'Seat' },
  { key: 'reviews', label: 'Reviews' },
  { key: 'findings', label: 'Findings per review' },
  { key: 'applied', label: 'Applied' },
  { key: 'rounds', label: 'Rounds until clean' },
  { key: 'firstPass', label: 'First verification pass' },
  { key: 'regressions', label: 'Regressed Issues' },
  { key: 'cost', label: 'Cost per review' },
  { key: 'wall', label: 'Wall time p50' },
] as const

/** A panel holding one table: a caption for screen readers, the column heads (the first reads left, the rest right) and the body rows. */
function PanelTable({
  caption,
  heads,
  left = [],
  children,
}: {
  caption: string
  heads: ReactNode[]
  /** the indexes of the heads after the first that read left */
  left?: number[]
  children: ReactNode
}) {
  return (
    <div className={cn(PANEL, 'overflow-x-auto')} style={PANEL_SHADOW}>
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            {heads.map((head, i) => (
              <th
                key={i}
                scope="col"
                className={cn('px-4 py-2 font-medium', i > 0 && !left.includes(i) && 'text-right')}
              >
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

const ROW_HEAD = 'px-4 py-2 text-left font-medium'
const CELL = 'px-4 py-2 text-right tabular-nums'

function ReviewerSection({ model }: { model: SeatsModel }) {
  return (
    <div data-shot="improve-reviewers" className="mt-6">
      <Section title="Reviewers" aside="The two reviewer seats over the reviews recorded in the window">
        <PanelTable
          caption="Reviews recorded in the window, by the seat they ran on"
          heads={['Reviewer', ...REVIEWER_COLUMNS.map((c) => c.label)]}
        >
          {model.reviewers.rows.map((row) => {
            const cells = reviewerCells(row)
            return (
              <tr key={row.seat} className="border-t">
                <th scope="row" className={ROW_HEAD}>
                  {REVIEWER_LABEL[row.seat]}
                </th>
                {REVIEWER_COLUMNS.map((column) => (
                  <td key={column.key} className={CELL}>
                    {cells[column.key]}
                  </td>
                ))}
              </tr>
            )
          })}
        </PanelTable>
        {reviewerTripwireWords(model.reviewers).map((line) => (
          <p key={line} className="mt-2 text-sm text-muted-foreground">
            {line}
          </p>
        ))}
      </Section>
    </div>
  )
}

function SeatSection({ model }: { model: SeatsModel }) {
  const { rows, tripwire, delivery } = model.seats
  return (
    <div data-shot="improve-seats">
      <Section title="By seat" aside="Issues by the seat their first lead ran on">
        <PanelTable
          caption="Issues whose first lead started in the window, by the seat it ran on"
          heads={[
            <span key="seat" className="inline-flex items-center gap-1">
              Seat
              <InfoHint word="light seat" className="-my-1" />
            </span>,
            ...SEAT_COLUMNS.map((c) => c.label),
          ]}
        >
          {rows.map((row) => {
            const cells = seatCells(row)
            return (
              <tr key={`${row.seat}-${row.tier ?? ''}-${row.effort ?? ''}`} className="border-t">
                <th scope="row" className={ROW_HEAD}>
                  {seatLabelOf(row)}
                </th>
                {SEAT_COLUMNS.map((column) => (
                  <td key={column.key} className={CELL}>
                    {cells[column.key]}
                  </td>
                ))}
              </tr>
            )
          })}
        </PanelTable>
        <p className="mt-2 text-sm text-muted-foreground">{tripwireWords(tripwire)}</p>
      </Section>
      <div data-shot="improve-light-delivery" className="mt-6">
        <Section title="What the light seat delivers" aside="Four figures beside the lead row's, over the window">
          <PanelTable
            caption="The light seat's delivery against the lead row's, over the window"
            heads={['Figure', 'Light', 'Lead']}
          >
            {deliveryRows(delivery).map((row) => (
              <tr key={row.key} className="border-t align-top">
                <th scope="row" className={ROW_HEAD}>
                  {row.label}
                  <span className="mt-0.5 block max-w-prose text-xs font-normal text-muted-foreground">
                    {row.definition}
                  </span>
                </th>
                <td className={CELL}>{row.light}</td>
                <td className={CELL}>{row.lead}</td>
              </tr>
            ))}
          </PanelTable>
        </Section>
      </div>
    </div>
  )
}

function Improve() {
  const { days = DEFAULT_WINDOW } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  useWindowKeys(WINDOW_DAYS, days, (next) => void navigate({ search: { days: next } }))
  const kpis = useKpis(days)
  const screen = useScreen(kpis)
  const note = useScreenNote(screen, kpis.error)
  const friction = useFriction(days)
  const finders = useFinders()
  const judgments = useJudgments(THRESHOLDS.judges.windowDays)
  const seats = useSeats(days)

  if (!kpis.data) {
    return (
      <Page fluid>
        <PageHeader title="Improve" loading={screen === 'loading'} note={note} />
        <WindowSwitch days={days} />
        <WindowSection days={days} />
        {screen === 'loading' ? <ImproveSkeleton /> : null}
      </Page>
    )
  }
  const model = kpis.data
  return (
    <Page fluid>
      <PageHeader title="Improve" note={`Last ${model.days} days, ${windowWords(model.window)}`} />
      <WindowSwitch days={days} />
      <WindowSection days={days} />
      <div role="group" aria-label="Key figures" className="@container">
        <div className="grid gap-10">
          <KpiSections model={model} />
          {seats.data ? (
            <>
              <SeatSection model={seats.data} />
              <ReviewerSection model={seats.data} />
            </>
          ) : null}
          <FrictionSection model={friction.data} pending={friction.isPending} />
          <FindersTable model={finders.data} />
          <JudgmentsSection model={judgments.data} />
          <FindersSection model={finders.data} />
        </div>
      </div>
    </Page>
  )
}
