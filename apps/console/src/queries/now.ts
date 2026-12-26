import type { NowWindow } from '@software-factory/contract'
import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
import { useNow } from 'basalt-ui'
import { type Freshness, liveQuery, shotState } from 'basalt-ui/data'
import { fetchAtWork, fetchHost, fetchNow } from '@/lib/api'
import { actsOf, atWorkList, beltReading } from '@/lib/at-work'
import { useAwaySince } from '@/lib/away'
import { githubLoad, machineLoads, nowReadings, yoursOf } from '@/lib/now'
import { plansByProduct } from '@/lib/now-products'
import { useScreen, useScreenNote } from '@/lib/screen'
import { readingOf } from '@/lib/sealed'
import { quotaWords } from '@/lib/subscriptions'
import { streamFed } from './client.ts'
import { useAccounts, useKpis, useMachines, useWeekSpend } from './figures.ts'
import { usePlanRoadmap } from './roadmap.ts'
import { useYours } from './yours.ts'

// The reads of the rooms, handed out as sealed readings: a component of a room gets no raw answer (`lib/sealed.ts`).

/** The factory now. Its changes come through the pacer of `lib/live.ts`: at most one read in 4 seconds. */
export const nowQuery = (window: NowWindow, since?: string) =>
  liveQuery(
    // another window keeps the figures on screen until its own arrive
    queryOptions({
      queryKey: ['now', window, since ?? ''],
      queryFn: ({ signal }) => fetchNow(window, since, signal),
      placeholderData: keepPreviousData,
    }),
    streamFed,
  )

/** Every agent at work; a step's start and a test slot are no change of the stream, the safety read brings them. */
const atWorkQuery = liveQuery(
  queryOptions({ queryKey: ['at-work'], queryFn: ({ signal }) => fetchAtWork(signal) }),
  streamFed,
)

/** GitHub's budget moves by the minute and the read carries a day of samples: once a minute is enough. */
const everyMinute = { class: 'ticker', every: 60_000 } satisfies Freshness
const hostQuery = liveQuery(
  queryOptions({ queryKey: ['host'], queryFn: ({ signal }) => fetchHost(signal) }),
  everyMinute,
)

/** Ages move between two reads: a figure turns old without one. */
const CLOCK_MS = 10_000

/**
 * A room's main read: while the server is newer than this bundle and there is no data the room stays on its skeleton and
 * takes the new bundle once it is in (`useScreen`); `note` says why it has nothing to show.
 */
function useMain<D>({ data, isPending, error }: { data: D | undefined; isPending: boolean; error: Error | null }) {
  const screen = useScreen({ data, isPending, error })
  return { query: { data, isError: screen === 'failed' }, note: useScreenNote(screen, error) }
}

/** The head and the belt: the figures of the agents at work and their stations come from one answer of `/v1/at-work`. */
export function useNowReadings(window: NowWindow) {
  const now = useNow(CLOCK_MS)
  const since = useAwaySince()
  const { query, note } = useMain(shotState(useQuery(nowQuery(window, since))))
  const work = shotState(useQuery(atWorkQuery))
  const yours = useYours()
  // an act of his on the change makes a stuck square amber
  const acts = actsOf(yours.data)
  return { now: nowReadings(query, now, work), belt: beltReading(query, work, acts, now), note }
}

export function useAtWorkReading() {
  const now = useNow(CLOCK_MS)
  const { query, note } = useMain(shotState(useQuery(atWorkQuery)))
  return { reading: readingOf(query, now, (model) => ({ at: model.at, value: atWorkList(model, now) })), note }
}

export function useLoadReadings() {
  const now = useNow(CLOCK_MS)
  return {
    machines: readingOf(useMachines(), now, (model) => ({ at: model.at, value: machineLoads(model, now) })),
    github: readingOf(useQuery(hostQuery), now, (model) => ({
      at: model.at,
      value: [githubLoad(model, Date.parse(model.at))],
    })),
  }
}

export function useAccountsReading() {
  const now = useNow(CLOCK_MS)
  const { query, note } = useMain(shotState(useAccounts()))
  return { reading: readingOf(query, now, (view) => ({ at: view.at, value: view })), note }
}

/** The read is kept two minutes by the server and asked every two: it is old after three missed. */
const SPEND_OLD_AFTER_MS = 360_000

export function useWeekSpendReading() {
  const now = useNow(CLOCK_MS)
  const query = shotState(useWeekSpend())
  return readingOf(query, now, (model) => ({ at: model.generatedAt, value: model }), SPEND_OLD_AFTER_MS)
}

/** The server may answer the KPIs of days from an answer of up to eight minutes; past this one was missed. */
const KPIS_OLD_MS = 15 * 60_000

/** Quota used at reset over the last 7 days, read beside queue wait; it ages apart from the accounts. */
export function useQuotaReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(
    shotState(useKpis(7)),
    now,
    (model) => ({ at: model.at, value: quotaWords(model.kpis) }),
    KPIS_OLD_MS,
  )
}

/** The open plans by product, for the rows of a factory with few products. */
export function usePlansReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(usePlanRoadmap()), now, (model) => ({ at: model.at, value: plansByProduct(model) }))
}

export function useYoursReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useYours()), now, (model) => ({
    // a list the factory cannot check is as old as its last check
    at: model.blindSince ?? model.asOf,
    value: yoursOf(model),
  }))
}
