import type { NowWindow } from '@software-factory/contract'
import { keepPreviousData, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { notify, useNow } from 'basalt-ui'
import { type Freshness, liveQuery, shotState } from 'basalt-ui/data'
import { fetchChanges, fetchHost, fetchLimits, fetchNow, sendUndo } from '@/lib/api'
import type { Undo } from '@/lib/changes'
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
export const nowQuery = (window: NowWindow) =>
  liveQuery(
    // another window keeps the figures on screen until its own arrive
    queryOptions({
      queryKey: ['now', window],
      queryFn: ({ signal }) => fetchNow(window, signal),
      placeholderData: keepPreviousData,
    }),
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

/**
 * The limits and the changes move by the hour and by the act: once a minute is enough, and an undo reads at once. Another
 * window's answer never stands in: its hours would be drawn as hours without a record.
 */
const limitsQuery = (hours: number) =>
  liveQuery(
    queryOptions({
      queryKey: ['limits', hours],
      queryFn: ({ signal }) => fetchLimits(hours, signal),
    }),
    everyMinute,
  )
const changesQuery = (days: number) =>
  liveQuery(
    queryOptions({
      queryKey: ['changes', days],
      queryFn: ({ signal }) => fetchChanges(days, signal),
    }),
    everyMinute,
  )

/** The hours the band under the clock of a window reads. */
const BAND_HOURS = { '24h': 26, '7d': 172, '30d': 750 } as const satisfies Record<NowWindow, number>

export const bandHoursOf = (window: NowWindow): number => BAND_HOURS[window]

/** The limit of each past hour, as read; the clock builds its band from it. */
export function useLimitsReading(hours: number) {
  const now = useNow(CLOCK_MS)
  const query = useQuery(limitsQuery(hours))
  return readingOf(shotState(query), now, (view) => ({
    // the answer carries no time of its own: it is as old as its fetch
    at: new Date(query.dataUpdatedAt).toISOString(),
    value: view.limits,
  }))
}

export function useChangesReading(days: number) {
  const now = useNow(CLOCK_MS)
  const query = useQuery(changesQuery(days))
  return readingOf(shotState(query), now, (view) => ({
    at: new Date(query.dataUpdatedAt).toISOString(),
    value: view.changes,
  }))
}

/** One clock of the Overview's read, for the stretch around a change; null: that window is no longer kept. */
export function useClockAround(window: NowWindow | null) {
  const now = useNow(CLOCK_MS)
  const query = useQuery({ ...nowQuery(window ?? '24h'), enabled: window !== null })
  return nowReadings(shotState(query), now).clock
}

/** Takes an order back; the list and the clock are read again. */
export function useUndoOrder() {
  const client = useQueryClient()
  const undo = useMutation({
    mutationFn: sendUndo,
    onSuccess: () => {
      notify('success', { message: 'Taken back' })
      return client.invalidateQueries({ queryKey: ['changes'] })
    },
    onError: (error) => notify('error', { title: 'Not taken back', message: error.message }),
  })
  return { take: (order: Undo) => undo.mutate(order), busy: undo.isPending }
}

export function useNowReadings(window: NowWindow) {
  const now = useNow(CLOCK_MS)
  const { query, note } = useMain(shotState(useQuery(nowQuery(window))))
  return { now: nowReadings(query, now), note }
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
