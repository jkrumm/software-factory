import { linkOptions } from '@tanstack/react-router'
import { type ControlHandle, useControl } from 'basalt-ui'
import { BarList } from 'basalt-ui/cards'
import { Bars, ChartCard } from 'basalt-ui/charts'
import { filterSlot, spec } from 'basalt-ui/controls'
import { Section } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { SERIES } from '@/components/kit/series'
import { count, type Went, type WentBy, WENT_WEEKS } from '@/lib/impact'
import tokens from '@/basalt.tokens'

const COLORS = [
  tokens.series.console.s1,
  tokens.series.console.s2,
  tokens.series.console.s3,
  tokens.series.console.s4,
  tokens.series.console.s5,
]

/** Where the work of the last four weeks went, stacked, with the same rows as a list; a row opens its product. */
export function WentSection({ went, by }: { went: Went & { quota: string | null }; by: ControlHandle<WentBy> }) {
  const [stack] = useControl(by)
  const data = went.weeks.map((week, at) => ({
    week,
    counts: Object.fromEntries(went.series.map((one) => [one.key, one.weeks[at] ?? 0])),
  }))
  return (
    <Section title="Where the work went" controls={filterSlot([spec(by, 'Stacked', { as: 'segmented' })])}>
      <div data-testid="impact-went" className="@container min-w-0">
        <div className="grid min-w-0 gap-4 @wide:grid-cols-2">
          <ChartCard
            title="Changes a week"
            height="tall"
            figure={{ value: count(went.total), period: `in ${WENT_WEEKS} weeks` }}
            empty={{ cause: 'Nothing shipped in these weeks.', when: () => went.total === 0 }}
            chart={(box) => (
              <Bars
                label="Changes shipped a week"
                height={box.height}
                data={data}
                x={{ value: (row) => row.week }}
                y={{ format: (value: number) => count(value) }}
                series={went.series.map((one, at) => ({
                  mark: 'bar' as const,
                  key: one.key,
                  label: one.name,
                  color: one.key === 'rest' ? SERIES.idle : (COLORS[at] ?? SERIES.idle),
                  y: (row: (typeof data)[number]) => row.counts[one.key] ?? 0,
                }))}
              />
            )}
          />
          <BarList
            title={stack === 'product' ? 'Products' : 'Undertakings'}
            subtitle={[
              `Changes in ${WENT_WEEKS} weeks`,
              ...(went.more > 0 ? [`${count(went.more)} smaller ones left out`] : []),
              ...(went.quota === null ? [] : [went.quota]),
            ].join(', ')}
            bodyRows={8}
            format={count}
            items={went.rows.map((row) => ({
              label: row.name,
              value: row.total,
              ...(row.ofWeek === null ? {} : { secondary: row.ofWeek }),
              href: navTarget(linkOptions({ to: '/projects/$name', params: { name: row.project } })),
            }))}
          />
        </div>
      </div>
    </Section>
  )
}
