// fallow-ignore-file unused-file -- unmounted from the Pulse; row wv-pulse-clean deletes it
import type { PulseModel } from '@software-factory/contract'
import { HourglassIcon } from '@phosphor-icons/react'
import type { QueryStateLike } from 'basalt-ui/cards'
import { Sparkline } from 'basalt-ui/charts'
import { StatCard } from '@/components/kit'
import { runwayWords } from '@/lib/pulse-page'

/** Hours of ready work at the last day's rate, before new arrivals, with shipped and filed per day behind it. */
export function RunwayCard({ pulse, query }: { pulse?: PulseModel; query: QueryStateLike }) {
  const words = pulse ? runwayWords(pulse) : null
  const shipped = pulse?.runway.shippedPerDay ?? []
  const filed = pulse?.runway.filedPerDay ?? []
  const average = (values: readonly number[]) =>
    values.length ? String(Math.round(values.reduce((a, b) => a + b, 0) / values.length)) : null
  return (
    <div data-testid="pulse-runway" className="grid min-w-0">
      <StatCard
        icon={HourglassIcon}
        title="Runway"
        hint="runway"
        headingLevel={2}
        phase={query}
        subtitle="before new arrivals"
        value={words?.value ? `${words.value} ${words.unit}` : null}
        valueNote="Nothing shipped in 24 h"
        sub={words?.value ? 'of ready work' : 'nothing shipped in 24 h'}
        {...(words?.verdict ? { status: words.verdict } : {})}
        chart={
          <Sparkline
            sentence={`Shipped and filed per day over 7 days. ${words?.flow ?? ''}`}
            points={[...shipped]}
            compare={[...filed]}
            height={56}
          />
        }
        xLabels={['7 d ago', 'filed in dim', 'today']}
        footer={[
          { label: 'Shipped a day, 7 d', value: average(shipped) },
          { label: 'Filed a day, 7 d', value: average(filed) },
        ]}
      />
    </div>
  )
}
