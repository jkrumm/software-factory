import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import {
  fetchAccountLines,
  fetchAccounts,
  fetchWeekSpend,
  fetchCiProducts,
  fetchFriction,
  fetchKpis,
  fetchMachineUse,
  fetchThroughput,
} from '@/lib/api'
import { POLL_MS } from '@/lib/policy'
import { SPEND_WEEKS } from '@/lib/week-spend'
import { fed, polled, streamFed } from './client.ts'

/** The KPIs of the last `days` days. */
const kpisQuery = (days: number) =>
  liveQuery(queryOptions({ queryKey: ['kpis', days], queryFn: ({ signal }) => fetchKpis(days, signal) }), streamFed)

export function useKpis(days: number) {
  return useQuery(kpisQuery(days))
}

/** The host's memory and CPU by class, the leads' hours and the improvement findings over the last `hours` hours. It costs the database seconds, so no change refetches it: it polls. */
const throughputQuery = (hours: number) =>
  liveQuery(
    queryOptions({ queryKey: ['throughput', hours], queryFn: ({ signal }) => fetchThroughput(hours, signal) }),
    polled,
  )

export function useThroughput(hours: number) {
  return useQuery(throughputQuery(hours))
}

/** Each machine's share of the test work over the last `hours` hours, and why work stayed on the mini. */
const machineUseQuery = (hours: number) =>
  liveQuery(
    queryOptions({ queryKey: ['machine-use', hours], queryFn: ({ signal }) => fetchMachineUse(hours, signal) }),
    fed(POLL_MS),
  )

export function useMachineUse(hours: number) {
  return useQuery(machineUseQuery(hours))
}

/** CI by product: the ledger reads GitHub about every 15 minutes, so no change refetches it sooner. */
const ciProductsQuery = (repo: string) =>
  liveQuery(
    queryOptions({ queryKey: ['ci-products', repo], queryFn: ({ signal }) => fetchCiProducts(repo, signal) }),
    fed(60_000),
  )

export function useCiProducts(repo: string) {
  return useQuery(ciProductsQuery(repo))
}

/** The friction counts of the last `days` days. */
const frictionQuery = (days: number) =>
  liveQuery(
    queryOptions({ queryKey: ['friction', days], queryFn: ({ signal }) => fetchFriction(days, signal) }),
    streamFed,
  )

export function useFriction(days: number) {
  return useQuery(frictionQuery(days))
}

/** Each account's newest reading: the weekly figure first, the 5-hour window where the account has one. */
export const accountsQuery = liveQuery(
  queryOptions({ queryKey: ['accounts'], queryFn: ({ signal }) => fetchAccounts(signal) }),
  fed(POLL_MS),
)

export function useAccounts() {
  return useQuery(accountsQuery)
}

/** The accounts over time, under the accounts' key so what reads them again reads this too. */
const accountLinesQuery = liveQuery(
  queryOptions({ queryKey: ['accounts', 'lines'], queryFn: ({ signal }) => fetchAccountLines(signal) }),
  fed(POLL_MS),
)

export function useAccountLines() {
  return useQuery(accountLinesQuery)
}

/** Where the subscription week went. The server keeps an answer for two minutes, and no change in the stream moves it. */
const weekSpendQuery = liveQuery(
  queryOptions({ queryKey: ['week-spend'], queryFn: ({ signal }) => fetchWeekSpend(SPEND_WEEKS, signal) }),
  { class: 'ticker', every: 120_000 },
)

export function useWeekSpend() {
  return useQuery(weekSpendQuery)
}
