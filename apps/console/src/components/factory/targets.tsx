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
import type { ReactNode } from 'react'
import { useWindowKeys } from '@/components/shortcuts'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { Fold, InfoHint, Section, StatCard } from '@/components/kit'
import { EmptyState } from '@/components/page'
import { TONE_TEXT } from '@/components/kit/tone'
import {
  finderIsQuiet,
  finderRow,
  finderWords,
  judgmentsLineWords,
  missWords,
  overTheLine,
  shareWords,
  countedSentence,
  besideWords,
  formatKpi,
  frictionRanking,
  groupKpis,
  kpiChange,
  KPI_HINT,
  kpiFooter,
  partWords,
  subWords,
  seatCells,
  seatLabelOf,
  type FrictionRow,
  MEANING,
  targetStatus,
  targetTally,
  reviewerCells,
  reviewerTripwireWords,
  REVIEWER_LABEL,
  tripwireWords,
  deliveryRows,
  WINDOW_DAYS,
  type WindowDays,
  windowWords,
} from '@/lib/improve'
import { LANGUAGE } from '@/lib/language.gen'
import { daysOf, factoryFilters, windowOfDays } from '@/lib/filters'
import { ImproveSkeleton } from '@/components/skeletons'
import { useFinders, useFriction, useJudgments, useKpis, useSeats } from '@/queries/figures'
import { cn } from 'basalt-ui/core/cn'
import { CardGrid, Section as PageSection } from 'basalt-ui/page'
import { Card } from 'basalt-ui/ui/card'
import { Meter } from 'basalt-ui/ui/meter'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Table, TableBody, TableHead, TableHeader, TableRow } from 'basalt-ui/ui/table'

const ROW_HEAD = 'px-4 py-2 text-left font-medium'
const CELL = 'px-4 py-2 text-right tabular-nums'

const KPI_ICON: Record<KpiKey, Icon> = {
  owner_acts: HandPointingIcon,
  errands_reached: HandPointingIcon,
  first_verification_passes: SealCheckIcon,
  fix_follow_72h: WrenchIcon,
  cycle_p50: TimerIcon,
  queue_wait_p90: HourglassIcon,
}

/** Every word behind a KPI card's figure, for its ⓘ: what it means, what is counted, its parts and what to read beside it. */
const aboutKpi = (kpi: Kpi, standing: string | null): string =>
  [
    MEANING[kpi.key],
    standing ?? '',
    `Counted: ${kpi.definition}`,
    countedSentence(kpi) ? `In this window: ${countedSentence(kpi)}.` : '',
    kpi.parts.length > 0 ? `Parts: ${partWords(kpi).join('; ')}.` : '',
    kpi.beside.length > 0 ? `Read beside it: ${besideWords(kpi).join('; ')}.` : '',
    countedAbout(kpi),
  ]
    .filter(Boolean)
    .join(' ')

/** What the card counted, in the ⓘ since the footer keeps the target alone: the sample, and the word it is counted in where there is one. */
function countedAbout(kpi: Kpi): string {
  const [, counted] = kpiFooter(kpi)
  const hint = counted.hint === undefined ? '' : ` ${LANGUAGE[counted.hint]}`
  return `${counted.label}: ${counted.value ?? '–'}.${hint}`
}

function KpiCard({ kpi, className }: { kpi: Kpi; className?: string }) {
  const change = kpiChange(kpi)
  // a card with no figure or one that meets its target says so in its ⓘ; the line under the figure is for a miss
  const standing = subWords(kpi)
  const quiet = !kpi.measured || kpi.value === null || standing === null || targetStatus(kpi) === 'met'
  return (
    <StatCard
      id={`kpi-${kpi.key}`}
      // a band's cards share one height
      className={cn('self-stretch', className)}
      icon={KPI_ICON[kpi.key]}
      title={kpi.label}
      hint={KPI_HINT[kpi.key]}
      // the window is said once, beside the section's heading
      subtitle=""
      value={formatKpi(kpi)}
      delta={kpi.measured && kpi.value !== null ? { value: change.text, tone: change.tone } : undefined}
      {...(quiet ? {} : { sub: standing })}
      about={aboutKpi(kpi, quiet ? standing : null)}
      footer={[kpiFooter(kpi)[0]]}
    />
  )
}

/** A bar of a share of the largest, on the muted track: width is the only encoding. */
function Bar({ share, tone = 'accent' }: { share: number; tone?: 'neutral' | 'accent' }) {
  return <Meter bare sentence="Share of the largest" value={Math.round(share * 100)} max={100} tone={tone} />
}

function KpiGrid({ kpis }: { kpis: Kpi[] }) {
  return (
    <CardGrid min="regular">
      {kpis.map((kpi) => (
        <KpiCard key={kpi.key} kpi={kpi} />
      ))}
    </CardGrid>
  )
}

function FrictionRowItem({ row, compared }: { row: FrictionRow; compared: boolean }) {
  return (
    <li className="flex flex-col gap-1 py-2">
      <span className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 break-words">{row.label}</span>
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

/** The friction kinds ranked by what they counted: the top two in words with their change, the tail folded. */
function FrictionBody({ model }: { model: FrictionModel }) {
  const ranking = frictionRanking(model.counts)
  if (ranking.top.length === 0) {
    return (
      <Card>
        <div className="p-4">
          <EmptyState
            title="Nothing counted"
            cause="No friction was recorded in this window. Choose a longer window under Targets."
          />
        </div>
      </Card>
    )
  }
  return (
    <Card>
      <div className="flex flex-col gap-2 p-4 text-sm">
        {ranking.compared ? (
          <p className="flex justify-end gap-4 text-xs text-muted-foreground">
            <span className="w-10 text-right">Count</span>
            <span className="w-36 text-right">Against the {model.days} days before</span>
          </p>
        ) : null}
        <ul aria-label="Friction, most first" className="flex flex-col gap-2">
          {ranking.top.map((row) => (
            <FrictionRowItem key={row.key} row={row} compared={ranking.compared} />
          ))}
        </ul>
        {ranking.tail.length > 0 ? (
          <Fold title="Everything else that counted" count={ranking.tail.length}>
            <ul aria-label="Friction, the rest" className="flex flex-col gap-2">
              {ranking.tail.map((row) => (
                <FrictionRowItem key={row.key} row={row} compared={ranking.compared} />
              ))}
            </ul>
          </Fold>
        ) : null}
      </div>
    </Card>
  )
}

/** What the Friction heading's ⓘ says of the counting: how many Issues were filed and closed, since when, and what could not be compared or counted. */
function frictionAbout(model: FrictionModel): string {
  const ranking = frictionRanking(model.counts)
  return [
    `${model.issues} Issues filed, ${model.closed} closed in the window${model.since ? `. Counted since ${model.since.slice(0, 10)}` : ''}.`,
    ranking.top.length > 0 && !ranking.compared
      ? `Counting began too recently to compare with the ${model.days} days before.`
      : '',
    ranking.quiet > 0 ? `${ranking.quiet} more kinds counted nothing in the window.` : '',
  ]
    .filter(Boolean)
    .join(' ')
}

function FrictionSection({ model, pending }: { model: FrictionModel | undefined; pending: boolean }) {
  return (
    <div data-shot="improve-friction">
      <PageSection title="Friction" {...(model ? { info: frictionAbout(model) } : {})}>
        {model ? (
          <FrictionBody model={model} />
        ) : (
          <p className="text-sm text-muted-foreground">{pending ? 'Loading' : 'No data yet'}</p>
        )}
      </PageSection>
    </div>
  )
}

/** What became of each judge's answers: counts by outcome, the share that did not stand and the newest that did not. */
function JudgmentsSection({ model }: { model: JudgmentsModel | undefined }) {
  return (
    <div>
      <Section
        level={3}
        title="Judges checked against what happened"
        aside={model ? judgmentsLineWords(model) : undefined}
      >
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
    <div>
      <Section level={3} title="Finders">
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
    <div>
      <Section level={3} title="Muted finders">
        {quiet.length === 0 ? (
          <p className="text-sm text-muted-foreground">{model ? 'No finder is muted.' : 'Loading'}</p>
        ) : (
          <Card>
            <ul aria-label="Muted finders" className="flex flex-col gap-2 px-4 text-sm">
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
          </Card>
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

/** A panel holding one table: its name for screen readers, the column heads (the first reads left, the rest right) and the body rows. */
function PanelTable({
  caption,
  heads,
  left = [],
  wrap = false,
  children,
}: {
  caption: string
  heads: ReactNode[]
  /** the indexes of the heads after the first that read left */
  left?: number[]
  /** a table of sentences wraps to its width; the others keep their columns and scroll sideways */
  wrap?: boolean
  children: ReactNode
}) {
  const table = (
    <Table aria-label={caption}>
      <TableHeader>
        <TableRow>
          {heads.map((head, i) => (
            <TableHead key={i} scope="col" numeric={i > 0 && !left.includes(i)}>
              {head}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>{children}</TableBody>
    </Table>
  )
  return <Card>{wrap ? table : <ScrollArea orientation="horizontal">{table}</ScrollArea>}</Card>
}

function ReviewerSection({ model }: { model: SeatsModel }) {
  return (
    <div>
      <Section level={3} title="Reviewers" aside="The two reviewer seats over the reviews recorded in the window">
        <div className="grid gap-2">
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
            <p key={line} className="text-sm text-muted-foreground">
              {line}
            </p>
          ))}
        </div>
      </Section>
    </div>
  )
}

function SeatSection({ model }: { model: SeatsModel }) {
  const { rows, tripwire, delivery } = model.seats
  return (
    <div className="grid gap-6">
      <Section level={3} title="By seat" aside="Issues by the seat their first lead ran on">
        <div className="grid gap-2">
          <PanelTable
            caption="Issues whose first lead started in the window, by the seat it ran on"
            heads={[
              <span key="seat" className="inline-flex items-center gap-1">
                Seat
                <InfoHint word="light seat" />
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
          <p className="text-sm text-muted-foreground">{tripwireWords(tripwire)}</p>
        </div>
      </Section>
      <div>
        <Section
          level={3}
          title="What the light seat delivers"
          aside="Four figures beside the lead row's, over the window"
        >
          <PanelTable
            caption="The light seat's delivery against the lead row's, over the window"
            heads={['Figure', 'Light', 'Lead']}
            wrap
          >
            {deliveryRows(delivery).map((row) => (
              <tr key={row.key} className="border-t align-top">
                <th scope="row" className={ROW_HEAD}>
                  <span className="grid gap-0.5">
                    {row.label}
                    <span className="max-w-prose text-xs font-normal text-muted-foreground">{row.definition}</span>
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

/** The KPIs of the catalogue in one band, ordered by what needs attention: off target first, then those with no target yet, those on target and those with no figure (each says why). */
function KpiBand({ model }: { model: KpiModel }) {
  const groups = groupKpis(model.kpis)
  return (
    <div data-shot="factory-kpis">
      <KpiGrid kpis={[...groups.off, ...groups.trend, ...groups.met, ...groups.unmeasured]} />
    </div>
  )
}

/** The window of the page's targets and friction: one choice, kept in the address. */
function useDays() {
  const [window, setWindow] = useControl(factoryFilters.field.days)
  const days = daysOf(window)
  return { days, setDays: (next: WindowDays) => setWindow(windowOfDays(next)) }
}

/**
 * The six KPIs against their targets in one band, with the window's choice and "N of M targets met" beside the heading,
 * and under them, closed, what the seats, the reviewers, the finders and the judges did in the window.
 */
export function TargetsSection() {
  const { days, setDays } = useDays()
  useWindowKeys(WINDOW_DAYS, days, setDays)
  const kpis = useKpis(days)
  const seats = useSeats(days)
  const finders = useFinders()
  const judgments = useJudgments(THRESHOLDS.judges.windowDays)
  const model = kpis.data
  const { met, judged } = model ? targetTally(model.kpis) : { met: 0, judged: 0 }
  const summary = model ? (judged > 0 ? `${met} of ${judged} targets met` : 'No target could be judged') : undefined
  return (
    <PageSection
      title="Targets"
      {...(summary === undefined ? {} : { summary })}
      {...(model ? { info: `Last ${model.days} days, ${windowWords(model.window)}` } : {})}
      controls={filterSlot([spec(factoryFilters.field.days, 'Window', { as: 'segmented' })])}
    >
      <div className="grid min-w-0 gap-6 @container">
        {model ? (
          <fieldset aria-label="Key figures" className="min-w-0">
            <KpiBand model={model} />
          </fieldset>
        ) : kpis.isError ? (
          <EmptyState title="Targets could not be read" cause="The server did not answer the key figures." />
        ) : (
          <ImproveSkeleton />
        )}
        {model ? (
          <Fold title="Seats, reviewers, finders and judges">
            <div className="grid gap-8">
              {seats.data ? (
                <>
                  <SeatSection model={seats.data} />
                  <ReviewerSection model={seats.data} />
                </>
              ) : null}
              <FindersTable model={finders.data} />
              <JudgmentsSection model={judgments.data} />
              <FindersSection model={finders.data} />
            </div>
          </Fold>
        ) : null}
      </div>
    </PageSection>
  )
}

/** What cost the factory its time in the window, most first: the friction kinds with their change. */
export function FrictionPanel() {
  const { days } = useDays()
  const friction = useFriction(days)
  return <FrictionSection model={friction.data} pending={friction.isPending} />
}
