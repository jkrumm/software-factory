import { queryOptions, useQuery } from '@tanstack/react-query'
import { liveQuery } from 'basalt-ui/data'
import {
  fetchAccounts,
  fetchWeekSpend,
  fetchCapacityLoop,
  fetchFinders,
  fetchFriction,
  fetchJudgments,
  fetchKpis,
  fetchMachines,
  fetchMachineUse,
  fetchSeats,
  fetchThroughput,
} from '@/lib/api'
import { SPEND_WEEKS } from '@/lib/week-spend'
import { polled, streamFed } from './client.ts'

/** The KPIs of the last `days` days. */
const kpisQuery = (days: number) =>
  liveQuery(queryOptions({ queryKey: ['kpis', days], queryFn: ({ signal }) => fetchKpis(days, signal) }), streamFed)

export function useKpis(days: number) {
  return useQuery(kpisQuery(days))
}

/** The light-seat gate's figures over the last `days` days. */
const seatsQuery = (days: number) =>
  liveQuery(queryOptions({ queryKey: ['seats', days], queryFn: ({ signal }) => fetchSeats(days, signal) }), streamFed)

export function useSeats(days: number) {
  return useQuery(seatsQuery(days))
}

/** What the capacity loop did over the last `days` days. */
const capacityLoopQuery = (days: number) =>
  liveQuery(
    queryOptions({ queryKey: ['capacity-loop', days], queryFn: ({ signal }) => fetchCapacityLoop(days, signal) }),
    streamFed,
  )

export function useCapacityLoop(days: number) {
  return useQuery(capacityLoopQuery(days))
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
    polled,
  )

export function useMachineUse(hours: number) {
  return useQuery(machineUseQuery(hours))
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

/** Every finder the loops file for with its figure, verdicts and cost, muted ones first. */
const findersQuery = liveQuery(
  queryOptions({ queryKey: ['finders'], queryFn: ({ signal }) => fetchFinders(signal) }),
  streamFed,
)

export function useFinders() {
  return useQuery(findersQuery)
}

/** What became of each judge's answers over the last `days` days. */
const judgmentsQuery = (days: number) =>
  liveQuery(
    queryOptions({ queryKey: ['judgments', days], queryFn: ({ signal }) => fetchJudgments(days, signal) }),
    streamFed,
  )

export function useJudgments(days: number) {
  return useQuery(judgmentsQuery(days))
}

/** Each account's newest reading: the weekly figure first, the 5-hour window where the account has one. A reading is not a change in the stream, so it polls whether or not the stream is open. */
const accountsQuery = liveQuery(
  queryOptions({ queryKey: ['accounts'], queryFn: ({ signal }) => fetchAccounts(signal) }),
  polled,
)

export function useAccounts() {
  return useQuery(accountsQuery)
}

/** Where the subscription week went. The server keeps an answer for two minutes, and no change in the stream moves it. */
const weekSpendQuery = liveQuery(
  queryOptions({ queryKey: ['week-spend'], queryFn: ({ signal }) => fetchWeekSpend(SPEND_WEEKS, signal) }),
  { class: 'ticker', every: 120_000 },
)

export function useWeekSpend() {
  return useQuery(weekSpendQuery)
}

/** The machines that run work. A reading is not a change in the stream, so it polls. */
const machinesQuery = liveQuery(
  queryOptions({ queryKey: ['machines'], queryFn: ({ signal }) => fetchMachines(signal) }),
  polled,
)

export function useMachines() {
  return useQuery(machinesQuery)
}
