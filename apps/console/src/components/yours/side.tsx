import { useFormat, useNow } from 'basalt-ui'
import { BarList } from 'basalt-ui/cards'
import { Bars, ChartCard } from 'basalt-ui/charts'
import { Section } from 'basalt-ui/page'
import { byDay, byWhom } from '@/lib/settled'
import { reachesWords } from '@/lib/yours'
import { useNeeds } from '@/queries/needs'
import { useSettled } from '@/queries/settled'
import { Standing } from './standing.tsx'

/**
 * Beside the list: how much was settled by day and by whom, how many changes needed a word of his, and what he told the
 * factory to keep to. A read that failed leaves its own part out; the list says it.
 */
export function YoursSide() {
  const settled = useSettled()
  const needs = useNeeds()
  const f = useFormat()
  const now = useNow(60_000)
  const data = settled.data
  return (
    <div className="flex min-w-0 flex-col gap-8" data-testid="yours-side">
      {data && data.tally.length > 0 ? (
        <>
          <ChartCard
            title="Settled by day"
            chart={(box) => (
              <Bars
                label="How many were settled without you on each day"
                height={box.height}
                axes="x"
                data={byDay(data.tally, data.days, new Date(now))}
                x={{ value: (row) => f.date(row.day, 'day') }}
                series={[{ mark: 'bar', key: 'settled', label: 'Settled', values: true, y: (row) => row.settled }]}
              />
            )}
          />
          <BarList title="Who settled it" subtitle={`${data.tally.length} settled`} items={byWhom(data.tally)} />
        </>
      ) : null}
      {needs.data ? (
        <Section title="What reaches you">
          <p className="text-sm text-muted-foreground" data-testid="reaches">
            {reachesWords(needs.data.load)}
          </p>
        </Section>
      ) : null}
      <Standing />
    </div>
  )
}
