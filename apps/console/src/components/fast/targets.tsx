import type { FrictionModel, Kpi, KpiKey, KpiModel } from '@software-factory/contract'
import { dayWords } from '@software-factory/contract'
import { HandPointingIcon, HourglassIcon, type Icon, SealCheckIcon, TimerIcon, WrenchIcon } from '@phosphor-icons/react'
import { useControl } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { CardGrid, Section as PageSection } from 'basalt-ui/page'
import { Card } from 'basalt-ui/ui/card'
import { Meter } from 'basalt-ui/ui/meter'
import { FilterSet, filter } from 'basalt-ui/controls'
import { Fold, StatCard } from '@/components/kit'
import { TONE_TEXT } from '@/components/kit/tone'
import { EmptyState } from '@/components/page'
import { useWindowKeys } from '@/components/shortcuts'
import { ImproveSkeleton } from '@/components/skeletons'
import { daysOf, fastFilters, windowOfDays } from '@/lib/filters'
import {
  besideWords,
  countedSentence,
  formatKpi,
  frictionRanking,
  type FrictionRow,
  groupKpis,
  KPI_HINT,
  kpiChange,
  kpiFooter,
  MEANING,
  partWords,
  subWords,
  targetStatus,
  targetTally,
  WINDOW_DAYS,
  type WindowDays,
} from '@/lib/improve'
import { LANGUAGE } from '@/lib/language.gen'
import { useFriction, useKpis } from '@/queries/figures'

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
    `${model.issues} Issues filed, ${model.closed} closed in the window${model.since ? `. Counted since ${dayWords(model.since)}` : ''}.`,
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

/** The KPIs of the catalogue in one band, ordered by what needs attention: off target first, then those with no target yet, those on target and those with no figure (each says why). */
function KpiBand({ model }: { model: KpiModel }) {
  const groups = groupKpis(model.kpis)
  return (
    <div data-shot="factory-kpis">
      <KpiGrid kpis={[...groups.off, ...groups.trend, ...groups.met, ...groups.unmeasured]} />
    </div>
  )
}

/** The window of the targets and the friction: one choice, kept in the address. */
function useDays() {
  const [window, setWindow] = useControl(fastFilters.field.days)
  const days = daysOf(window)
  return { days, setDays: (next: WindowDays) => setWindow(windowOfDays(next)) }
}

/** The fold's own line: "7 days: 3 of 6 missed". */
export function useTargetsSummary(): string {
  const { days } = useDays()
  const model = useKpis(days).data
  if (!model) return `${days} days`
  const { met, judged } = targetTally(model.kpis)
  return judged > 0 ? `${days} days: ${judged - met} of ${judged} missed` : `${days} days: no target could be judged`
}

/** The six KPIs against their targets in one band, with the window's choice. */
export function Targets() {
  const { days, setDays } = useDays()
  useWindowKeys(WINDOW_DAYS, days, setDays)
  const kpis = useKpis(days)
  const model = kpis.data
  return (
    <div className="grid min-w-0 gap-4 @container">
      <FilterSet specs={[filter(fastFilters.field.days, 'Window', { as: 'segmented' })]} />
      {model ? (
        <fieldset aria-label="Key figures" className="min-w-0">
          <KpiBand model={model} />
        </fieldset>
      ) : kpis.isError ? (
        <EmptyState title="Targets could not be read" cause="The server did not answer the key figures." />
      ) : (
        <ImproveSkeleton />
      )}
    </div>
  )
}

/** What cost the factory its time in the window, most first: the friction kinds with their change. */
export function FrictionPanel() {
  const { days } = useDays()
  const friction = useFriction(days)
  return <FrictionSection model={friction.data} pending={friction.isPending} />
}
