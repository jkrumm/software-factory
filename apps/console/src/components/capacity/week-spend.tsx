import type { WeekSpendModel } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { filters, filter } from 'basalt-ui/controls'
import { EmptyState, Section } from 'basalt-ui/page'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { Meter, type MeterPart } from 'basalt-ui/ui/meter'
import { StaticTable } from 'basalt-ui/ui/table'
import { subscriptionFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { PERIOD_LABELS, type PartKey, SHARES_FROM, type Spend, spendOf, unknownWords } from '@/lib/week-spend'

const QUIET = 'text-xs text-muted-foreground'

/** One look per kind of work, told apart by hue and strength; what expired is outlined. */
const LOOKS: Readonly<Record<PartKey, Pick<Extract<MeterPart, { series?: never }>, 'tone' | 'quiet' | 'outline'>>> = {
  built: { tone: 'accent', quiet: false },
  upkeep: { tone: 'accent', quiet: true },
  reviews: { tone: 'good', quiet: true },
  'his own sittings': { tone: 'good', quiet: false },
  helpers: { tone: 'warn', quiet: true },
  'not known': { tone: 'neutral', quiet: true },
  unused: { tone: 'warn', outline: true },
}

const share = (percent: number | null): string =>
  percent === null ? '–' : `${format.number(percent, { maximumFractionDigits: 0 })} %`
const fine = (value: number | null, digits: number): string =>
  value === null ? '–' : format.number(value, { maximumFractionDigits: digits })

/** A ship is often a few hundredths of a percent: a smaller one says so, never "0 %". */
const perShip = (percent: number | null): string => {
  if (percent === null) return '–'
  return percent < 0.01 ? 'under 0.01 %' : `${fine(percent, 2)} %`
}

function Products({ rows }: { rows: Spend['products'] }) {
  return (
    <StaticTable
      size="sm"
      aria-label="By product"
      head={['Product', 'Of a week', 'Shipped', 'Per ship']}
      numericColumns={[1, 2, 3]}
      rows={rows.map((row) => [
        <div key={row.name} className="whitespace-normal wrap-anywhere">
          {row.name}
        </div>,
        share(row.percent),
        format.number(row.ships),
        perShip(row.perShip),
      ])}
    />
  )
}

function Seats({ rows }: { rows: Spend['seats'] }) {
  return (
    <StaticTable
      size="sm"
      aria-label="What one percent buys"
      head={['Who builds', 'For 1 %', 'Passed', 'Fixed again']}
      numericColumns={[1, 2, 3]}
      caption={`Shares from ${SHARES_FROM} changes on.`}
      rows={rows.map((row) => [
        <div key={row.seat} className="grid">
          <span>{row.seat}</span>
          <span className={QUIET}>
            {format.number(row.changes)} {row.changes === 1 ? 'change' : 'changes'}
          </span>
        </div>,
        fine(row.perPercent, 0),
        share(row.firstPassed),
        share(row.fixedAgain),
      ])}
    />
  )
}

/**
 * Where the week went: one bar of the last full week or of the last four, and closed under it what each product used and
 * what one percent buys. A usage database that cannot be read says since when; the rest of the page stands.
 */
export function WeekSpend({ model, now }: { model: WeekSpendModel; now: Date }) {
  const [period] = useControl(subscriptionFilters.field.weeks)
  const spend = model.unavailable === null ? spendOf(model, period) : null
  return (
    <Section
      title="Where the week went"
      controls={filters([filter(subscriptionFilters.field.weeks, 'Period', { as: 'segmented' })])}
    >
      <div data-testid="week-spend" className="grid gap-3">
        {model.unavailable === null ? null : (
          <p className="text-sm text-muted-foreground">{unknownWords(model.unavailableSince, now)}</p>
        )}
        {model.unavailable === null && spend === null ? (
          <EmptyState tier="line" cause="No full week is read yet." />
        ) : null}
        {spend === null ? null : (
          <>
            <Meter
              sentence={`${PERIOD_LABELS[period]}: ${spend.parts.map((p) => `${p.label} ${share(p.percent)}`).join(', ')}`}
              parts={spend.parts.map((p) => ({ label: p.label, value: p.percent, ...LOOKS[p.key] }))}
              max={100}
              common="neutral"
              format={share}
              caption="of a full week"
              legend
            />
            <p className={QUIET}>
              {spend.days}
              {spend.parts.some((p) => p.key === 'not known') ? ' Not known is use no session accounts for.' : null}
            </p>
            {spend.offers.map((offer) => (
              <p key={offer} className={QUIET}>
                A price offer ran during this time: {offer}.
              </p>
            ))}
            <Collapsible>
              <CollapsibleTrigger variant="row">By product, and what 1 % buys</CollapsibleTrigger>
              <CollapsibleContent>
                <div className="grid max-w-3xl gap-6 pt-3">
                  <Products rows={spend.products} />
                  <Seats rows={spend.seats} />
                </div>
              </CollapsibleContent>
            </Collapsible>
          </>
        )}
      </div>
    </Section>
  )
}
