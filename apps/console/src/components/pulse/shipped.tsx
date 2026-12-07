// fallow-ignore-file unused-file -- unmounted from the Pulse; row wv-pulse-clean deletes it
import type { FlowModel, PulseModel } from '@software-factory/contract'
import { CheckCircleIcon } from '@phosphor-icons/react'
import { createFormat, useControl } from 'basalt-ui'
import type { QueryStateLike } from 'basalt-ui/cards'
import { MiniBars } from 'basalt-ui/charts'
import { StatCard } from '@/components/kit'
import { pulseFilters } from '@/lib/filters'
import { shippedWords } from '@/lib/pulse-page'

const figure = createFormat({ locale: 'en-GB' })
const GROUPED = { useGrouping: true } as const

const DAY_NAMES = ['6 d ago', '5 d ago', '4 d ago', '3 d ago', '2 d ago', 'yesterday', 'last 24 h']

/** What shipped (closed done or healed): the last 24 hours, the week by day, the projects that shipped most. */
export function ShippedCard({ pulse, flow, query }: { pulse?: PulseModel; flow?: FlowModel; query: QueryStateLike }) {
  const [series, setSeries] = useControl(pulseFilters.field.series)
  const words = pulse && flow ? shippedWords(pulse, flow) : null
  const [first, second] = words?.projects ?? []
  return (
    <div data-testid="pulse-shipped" className="grid min-w-0">
      <StatCard
        icon={CheckCircleIcon}
        title="Shipped"
        hint="shipped in 24 h"
        headingLevel={2}
        subtitle="last 24 h, closed done"
        phase={query}
        value={words?.day ?? null}
        {...(series === 'shipped' ? { badge: { label: 'On the chart', tone: 'neutral' as const } } : {})}
        {...(words ? { delta: { value: `${words.delta} in 7 d`, higherIsBetter: true } } : {})}
        sub={
          words
            ? `${figure.number(words.week, GROUPED)} in 7 days against ${figure.number(words.before, GROUPED)}`
            : undefined
        }
        chart={
          <MiniBars
            sentence={`Shipped per day over 7 days, ${figure.number(words?.week ?? 0, GROUPED)} in all`}
            height={56}
            points={(words?.days ?? []).map((value, i) => ({ value, label: DAY_NAMES[i] ?? '' }))}
          />
        }
        xLabels={['', 'one bar a day, 7 days', '']}
        footer={[
          { label: first ? `${first.project}, 24 h` : 'Top project', value: first ? String(first.count) : null },
          { label: second ? `${second.project}, 24 h` : 'Second', value: second ? String(second.count) : null },
        ]}
        onClick={() => setSeries('shipped')}
      />
    </div>
  )
}
