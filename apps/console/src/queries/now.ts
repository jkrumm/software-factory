import type { ShippedAsk } from '@/lib/shipped'
import { useShipped } from '@/queries/shipped'
import {
  type FlowListKey,
  type MacbookMode,
  NOW_WEEK_AWAY_MS,
  type NowWindow,
  type TeamModel,
  type WayWindow,
} from '@software-factory/contract'
import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  type QueryClient,
  useQueryClient,
} from '@tanstack/react-query'
import { notify, useNow } from 'basalt-ui'
import { useLibrary } from './library.ts'
import { liveQuery, shotState } from 'basalt-ui/data'
import {
  dropQueueNext,
  dropQueuePlaces,
  fetchAtWork,
  fetchBottleneck,
  fetchChanges,
  fetchDone,
  fetchFaults,
  fetchFlowList,
  fetchShipped,
  fetchFlowMap,
  fetchLimit,
  fetchLimits,
  fetchNow,
  fetchHost,
  fetchMacbookMode,
  fetchPlaces,
  setMacbookMode,
  fetchQueue,
  fetchStanding,
  fetchWay,
  putQueueLend,
  putQueueNext,
  putQueuePlaces,
  sendUndo,
  setInsightNotUseful,
} from '@/lib/api'
import {
  decisionLines,
  helpersOf,
  insightCard,
  noFigureWords,
  quotaNote,
  twiceOf,
  type WentBy,
  wentOf,
} from '@/lib/impact'
import { decisionResultsQuery, fixFollowQuery, impactFindersQuery, insightsQuery, shipWentQuery } from './impact.ts'
import { useThreads } from './threads.ts'
import { actsOf, atWorkList, beltReading, stuckReading } from '@/lib/at-work'
import { workRows, WHY_WORDS } from '@/lib/work'
import { type ClosedRow, workItems } from '@/lib/work-list'
import { useFlow } from './work.ts'
import { useAwaySince } from '@/lib/away'
import type { Hours } from '@/lib/hours'
import type { Undo } from '@/lib/changes'
import { faultCards, wrongLines } from '@/lib/faults'
import { flowPicture } from '@/lib/flow-picture'
import { flowListView } from '@/lib/flow-room'
import { format } from '@/lib/format'
import { type TeamRow, teamRows } from '@/lib/team-page'
import { cardSignal, nowReadings, poolWords, railSignal, yoursOf } from '@/lib/now'
import { overviewLoads, placesView } from '@/lib/places'
import { macbookView, miniChecks, MODE_WORDS, placeView, readsView } from '@/lib/place-page'
import { plansByProduct } from '@/lib/now-products'
import { shippedSearch } from '@/lib/shipped'
import { useScreen, useScreenNote } from '@/lib/screen'
import { lastsWords, reasonOptions } from '@/lib/queue'
import { FAILED, isOld, join, joinSpare, LOADING, readingOf, seal, timeWords } from '@/lib/sealed'
import { quotaWords } from '@/lib/subscriptions'
import { useTabShown } from '@/lib/tab-shown'
import { weekView } from '@/lib/week'
import { POLL_MS } from '@/lib/policy'
import { fed, fedMinutely, queryClient, streamFed } from './client.ts'
import { productsLiveQuery } from './products.ts'
import { useLookAtQuery } from './look-at.ts'
import { useAccounts, useKpis, useMachineUse, useWeekSpend } from './figures.ts'
import { useRunway } from './runway.ts'
import { usePlanRoadmap } from './roadmap.ts'
import { useTeam } from './team.ts'
import { useYours } from './yours.ts'
import { useSettled } from './settled.ts'

// The reads of the rooms, handed out as sealed readings: a component of a room gets no raw answer (`lib/sealed.ts`).

/** The factory now. The last day's counts come on the change stream; another window or a stretch is a due read (`lib/live.ts`). */
export const nowQuery = (window: NowWindow, since?: string, hours: Hours | null = null) =>
  liveQuery(
    // another window or stretch keeps the figures on screen until its own arrive
    queryOptions({
      queryKey: ['now', window, since ?? '', hours?.from ?? '', hours?.to ?? ''],
      queryFn: ({ signal }) => fetchNow(window, since, hours, signal),
      placeholderData: keepPreviousData,
    }),
    streamFed,
  )

/** What stands in line: the stream's changes read it again, and so does the answer to "Build it next". */
export const queueQuery = liveQuery(
  queryOptions({ queryKey: ['queue'], queryFn: ({ signal }) => fetchQueue(signal) }),
  streamFed,
)

/** Every agent at work. */
export const atWorkQuery = liveQuery(
  queryOptions({ queryKey: ['at-work'], queryFn: ({ signal }) => fetchAtWork(signal) }),
  streamFed,
)

/** Who sees what shipped in the last day: a list, so paced like one (`PACE_MS`). */
const SHIPPED_DAY = { window: '24h', from: '', to: '', product: '', seenBy: '', q: '' } as const

/** How work flows: paced in `lib/live.ts` (`NOW_GAP_MS`), as it shows where each change stands. */
const flowMapQuery = liveQuery(
  queryOptions({ queryKey: ['flow-map'], queryFn: ({ signal }) => fetchFlowMap(signal) }),
  streamFed,
)

/** Loads move by the second: the stream says so once a minute; without it, every 5 seconds while the page is on screen. */
const everyFiveSeconds = fed(5_000)
const placesQuery = liveQuery(
  queryOptions({ queryKey: ['places'], queryFn: ({ signal }) => fetchPlaces(signal) }),
  everyFiveSeconds,
)

const faultsQuery = liveQuery(
  queryOptions({ queryKey: ['faults'], queryFn: ({ signal }) => fetchFaults(signal) }),
  fedMinutely(POLL_MS),
)

/** The limits and the changes: once a minute while the stream is not on time. */
const everyMinute = fed(60_000)

const flowShippedQuery = liveQuery(
  queryOptions({
    queryKey: ['flow-shipped'],
    queryFn: ({ signal }) => fetchShipped(shippedSearch(SHIPPED_DAY, Date.now(), ''), signal),
  }),
  everyMinute,
)
/** A finished stretch does not move: it is read once, and turns old only after an hour on screen. */
const DONE_OLD_MS = 3_600_000

/** Ages move between two reads: a figure turns old without one. */
const CLOCK_MS = 10_000

/**
 * A room's main read: while the server is newer than this bundle and there is no data the room stays on its skeleton and
 * takes the new bundle once it is in (`useScreen`); `note` says why it has nothing to show.
 */
function useMain<D>({ data, isPending, error }: { data: D | undefined; isPending: boolean; error: Error | null }) {
  const screen = useScreen({ data, isPending, error })
  return {
    query: { data, isError: screen === 'failed' },
    note: useScreenNote(screen, error),
    /** the last read failed, whether or not an older answer is still shown */
    missed: error !== null,
  }
}

/** What came out, as one reading: the head, the bar and the rows open the same answer. */
export function useCameOutReading(ask: ShippedAsk) {
  const now = useNow(CLOCK_MS)
  const feed = useShipped(ask)
  const { query, note } = useMain(feed)
  const first = query.data?.pages[0]
  const reading = readingOf({ data: first, isError: query.isError }, now, (model) => ({ at: model.at, value: model }))
  return { feed, reading, note }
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

/** The limit of this minute with its cure. */
const limitQuery = liveQuery(
  queryOptions({ queryKey: ['limit'], queryFn: ({ signal }) => fetchLimit(signal) }),
  everyMinute,
)

const bottleneckQuery = (at: string) =>
  liveQuery(
    queryOptions({ queryKey: ['bottleneck', at], queryFn: ({ signal }) => fetchBottleneck(at, signal) }),
    everyMinute,
  )

/** The hours the band under the clock of a window reads. */
const BAND_HOURS = { '24h': 26, '7d': 172, '14d': 340, '30d': 750 } as const satisfies Record<NowWindow, number>

export const bandHoursOf = (window: NowWindow): number => BAND_HOURS[window]

/** The limit of each past hour, as read; the clock builds its band from it. */
export function useLimitsReading(hours: number) {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useQuery(limitsQuery(hours))), now, (view) => ({
    at: view.readAt,
    value: view.limits,
  }))
}

function weekWords(model: TeamModel, rows: TeamRow[], id: string): string {
  const week = model.members.find((member) => member.member === id)?.listDollars.week ?? null
  if (week === null) return ''
  const budget = rows.find((row) => row.member === id)?.budget
  return [`$${format.number(week, { maximumFractionDigits: 2 })} this week at list price`, budget]
    .filter(Boolean)
    .join(' · ')
}

/** What a team member's week has cost at list price, and its share of the budget once the Team section warns of it. */
export function useBudgetReading(id: string) {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useTeam()), now, (model) => ({
    at: model.at,
    value: weekWords(model, teamRows(model, now), id),
  }))
}

export function useChangesReading(days: number) {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useQuery(changesQuery(days))), now, (view) => ({
    at: view.readAt,
    value: view.changes,
  }))
}

/** What was done in the stretch the Overview is asked about; `to` is no later than the reading that named it. */
export function useDoneReading(hours: Hours) {
  const now = useNow(CLOCK_MS)
  const query = shotState(
    useQuery(
      queryOptions({
        queryKey: ['done', hours.from, hours.to],
        queryFn: ({ signal }) => fetchDone(hours, signal),
        // `to` moves with each reading while the stretch holds the running hour: the lists stand while they are read again
        placeholderData: (previous, query) => (query?.queryKey[1] === hours.from ? previous : undefined),
      }),
    ),
  )
  return readingOf(query, now, (model) => ({ at: model.at, value: model }), DONE_OLD_MS)
}

/** One clock of the Overview's read, for the stretch around a change; null: that window is no longer kept. */
export function useClockAround(window: NowWindow | null) {
  const now = useNow(CLOCK_MS)
  const since = useAwaySince()
  const query = useQuery({ ...nowQuery(window ?? '24h', since), enabled: window !== null })
  // the clock alone: nothing here counts the agents at work
  return nowReadings(shotState(query), now, { data: undefined, isError: false }).clock
}

/** Takes an order back; the list and the clock are read again. */
export function useUndoOrder() {
  const client = useQueryClient()
  const undo = useMutation({
    mutationFn: sendUndo,
    onSuccess: (_, order) => {
      notify('success', { message: order.done })
      return client.invalidateQueries({ queryKey: ['changes'] })
    },
    onError: (error) => notify('error', { title: 'Not taken back', message: error.message }),
  })
  return { take: (order: Undo) => undo.mutate(order), busy: undo.isPending }
}

/** The figures Find lists its places with, from the reads the frame already keeps. */
export function useGoFigures(enabled: boolean) {
  const since = useAwaySince()
  const now = useQuery({ ...nowQuery('24h', since), enabled }).data
  const work = useQuery({ ...atWorkQuery, enabled }).data
  const documents = useLibrary('', enabled).data
  return {
    atWork: work?.agents.length ?? null,
    queued: now?.counts.queued ?? null,
    shipped: now?.counts.shipped ?? null,
    /** what holds it back, in the headline's words */
    limit: now?.limit?.words ?? null,
    asks: documents?.asks.length ?? null,
  }
}

/**
 * The head's figures: `/v1/now`, and `/v1/at-work` for the agents at work, so head and belt count from one answer. `missed`:
 * the last read of either failed, whether or not an older answer is still shown.
 */
function useHead(window: NowWindow, hours: Hours | null = null) {
  const now = useNow(CLOCK_MS)
  const since = useAwaySince()
  const { query, note, missed } = useMain(shotState(useQuery(nowQuery(window, since, hours))))
  const work = shotState(useQuery(atWorkQuery))
  return { now: nowReadings(query, now, work), note, missed: missed || work.error !== null, query, work, clock: now }
}

/** The head and the belt of the Overview. */
export function useNowReadings(window: NowWindow, hours: Hours | null = null) {
  const { now, note, query, work, clock } = useHead(window, hours)
  const yours = useYours()
  // the marks of the queued changes; the belt stands without them until it is read
  const queue = useQuery(queueQuery).data
  // an act of his on the change makes a stuck square amber
  return {
    now,
    belt: beltReading(query, work, actsOf(yours.data), clock, queue),
    stuck: stuckReading(work, clock),
    note,
  }
}

/**
 * What the rail and the phone's bar say without opening a page: broken, or an act of his that helps. The day of the head
 * (the Overview's own queries) and the forecast of the accounts. The faults are the head's `faults` and nothing else: the
 * Pulse's open incidents do not count.
 */
export function useFrameSignal() {
  const { now, missed } = useHead('24h')
  const clock = useNow(CLOCK_MS)
  const accounts = useMain(shotState(useAccounts()))
  const pool = readingOf(accounts.query, clock, (view) => ({ at: view.at, value: poolWords(view, new Date(clock)) }))
  const card = cardSignal(now.held, now.faults, pool, missed || accounts.missed, [now.atWork.state])
  const rail = railSignal(now.held, now.faults, now.atWork, pool, { head: missed, accounts: accounts.missed })
  return { ...card, ...rail }
}

/** "The week": read after an absence of `NOW_WEEK_AWAY_MS` and while the clock shows 7 days; else nothing is asked. */
export function useWeekReading(window: NowWindow) {
  const now = useNow(CLOCK_MS)
  const since = useAwaySince()
  const shown = window === '7d' || (since !== undefined && now - Date.parse(since) >= NOW_WEEK_AWAY_MS)
  const query = shotState(useQuery({ ...nowQuery('7d', since), enabled: shown }))
  return {
    shown,
    reading: readingOf(query, now, (model) => ({
      at: model.at,
      value: model.undertakings ? weekView(model.undertakings) : null,
    })),
  }
}

export function useAtWorkReading() {
  const now = useNow(CLOCK_MS)
  const { query, note } = useMain(shotState(useQuery(atWorkQuery)))
  return { reading: readingOf(query, now, (model) => ({ at: model.at, value: atWorkList(model, now) })), note }
}

/**
 * The picture of Flow, from the map, the agents at work, the Overview's own figures (so their sums are one) and who sees
 * what shipped, as old as the oldest of them. A hidden tab reads nothing for it.
 */
export function useFlowReading() {
  const now = useNow(CLOCK_MS)
  const since = useAwaySince()
  const enabled = useTabShown()
  const { query, note } = useMain(shotState(useQuery({ ...flowMapQuery, enabled })))
  const work = shotState(useQuery({ ...atWorkQuery, enabled }))
  const figures = shotState(useQuery({ ...nowQuery('24h', since), enabled }))
  const shipped = shotState(useQuery({ ...flowShippedQuery, enabled }))
  const map = readingOf(query, now, (model) => ({ at: model.at, value: model }))
  const agents = readingOf(work, now, (model) => ({ at: model.at, value: model }))
  const head = readingOf(figures, now, (model) => ({ at: model.at, value: model }))
  const seen = readingOf(shipped, now, (model) => ({
    at: model.at,
    value: { counts: model.counts, otherWork: model.otherWork },
  }))
  const reading = join(
    join(map, agents, (flow, stand) => ({ flow, stand })),
    joinSpare(head, seen, (factory, fan) => ({ factory, fan })),
    ({ flow, stand }, { factory, fan }) => flowPicture({ map: flow, work: stand, now: factory, seen: fan }, now),
  )
  return { reading, note }
}

const flowListQuery = (of: FlowListKey) =>
  liveQuery(
    queryOptions({ queryKey: ['flow-list', of], queryFn: ({ signal }) => fetchFlowList(of, signal) }),
    everyMinute,
  )
/** What one count of the picture counted. */
export function useFlowListReading(of: FlowListKey) {
  const now = useNow(CLOCK_MS)
  return readingOf(useQuery(flowListQuery(of)), now, (model) => ({ at: model.at, value: flowListView(model, now) }))
}

const standingQuery = (id: string) =>
  liveQuery(
    queryOptions({ queryKey: ['standing-agent', id], queryFn: ({ signal }) => fetchStanding(id, signal) }),
    everyMinute,
  )
/** A standing agent from near: its last shifts and its charter. */
export function useStandingReading(id: string) {
  const now = useNow(CLOCK_MS)
  return readingOf(useQuery(standingQuery(id)), now, (model) => ({
    at: model.at,
    value: {
      ...model,
      shifts: model.shifts.map((shift) => ({ ...shift, words: timeWords(shift.at, now) })),
    },
  }))
}

/** What is broken; `any`: something lasts or ended in the last day, which is when "Went wrong" has a place. */
export function useFaultReadings() {
  const now = useNow(CLOCK_MS)
  const query = shotState(useQuery(faultsQuery))
  return {
    cards: readingOf(query, now, (model) => ({ at: model.at, value: faultCards(model, now) })),
    wrong: readingOf(query, now, (model) => ({ at: model.at, value: wrongLines(model, now) })),
    any: (query.data?.faults.length ?? 0) > 0,
  }
}

/** The server's line of why so little runs, the same on the Overview, Limits and Work; absent until it is read. */
export function useWhy(): string | undefined {
  const since = useAwaySince()
  return useQuery(nowQuery('24h', since)).data?.why ?? undefined
}

/** The products nobody can use now: the names of `/v1/now`'s faults, the figure the card and the heading read. */
export function useDownProducts(): ReadonlySet<string> {
  const since = useAwaySince()
  return new Set(useQuery(nowQuery('24h', since)).data?.faults?.names ?? [])
}

/** The cards of the faults that hit one of a product's repos. */
export function useProductFaults(repos: readonly string[]) {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useQuery(faultsQuery)), now, (model) => ({
    at: model.at,
    value: faultCards(model, now).filter((card) => card.projects.some((project) => repos.includes(project))),
  }))
}

/** The cards of the faults that hit one project. */
export function useProjectFaults(project: string) {
  return useProductFaults([project])
}

/** The meters of the Overview: the same figures as the Machines room, from the same read. */
export function useLoadReadings() {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useQuery(placesQuery)), now, (model) => ({
    at: model.at,
    value: overviewLoads(model, now),
  }))
}

// the host's history and the MacBook (an ssh call) change slowly and cost more to read
const everyHalfMinute = fed(30_000)

const hostQuery = liveQuery(
  queryOptions({ queryKey: ['host'], queryFn: ({ signal }) => fetchHost(signal) }),
  everyHalfMinute,
)
const macbookQuery = liveQuery(
  queryOptions({ queryKey: ['macbook-mode'], queryFn: ({ signal }) => fetchMacbookMode(signal) }),
  everyHalfMinute,
)

/** One place's page: its card out of the places; null in the value: no place of this address. */
export function usePlaceReading(address: string) {
  const now = useNow(CLOCK_MS)
  const { query, note } = useMain(shotState(useQuery(placesQuery)))
  return {
    reading: readingOf(query, now, (model) => ({ at: model.at, value: { view: placeView(model, address, now) } })),
    note,
  }
}

export function useMiniChecksReading() {
  const now = useNow(CLOCK_MS)
  const { query } = useMain(shotState(useMachineUse(24)))
  return readingOf(query, now, (model) => ({ at: model.at, value: miniChecks(model) }))
}

export function useGithubReadsReading() {
  const now = useNow(CLOCK_MS)
  const { query } = useMain(shotState(useQuery(hostQuery)))
  return readingOf(query, now, (model) => ({ at: model.at, value: { reads: readsView(model, now) } }))
}

export function useMacbookReading() {
  const now = useNow(CLOCK_MS)
  const { query } = useMain(shotState(useQuery(macbookQuery)))
  return readingOf(query, now, (model) => ({ at: model.at, value: macbookView(model, now) }))
}

/** The switch: every change answers with a toast that sets the mode it was. */
export function useMacbookSwitch() {
  const client = useQueryClient()
  const store = useMutation({
    mutationFn: (mode: MacbookMode) => setMacbookMode(mode),
    onSuccess: (model) => {
      client.setQueryData(['macbook-mode'], model)
      return Promise.all([
        client.invalidateQueries({ queryKey: ['places'] }),
        client.invalidateQueries({ queryKey: ['changes'] }),
      ])
    },
    onError: (error) => notify('error', { title: 'The MacBook was not switched', message: error.message }),
  })
  return {
    busy: store.isPending,
    change: (mode: MacbookMode, was: MacbookMode | null) =>
      store.mutate(mode, {
        onSuccess: (model) => {
          if (!model.changed) return
          notify('success', {
            message: `MacBook: ${MODE_WORDS[mode]}`,
            key: 'macbook-mode',
            ...(was === null ? {} : { undo: { revert: () => store.mutate(was) } }),
          })
        },
      }),
  }
}

export function usePlacesReading() {
  const now = useNow(CLOCK_MS)
  const { query, note } = useMain(shotState(useQuery(placesQuery)))
  return { reading: readingOf(query, now, (model) => ({ at: model.at, value: placesView(model, now) })), note }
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

// The Impact page's reads, sealed like every room's.

/** The server may answer the finders from an answer of some minutes. */
const FINDERS_OLD_MS = 15 * 60_000

/** The counts of the window by who sees a change, and the changes of the part that is open (`seenBy`; empty: none). */
export function useInsightsReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useQuery(insightsQuery)), now, (model) => ({
    at: model.at,
    value: model.insights.map(insightCard),
  }))
}

/** The products a chat can be started for; undefined while not read, so the command then names none. */
export function useChatProducts() {
  return useThreads().data?.on
}

/** "Not useful": the rule stays quiet for that product until the figure is half as bad again. */
export function useNotUseful() {
  const client = useQueryClient()
  const write = useMutation({
    mutationFn: setInsightNotUseful,
    onSuccess: () => {
      notify('success', { message: 'Quiet until the figure is half as bad again.' })
      return client.invalidateQueries({ queryKey: insightsQuery.queryKey })
    },
    onError: (error) => notify('error', { title: 'Not stored', message: error.message }),
  })
  return { busy: write.isPending, dismiss: (id: number) => write.mutate(id) }
}

export function useWentReading(by: WentBy) {
  const now = useNow(CLOCK_MS)
  // the shares come from another read with its own age, which the rows say themselves
  const week = shotState(useWeekSpend())
  const spend = week.data?.unavailable === null ? week.data : null
  const quota = quotaNote(
    {
      at: spend?.generatedAt ?? null,
      old: spend !== null && isOld(spend.generatedAt, now, SPEND_OLD_AFTER_MS),
      failed: week.isError || (week.data !== undefined && week.data.unavailable !== null),
    },
    (at) => timeWords(at, now),
  )
  return readingOf(shotState(useQuery(shipWentQuery)), now, (model) => ({
    at: model.to,
    value: { ...wentOf(model, by, spend), quota },
  }))
}

export function useDecisionsReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useQuery(decisionResultsQuery)), now, (model) => ({
    at: model.at,
    value: { lines: decisionLines(model), noFigure: noFigureWords(model) },
  }))
}

/** What had to be done twice over the last week. */
export function useTwiceReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useQuery(fixFollowQuery(7))), now, (model) => ({
    at: model.at,
    value: twiceOf(model),
  }))
}

export function useHelpersReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(
    shotState(useQuery(impactFindersQuery)),
    now,
    (model) => ({ at: model.at, value: helpersOf(model) }),
    FINDERS_OLD_MS,
  )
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

/** What there is to look at; after an absence, what came out in it. */
export function useLookAtReading() {
  const now = useNow(CLOCK_MS)
  const since = useAwaySince()
  return readingOf(shotState(useLookAtQuery(since ? { since } : {})), now, (model) => ({ at: model.at, value: model }))
}

export function useYoursReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useYours()), now, (model) => ({
    // a list the factory cannot check is as old as its last check
    at: model.blindSince ?? model.asOf,
    value: yoursOf(model, now),
  }))
}

export function useSettledReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useSettled()), now, (model) => ({ at: model.asOf, value: model }))
}

/** The list as admission's newest look left it; old where that look is, not read where there was none. */
export function useQueueReading() {
  const now = useNow(CLOCK_MS)
  const { query, note } = useMain(shotState(useQuery(queueQuery)))
  const data = query.data
  const reading =
    data === undefined
      ? query.isError
        ? FAILED
        : LOADING
      : seal(data.look.state === 'unread' ? null : data, {
          at: data.look.readAt,
          old: data.look.state === 'old' || isOld(data.at, now),
        })
  return {
    reading,
    unread: data?.look.state === 'unread',
    note,
    /** what the filters offer, whatever the age of the reading */
    products: data?.products ?? [],
    reasons: data ? reasonOptions(data) : [],
  }
}

/** The repos of some products; a product's own name stands for a repo where the products were not read. */
export function useReposOf(products: readonly string[]): ReadonlySet<string> {
  const live = useQuery(productsLiveQuery)
  const held = (live.data?.products ?? []).filter((one) => products.includes(one.product))
  return new Set([...products, ...held.flatMap((one) => one.repos.map((repo) => repo.repo))])
}

/** The product a repo belongs to; the repo's name where the products were not read, as a product mostly bears it. */
export async function productOfRepo(repo: string): Promise<string> {
  const live = await queryClient.query(productsLiveQuery).catch(() => null)
  return live?.products.find((one) => one.repos.some((held) => held.repo === repo))?.product ?? repo
}

/** How a part of Work was read; `old` and `failed` are said beside what they cover. */
export interface PartRead {
  state: 'loading' | 'live' | 'old' | 'failed'
  readAt: string | null
  note: string | undefined
}

const partOf = (
  data: unknown,
  readAt: string | null,
  old: boolean,
  failed: boolean,
  note: string | undefined,
): PartRead =>
  data === undefined
    ? { state: failed ? 'failed' : 'loading', readAt: null, note }
    : { state: old ? 'old' : 'live', readAt, note }

/**
 * Work's reads: the agents at work, the queue, what waits for him, what closed in the last day and the day's figures.
 * The first two are the page's parts, each with its own age; a failed one gives no rows and says so.
 */
export function useWorkList() {
  const now = useNow(CLOCK_MS)
  const since = useAwaySince()
  const agents = useMain(shotState(useQuery(atWorkQuery)))
  const queue = useMain(shotState(useQuery(queueQuery)))
  const yours = useYours()
  const flow = useFlow()
  const day = useQuery(nowQuery('24h', since))
  const work = agents.query.data
  const line = queue.query.data
  const closed: ClosedRow[] = flow.data
    ? workRows(flow.data, now, true)
        .filter((row) => row.state === 'closed')
        .map((row) => ({
          id: row.id,
          number: row.number,
          title: row.title,
          project: row.project,
          since: row.since,
          why: row.reason ? (WHY_WORDS[row.reason] ?? '') : '',
        }))
    : []
  return {
    items: workItems({ work, queue: line, matters: yours.data?.matters ?? [], closed }, now),
    agents: partOf(
      work,
      work?.at ?? null,
      work !== undefined && isOld(work.at, now),
      agents.query.isError,
      agents.note,
    ),
    queue: partOf(
      line,
      line?.look.readAt ?? null,
      line !== undefined && (line.look.state === 'old' || isOld(line.at, now)),
      queue.query.isError,
      queue.note,
    ),
    /** admission has not looked since the server started: there is no line to show yet */
    unread: line?.look.state === 'unread',
    counts: line?.counts ?? null,
    /** the reads beside the two parts that failed, in words */
    missing: [yours.isError ? 'Yours was not read' : null, flow.isError ? 'What closed was not read' : null],
    shipped: day.data?.counts.shipped24h ?? null,
    queuedSeries: (day.data?.buckets ?? []).map((bucket) => ({ at: new Date(bucket.from), queued: bucket.queued })),
  }
}

/** The line above the list: how long the filed work lasts. */
export function useLastsReading() {
  const now = useNow(CLOCK_MS)
  return readingOf(shotState(useRunway()), now, (model) => ({ at: model.at, value: lastsWords(model) }))
}

/** The server keeps an answer for two minutes, so this figure turns old later than a polled one. */
const WAY_OLD_MS = 5 * 60_000

/** Delivery's one read, once a minute. */
const wayQuery = (window: WayWindow) =>
  liveQuery(
    queryOptions({
      queryKey: ['way', window],
      queryFn: ({ signal }) => fetchWay(window, signal),
      placeholderData: keepPreviousData,
    }),
    fed(60_000),
  )

/** Delivery's figures; another window keeps those on screen until its own arrive. */
export function useWayReading(window: WayWindow) {
  const now = useNow(CLOCK_MS)
  const { query, note } = useMain(shotState(useQuery(wayQuery(window))))
  return { reading: readingOf(query, now, (model) => ({ at: model.at, value: model }), WAY_OLD_MS), note }
}

const WHY = 'Build it next, from the Console'

/** A change stands next (or no longer) in the line as read, ahead of the server's word. */
export function markBuiltNext(client: QueryClient, issue: string, on: boolean) {
  client.setQueryData(queueQuery.queryKey, (model) =>
    model?.entries
      ? {
          ...model,
          entries: model.entries.map((entry) =>
            entry.issue === issue
              ? { ...entry, next: on ? { at: new Date().toISOString(), auto: false, why: WHY } : null }
              : entry,
          ),
        }
      : model,
  )
}

/**
 * "Build it next" and its Undo. The row says so at once; a refusal takes it back and says why. A second click while the
 * first is on its way does nothing, and the server keeps one entry however often it is asked.
 */
export function useBuildNext(issue: string, title: string) {
  const client = useQueryClient()
  const mark = (on: boolean) => markBuiltNext(client, issue, on)
  const mutationKey = ['queue-next', issue]
  const write = useMutation({
    mutationKey,
    mutationFn: (on: boolean) => (on ? putQueueNext(issue, WHY) : dropQueueNext(issue)),
    onMutate: async (on) => {
      await client.cancelQueries({ queryKey: queueQuery.queryKey })
      mark(on)
    },
    onError: (error, on) => {
      mark(!on)
      notify('error', { title: on ? 'It was not put next' : 'It was not taken back', message: error.message })
    },
    onSuccess: (_reply, on) => {
      if (on)
        notify('success', {
          message: `${title} is built next.`,
          key: `queue-next-${issue}`,
          undo: { revert: () => write.mutate(false) },
        })
    },
    onSettled: () =>
      Promise.all(
        [queueQuery.queryKey, limitQuery.queryKey, ['bottleneck']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  })
  // asked of the client, which knows of the write at once: the button is disabled only by the next paint, and the second
  // click of a double-click can come before it
  const act = (on: boolean) => {
    if (client.isMutating({ mutationKey }) === 0) write.mutate(on)
  }
  return { busy: write.isPending, put: () => act(true), undo: () => act(false) }
}

/** The line under the head of the Overview: the cure of the limit. */
export function useCureReading() {
  const now = useNow(CLOCK_MS)
  const query = shotState(useQuery(limitQuery))
  return readingOf(query, now, (model) => ({ at: model.at, value: model }))
}

/** The title of the Issue put first, when the queue's newest look names one. */
export function useFirstInLine(except: string) {
  const query = shotState(useQuery(queueQuery))
  return query.data?.entries?.find((entry) => entry.next !== null && entry.issue !== except)?.title ?? null
}

export function useBottleneckReading(at: string) {
  const now = useNow(CLOCK_MS)
  const { query, note } = useMain(shotState(useQuery(bottleneckQuery(at))))
  return { reading: readingOf(query, now, (model) => ({ at: model.at, value: model })), note }
}

/** Where the checks of the mini's last day stayed, by their reason. */
export function useStayedReading() {
  const now = useNow(CLOCK_MS)
  const query = shotState(useMachineUse(24))
  return readingOf(query, now, (model) => ({ at: model.at, value: model.miniCauses }))
}

/** "3 places until 08:00" and its Undo, and the answer to the question about lending. */
export function useLimitActs(project: string) {
  const client = useQueryClient()
  const settled = () =>
    Promise.all(
      [['bottleneck'], limitQuery.queryKey, queueQuery.queryKey].map((queryKey) =>
        client.invalidateQueries({ queryKey }),
      ),
    )
  const failed = (title: string) => (error: Error) => notify('error', { title, message: error.message })
  const places = useMutation({
    mutationFn: (set: { places: number; until: string } | null) =>
      set ? putQueuePlaces(project, set.places, set.until) : dropQueuePlaces(project),
    onError: failed('The places did not change'),
    onSettled: settled,
  })
  const lend = useMutation({
    mutationFn: (on: boolean) => putQueueLend(project, on),
    onError: failed('Your answer was not stored'),
    onSettled: settled,
  })
  return {
    busy: places.isPending || lend.isPending,
    setPlaces: (count: number, until: string) => places.mutate({ places: count, until }),
    clearPlaces: () => places.mutate(null),
    answer: (on: boolean) => lend.mutate(on),
  }
}
