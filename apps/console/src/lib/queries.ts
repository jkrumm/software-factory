import { keepPreviousData, QueryCache, QueryClient, useQuery } from '@tanstack/react-query'
import type { ChainModel, FlowTrendSeries } from '@software-factory/contract'
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister'
import {
  ApiError,
  ShapeError,
  fetchAccounts,
  fetchArtifact,
  fetchArtifacts,
  fetchCapacityLoop,
  fetchChain,
  fetchCollections,
  fetchDecision,
  fetchErrands,
  fetchFlow,
  fetchFlowTrend,
  fetchFinders,
  fetchJudgments,
  fetchFriction,
  fetchHost,
  fetchIssue,
  fetchIssueCards,
  fetchKpis,
  fetchSeats,
  fetchMachine,
  fetchMachines,
  fetchNeeds,
  fetchPulse,
  fetchProjectDigests,
  fetchProjectHygiene,
  fetchProjectIndex,
  fetchProjectPage,
  fetchProjectPlan,
  fetchProjectSetup,
  fetchSince,
  fetchThroughput,
  onNewerServer,
} from './api.ts'
import { useLive } from './live.ts'
import { pollEvery, pollUnlessMissing } from './policy.ts'
import { retryDelay, retryNetworkError } from './restart.ts'
import { checkForUpdate } from './update.ts'

// an answer with fields this bundle does not know is read as it is, and the new bundle is fetched in the background
onNewerServer(checkForUpdate)

const DAY_MS = 24 * 60 * 60 * 1000
export const SNAPSHOT_MAX_AGE_MS = 7 * DAY_MS

/** gcTime is not below the snapshot's maxAge: a persisted query must outlive the page to be restored. */
export const queryClient = new QueryClient({
  // a shape mismatch is the server being newer than this bundle: look for the new bundle now instead of retrying
  queryCache: new QueryCache({
    onError: (error) => {
      if (error instanceof ShapeError) checkForUpdate()
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      gcTime: SNAPSHOT_MAX_AGE_MS,
      // a server restart is waited out: a network error is retried with backoff for as long as the restart window is open
      retry: (count, error) => retryNetworkError(error) || (!(error instanceof ShapeError) && count < 1),
      retryDelay,
    },
  },
})

export const persister = createSyncStoragePersister({ storage: window.localStorage, key: 'console-snapshot' })

/** Resolves when the tab is on screen (at once when it already is): a hidden tab that reloads must not read the band. */
function untilVisible(signal: AbortSignal): Promise<void> {
  if (document.visibilityState === 'visible') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onChange = () => {
      if (document.visibilityState !== 'visible') return
      cleanup()
      resolve()
    }
    const onAbort = () => {
      cleanup()
      reject(signal.reason)
    }
    const cleanup = () => {
      document.removeEventListener('visibilitychange', onChange)
      signal.removeEventListener('abort', onAbort)
    }
    document.addEventListener('visibilitychange', onChange)
    signal.addEventListener('abort', onAbort)
  })
}

/**
 * The "Since you were here" band. Reading it moves the server's visit marker, so only the Needs-you screen mounts this.
 * It does not poll and the stream's changes never refetch it (a tab left open would keep the visit alive for ever): it loads when the screen opens and when the window gets focus, and only while the tab is on screen (a hidden tab that reloads after a deploy waits).
 * A refetch inside the visit returns the same band. Never persisted (`SNAPSHOT_EXCLUDED` in `main.tsx`).
 */
export function useSince() {
  return useQuery({
    queryKey: ['since'],
    queryFn: async ({ signal }) => {
      await untilVisible(signal)
      return fetchSince(signal)
    },
    refetchOnWindowFocus: true,
  })
}

/**
 * The project digests: the factory makes one every few hours, but the counts on each are read now, so the strip is read once
 * a minute. A server without the route (404) just has no strip.
 */
export function useProjectDigests() {
  return useQuery({
    queryKey: ['project-digests'],
    queryFn: ({ signal }) => fetchProjectDigests(signal),
    refetchInterval: 60_000,
    retry: (count, error) =>
      retryNetworkError(error) || (!(error instanceof ApiError && error.status === 404) && count < 1),
  })
}

/** An unknown project (404) is not retried: its page says so. */
const retryUnlessMissing = (count: number, error: Error) =>
  retryNetworkError(error) || (!(error instanceof ApiError && error.status === 404) && count < 1)

/** Every project with its counts and its newest hygiene pass. */
export const projectIndexQuery = {
  queryKey: ['project-index'],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchProjectIndex(signal),
}

export function useProjectIndex() {
  const live = useLive()
  return useQuery({ ...projectIndexQuery, refetchInterval: pollEvery(live) })
}

/** One project's page, its plan rows and its hygiene: the route's loader warms them, the hooks keep them current. */
const projectPageQuery = (name: string) => ({
  queryKey: ['project-page', name],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchProjectPage(name, signal),
})
const projectPlanQuery = (name: string) => ({
  queryKey: ['project-plan', name],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchProjectPlan(name, signal),
})
const projectHygieneQuery = (name: string) => ({
  queryKey: ['project-hygiene', name],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchProjectHygiene(name, signal),
})

const projectSetupQuery = (name: string) => ({
  queryKey: ['project-setup', name],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchProjectSetup(name, signal),
})

export function useProjectSetup(name: string) {
  return useQuery({ ...projectSetupQuery(name), retry: retryUnlessMissing })
}

export function useProjectPage(name: string) {
  const live = useLive()
  return useQuery({ ...projectPageQuery(name), retry: retryUnlessMissing, refetchInterval: pollEvery(live) })
}

export function useProjectPlan(name: string) {
  const live = useLive()
  return useQuery({ ...projectPlanQuery(name), retry: retryUnlessMissing, refetchInterval: pollEvery(live) })
}

export function useProjectHygiene(name: string) {
  const live = useLive()
  return useQuery({ ...projectHygieneQuery(name), retry: retryUnlessMissing, refetchInterval: pollEvery(live) })
}

/** The tabs of a project's page; each has its own address (`/projects/<name>/<tab>`, the first screen is the project's own address) and reads only its own data. */
export const PROJECT_TABS = ['work', 'plan', 'shipped', 'hygiene', 'setup'] as const
export type ProjectTab = (typeof PROJECT_TABS)[number]

/** Warms the page of a project, which every tab reads, on a hover or a focus of a link to it. */
export function prefetchProject(name: string): void {
  void queryClient.prefetchQuery({ ...projectPageQuery(name), staleTime: PREFETCH_STALE_MS })
}

/** Warms what the first screen of a project reads beside its page: the plan's next rows and the hygiene's red probes. */
export function prefetchProjectOverview(name: string): void {
  const staleTime = PREFETCH_STALE_MS
  prefetchProject(name)
  void queryClient.prefetchQuery({ ...projectPlanQuery(name), staleTime })
  void queryClient.prefetchQuery({ ...projectHygieneQuery(name), staleTime })
}

/** Warms the data of one tab. */
export function prefetchProjectTab(name: string, tab: ProjectTab): void {
  const staleTime = PREFETCH_STALE_MS
  prefetchProject(name)
  if (tab === 'plan') void queryClient.prefetchQuery({ ...projectPlanQuery(name), staleTime })
  if (tab === 'hygiene') void queryClient.prefetchQuery({ ...projectHygieneQuery(name), staleTime })
  if (tab === 'setup') void queryClient.prefetchQuery({ ...projectSetupQuery(name), staleTime })
  if (tab === 'work') void queryClient.prefetchQuery({ ...flowQuery, staleTime })
}

/** The options of the two first-screen queries, shared by the hooks and by the prefetch at boot. */
export const needsQuery = { queryKey: ['needs'], queryFn: ({ signal }: { signal: AbortSignal }) => fetchNeeds(signal) }
export const flowQuery = { queryKey: ['flow'], queryFn: ({ signal }: { signal: AbortSignal }) => fetchFlow(signal) }
const pulseQuery = { queryKey: ['pulse'], queryFn: ({ signal }: { signal: AbortSignal }) => fetchPulse(signal) }

export function usePulse() {
  const live = useLive()
  // oxlint-disable-next-line basalt/data-primitive -- every query of this client polls with pollEvery; liveQuery needs createQueryClient
  return useQuery({ ...pulseQuery, refetchInterval: pollEvery(live) })
}

/** A query polls every 15 s while the stream is not open, and once a minute as a safety while it is. */
export function useNeeds() {
  const live = useLive()
  return useQuery({ ...needsQuery, refetchInterval: pollEvery(live) })
}

export function useFlow() {
  const live = useLive()
  return useQuery({ ...flowQuery, refetchInterval: pollEvery(live) })
}

/** The flow trend of one window and bucket; a minute is finer than the hourly buckets it plots. */
export function useFlowTrend(window: FlowTrendSeries['window'], bucket: FlowTrendSeries['bucket']) {
  return useQuery({
    queryKey: ['flow-trend', window, bucket],
    queryFn: ({ signal }) => fetchFlowTrend(window, bucket, signal),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  })
}

/** The answer's own timestamp changes on every request; the graph is rebuilt only when what it draws changes. */
const withoutStamp = ({ at: _at, ...model }: ChainModel) => model

/** The chain's options, shared by the hook and by the route's preload. */
export const chainQuery = { queryKey: ['chain'], queryFn: ({ signal }: { signal: AbortSignal }) => fetchChain(signal) }

/** The dependency chain across projects. */
export function useChain() {
  const live = useLive()
  return useQuery({
    ...chainQuery,
    select: withoutStamp,
    refetchInterval: pollEvery(live),
  })
}

/** The KPIs of the last `days` days. */
export function useKpis(days: number) {
  const live = useLive()
  return useQuery({
    queryKey: ['kpis', days],
    queryFn: ({ signal }) => fetchKpis(days, signal),
    refetchInterval: pollEvery(live),
  })
}

/** The light-seat and cheap-reviewer gates' figures over the last `days` days. */
export function useSeats(days: number) {
  const live = useLive()
  return useQuery({
    queryKey: ['seats', days],
    queryFn: ({ signal }) => fetchSeats(days, signal),
    refetchInterval: pollEvery(live),
  })
}

/** What the capacity loop did over the last `days` days. */
export function useCapacityLoop(days: number) {
  const live = useLive()
  return useQuery({
    queryKey: ['capacity-loop', days],
    queryFn: ({ signal }) => fetchCapacityLoop(days, signal),
    refetchInterval: pollEvery(live),
  })
}

/** The host's memory and CPU by class, the leads' hours and the improvement findings over the last `hours` hours. */
export function useThroughput(hours: number) {
  const live = useLive()
  return useQuery({
    queryKey: ['throughput', hours],
    queryFn: ({ signal }) => fetchThroughput(hours, signal),
    refetchInterval: pollEvery(live),
  })
}

/** The friction counts of the last `days` days. */
export function useFriction(days: number) {
  const live = useLive()
  return useQuery({
    queryKey: ['friction', days],
    queryFn: ({ signal }) => fetchFriction(days, signal),
    refetchInterval: pollEvery(live),
  })
}

/** Every finder the loops file for with its figure, verdicts and cost, muted ones first. */
export function useFinders() {
  const live = useLive()
  return useQuery({
    queryKey: ['finders'],
    queryFn: ({ signal }) => fetchFinders(signal),
    refetchInterval: pollEvery(live),
  })
}

/** What became of each judge's answers over the last `days` days. */
export function useJudgments(days: number) {
  const live = useLive()
  return useQuery({
    queryKey: ['judgments', days],
    queryFn: ({ signal }) => fetchJudgments(days, signal),
    refetchInterval: pollEvery(live),
  })
}

/** Each account's newest reading: the weekly figure first, the 5-hour window where the account has one. A reading is not a change in the stream, so it polls whether or not the stream is open. */
export function useAccounts() {
  return useQuery({
    queryKey: ['accounts'],
    queryFn: ({ signal }) => fetchAccounts(signal),
    refetchInterval: pollEvery(false),
  })
}

/** The host's load and swap. A reading is not a change in the stream, so it polls whether or not the stream is open. */
export function useMachine() {
  return useQuery({
    queryKey: ['machine'],
    queryFn: ({ signal }) => fetchMachine(signal),
    refetchInterval: pollEvery(false),
  })
}

const machinesQuery = {
  queryKey: ['machines'],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchMachines(signal),
}

/** The machines that run work. A reading is not a change in the stream, so it polls. */
export function useMachines() {
  // oxlint-disable-next-line basalt/data-primitive -- every query of this client polls with pollEvery; liveQuery needs createQueryClient
  return useQuery({ ...machinesQuery, refetchInterval: pollEvery(false) })
}

/** The host's last 24 hours and busiest processes. Polls every 30 s; a server without the route (404) just has no history. */
export function useHost() {
  return useQuery({
    queryKey: ['host'],
    queryFn: ({ signal }) => fetchHost(signal),
    refetchInterval: 30_000,
    retry: (count, error) =>
      retryNetworkError(error) || (!(error instanceof ApiError && error.status === 404) && count < 1),
  })
}

/** Every Issue card, open and closed (550 KB at 500 Issues): what the command palette searches. */
const issueCardsQuery = {
  queryKey: ['issue-cards'],
  staleTime: 0,
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchIssueCards(signal),
}
const artifactListQuery = {
  queryKey: ['artifact-list'],
  staleTime: 0,
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchArtifacts(signal),
}
export const collectionListQuery = {
  queryKey: ['artifact-collections'],
  staleTime: 0,
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchCollections(signal),
}

/**
 * What the command palette searches. Only an open palette observes them (`enabled`), so the stream never refetches 550 KB
 * of cards behind a closed one; `prefetchPalette` fills the cache when the page is idle, and an open palette shows that at
 * once and refreshes it.
 */
export function useIssueCards(enabled: boolean) {
  return useQuery({ ...issueCardsQuery, enabled })
}

export function usePaletteArtifacts(enabled: boolean) {
  return useQuery({ ...artifactListQuery, enabled })
}

/** The artifacts index: the same list the palette searches, kept current by the stream. */
export function useArtifactList() {
  return useQuery(artifactListQuery)
}

/** The collections of artifacts, pinned first: the Artifacts page's cards and a collection's own page. */
export function useCollectionList() {
  return useQuery(collectionListQuery)
}

export function prefetchPalette(): void {
  void queryClient.prefetchQuery({ ...issueCardsQuery, staleTime: PREFETCH_STALE_MS })
  void queryClient.prefetchQuery({ ...artifactListQuery, staleTime: PREFETCH_STALE_MS })
}

/** The open Issues' cards (a twentieth of the palette's list): enough for the title of the Issue a waiting item belongs to. */
export function useOpenIssueCards() {
  const live = useLive()
  return useQuery({
    queryKey: ['issue-cards', 'open'],
    queryFn: ({ signal }) => fetchIssueCards(signal, 'open'),
    refetchInterval: pollEvery(live),
  })
}

/** A prefetched answer (a hover, a focus) is good for this long: opening the item within it shows it with no wait. */
export const PREFETCH_STALE_MS = 30_000

/** The detail of one item that waits: the same invalidation as the lists, so an answer elsewhere shows at once. */
const decisionQuery = (id: string) => ({
  queryKey: ['decision', id],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchDecision(id, signal),
})

export function useDecision(id: string) {
  const live = useLive()
  return useQuery({ ...decisionQuery(id), refetchInterval: pollEvery(live) })
}

export function useErrands() {
  const live = useLive()
  return useQuery({
    queryKey: ['errands'],
    queryFn: ({ signal }) => fetchErrands(signal),
    refetchInterval: pollEvery(live),
  })
}

/** One artifact revision (the latest when `revision` is undefined). */
export const artifactQuery = (id: string, revision?: number) => ({
  queryKey: ['artifact', id, revision ?? 'latest'],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchArtifact(id, revision, signal),
})

/** One artifact revision; polls like the lists. */
export function useArtifact(id: string, revision?: number, enabled = true) {
  const live = useLive()
  return useQuery({ ...artifactQuery(id, revision), enabled, refetchInterval: pollEvery(live) })
}

/** One Issue's page, by number or ref. */
const issueQuery = (id: string) => ({
  queryKey: ['issue', id],
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchIssue(id, signal),
})

/** One Issue's page; polls like the lists. An unknown Issue (404) is not retried and not polled. */
export function useIssue(id: string) {
  const live = useLive()
  return useQuery({
    ...issueQuery(id),
    retry: (count, error) =>
      retryNetworkError(error) || (!(error instanceof ApiError && error.status === 404) && count < 1),
    refetchInterval: (query) =>
      pollUnlessMissing(live, query.state.error instanceof ApiError ? query.state.error.status : null),
  })
}

/** Warms what opening a Decision, an artifact or an Issue reads, on a hover or a focus: the page then opens on data. */
export function prefetchDetail(kind: 'decision' | 'artifact' | 'issue', id: string): void {
  const staleTime = PREFETCH_STALE_MS
  if (kind === 'decision') void queryClient.prefetchQuery({ ...decisionQuery(id), staleTime })
  else if (kind === 'artifact') void queryClient.prefetchQuery({ ...artifactQuery(id), staleTime })
  else void queryClient.prefetchQuery({ ...issueQuery(id), staleTime })
}
