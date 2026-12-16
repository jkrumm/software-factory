import type { ChainModel, FlowTrendSeries } from '@software-factory/contract'
import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import { fetchChain, fetchFlow, fetchFlowTrend } from '@/lib/api'
import { streamFed } from './client.ts'

/** The flow, shared by the hook, the boot's prefetch and the Work route's loader. */
export const flowQuery = liveQuery(
  queryOptions({ queryKey: ['flow'], queryFn: ({ signal }) => fetchFlow(signal) }),
  streamFed,
)

export function useFlow(enabled = true) {
  return useQuery({ ...flowQuery, enabled })
}

/** The flow trend of one window and bucket; a minute is finer than the hourly buckets it plots. */
const flowTrendQuery = (window: FlowTrendSeries['window'], bucket: FlowTrendSeries['bucket']) =>
  liveQuery(
    queryOptions({
      queryKey: ['flow-trend', window, bucket],
      queryFn: ({ signal }) => fetchFlowTrend(window, bucket, signal),
    }),
    { class: 'pushed', fallback: 60_000, safety: 60_000 },
  )

export function useFlowTrend(window: FlowTrendSeries['window'], bucket: FlowTrendSeries['bucket']) {
  return useQuery({ ...flowTrendQuery(window, bucket), placeholderData: keepPreviousData })
}

/** The answer's own timestamp changes on every request; the graph is rebuilt only when what it draws changes. */
const withoutStamp = ({ at: _at, ...model }: ChainModel) => model

/** The chain's options, shared by the hook and by the routes' preload. */
export const chainQuery = liveQuery(
  queryOptions({ queryKey: ['chain'], queryFn: ({ signal }) => fetchChain(signal) }),
  streamFed,
)

/** The dependency chain across projects. */
export function useChain() {
  return useQuery({ ...chainQuery, select: withoutStamp })
}
