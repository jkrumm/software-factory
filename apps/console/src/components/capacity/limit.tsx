import type { PulseModel, ThroughputModel } from '@software-factory/contract'
import type { UseQueryResult } from '@tanstack/react-query'
import { GraphIcon } from '@phosphor-icons/react'
import { linkOptions } from '@tanstack/react-router'
import { ChartCard } from 'basalt-ui/charts'
import { Facts } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { TimeChart } from '@/components/kit/time-chart'
import { SERIES } from '@/components/kit/series'
import {
  LIMIT_SERIES_TITLE,
  limitHeadline,
  limitHolds,
  limitName,
  limitSeries,
  type LimitSeries,
  runwayWords,
  stuckWords,
} from '@/lib/capacity'
import { LANGUAGE } from '@/lib/language.gen'
import { useCapacityLoop } from '@/queries/figures'
import { useFlowTrend } from '@/queries/work'
import { msWords, windowName } from '@/lib/throughput'

interface Point {
  at: number
  value: number | null
}

const TREND = { 24: ['24h', 'hour'], 168: ['7d', 'hour'], 336: ['30d', 'day'] } as const

/** The series of the limit's figure over the window, from the read that holds it. */
function useLimitPoints(kind: LimitSeries, hours: number, throughput: UseQueryResult<ThroughputModel>) {
  const [window, bucket] = TREND[hours as keyof typeof TREND] ?? TREND[24]
  const days = Math.max(7, Math.round(hours / 24))
  const loop = useCapacityLoop(days)
  const trend = useFlowTrend(window, bucket)
  if (kind === 'tests') {
    return {
      query: loop,
      // the span the series covers, said on the card where it is longer than the page's window
      span: `${days} days`,
      points: (loop.data?.slotWait.perDayP50 ?? []).map((p) => ({
        at: Date.parse(`${p.day}T00:00:00Z`),
        value: p.value,
      })),
      format: (v: number) => msWords(v),
      reference: undefined as number | undefined,
    }
  }
  if (kind === 'load' || kind === 'memory') {
    const now = throughput.data?.host.now
    const ram = now?.ramBytes ?? null
    return {
      query: throughput,
      span: windowName(hours),
      points: (throughput.data?.host.timeline.points ?? []).map((p) => ({
        at: Date.parse(p.at),
        value:
          kind === 'load'
            ? p.load
            : p.memoryUsedBytes === null || ram === null || ram <= 0
              ? null
              : (p.memoryUsedBytes / ram) * 100,
      })),
      format: (v: number) => (kind === 'load' ? String(Math.round(v * 10) / 10) : `${Math.round(v)} %`),
      reference: kind === 'load' ? (now?.loadCeiling ?? undefined) : 100,
    }
  }
  return {
    query: trend,
    span: window === '24h' ? '24 hours' : window === '7d' ? '7 days' : '30 days',
    points: (trend.data?.buckets ?? []).map((b) => ({ at: Date.parse(b.at), value: b.running.peak })),
    format: (v: number) => String(Math.round(v)),
    reference: undefined,
  }
}

/** Why the chart has no line: its read failed, is still on its way, or holds nothing. */
const seriesState = (query: { isError: boolean; isPending: boolean }, title: string): string => {
  if (query.isError) return `Could not read ${title.toLowerCase()}`
  if (query.isPending) return `Reading ${title.toLowerCase()}`
  return `No reading of ${title.toLowerCase()} yet`
}

/** The resources with figures that are within their line, as one fact. */
const notLimitWords = (pulse: PulseModel): string =>
  pulse.notLimits.length === 0
    ? 'none read'
    : pulse.notLimits.map((n) => limitName(n.reason).replace(/^(The|Host) /, (word) => word.toLowerCase())).join(', ')

/**
 * The likely limit: what holds the most ready Issues, in words, its figure over the window, and beside it the ready work
 * left and the resources that are not the limit. A likely limit with its evidence, never a verdict.
 */
export function LimitCard({
  pulse,
  throughput,
  hours,
}: {
  pulse: UseQueryResult<PulseModel>
  throughput: UseQueryResult<ThroughputModel>
  hours: number
}) {
  const model = pulse.data
  const kind = limitSeries(model?.limit ?? null)
  const series = useLimitPoints(kind, hours, throughput)
  const points: Point[] = series.points
  // what the verdict rests on, under the card: whole lines, so a phone cuts none of them
  const rests = model
    ? [
        ...(model.limit ? [{ label: 'Evidence', value: model.limit.evidence.map((e) => e.words).join(' · ') }] : []),
        { label: 'Not the limit', value: notLimitWords(model) },
      ]
    : []
  const card = (
    <ChartCard
      title="Likely limit"
      info={LANGUAGE['binding reason']}
      phase={pulse}
      figure={{
        value: model ? limitHeadline(model.limit) : null,
        period: model ? limitHolds(model.limit) : undefined,
        facts: [`${LIMIT_SERIES_TITLE[kind]}, last ${series.span}`],
      }}
      // with nothing holding the ready Issues the series is context, not the answer: it takes less of the page
      {...(model && !model.limit ? { height: 'short' as const } : {})}
      actions={[{ id: 'work', label: 'Open Work', icon: GraphIcon, href: navTarget(linkOptions({ to: '/work' })) }]}
      footer={
        model
          ? [
              { label: 'Work left', value: runwayWords(model.runway) },
              { label: 'Stuck', value: stuckWords(model.states) },
            ]
          : undefined
      }
      chart={(box) =>
        points.length === 0 ? (
          <p className="text-sm text-muted-foreground">{seriesState(series.query, LIMIT_SERIES_TITLE[kind])}</p>
        ) : (
          <TimeChart
            name={LIMIT_SERIES_TITLE[kind]}
            height={box.height}
            data={points}
            at={(p) => p.at}
            series={[
              { key: 'value', name: LIMIT_SERIES_TITLE[kind], color: SERIES.first, value: (p) => p.value, area: true },
            ]}
            format={series.format}
            {...(series.reference === undefined ? {} : { reference: series.reference })}
            {...(kind === 'tests' ? { timeLabel: (ms: number) => new Date(ms).toISOString().slice(0, 10) } : {})}
          />
        )
      }
    />
  )
  return (
    <div className="grid min-w-0 content-start gap-3">
      {card}
      {rests.length > 0 ? <Facts rows={rests} /> : null}
    </div>
  )
}
