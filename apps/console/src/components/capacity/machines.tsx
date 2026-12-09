import type { ThroughputModel } from '@software-factory/contract'
import type { UseQueryResult } from '@tanstack/react-query'
import { ChartCard, Lines } from 'basalt-ui/charts'
import tokens from '@/basalt.tokens'
import { SERIES } from '@/components/kit/series'
import { busyPct, miniSeries, pctWords } from '@/lib/capacity'
import { LANGUAGE } from '@/lib/language.gen'
import { windowName } from '@/lib/throughput'

/** The mini's CPU and memory together over the window, percent of what it has. */
export function MiniChart({ query }: { query: UseQueryResult<ThroughputModel> }) {
  const model = query.data
  const points = model ? miniSeries(model) : []
  const now = model?.host.now
  const memory =
    now?.memoryUsedBytes != null && now.ramBytes != null && now.ramBytes > 0
      ? (now.memoryUsedBytes / now.ramBytes) * 100
      : null
  return (
    <ChartCard
      title="mini: CPU and memory"
      height="short"
      info={[LANGUAGE['cpu busy'], LANGUAGE['memory used']]}
      phase={query}
      figure={{
        value: pctWords(busyPct(now?.cpuBusyPct ?? null)),
        unit: 'CPU busy',
        period: `memory ${pctWords(memory)} now · last ${model ? windowName(model.hours) : '…'}`,
      }}
      empty={points.length === 0 ? { cause: 'The host loop recorded no minute in this window.' } : null}
      chart={(box) => (
        <Lines
          label="CPU busy and memory used on the mini, percent"
          height={box.height}
          data={points}
          table
          x={{ value: (p) => new Date(p.at) }}
          y={{ domain: [0, 100], format: pctWords }}
          series={[
            { mark: 'line', key: 'cpu', label: 'CPU busy', color: tokens.series.console.s1, y: (p) => p.cpu },
            { mark: 'line', key: 'memory', label: 'Memory used', color: SERIES.ink, y: (p) => p.memory },
          ]}
        />
      )}
    />
  )
}
