import { lastChangeAt } from './stream-health.ts'
import {
  ChangesView,
  LimitsView,
  AccountModeAnswer,
  AgentsModel,
  type AccountModeBody,
  AccountsView,
  ArtifactChanges,
  ArtifactDetail,
  CapacityLoopModel,
  ArtifactList,
  ArtifactReply,
  ArtifactSearch,
  ChainModel,
  CollectionList,
  CollectionReply,
  DecisionReply,
  DecisionChangeReply,
  DecisionView,
  ErrandList,
  DeskPushReply,
  ErrandApproveReply,
  ErrandCheckReply,
  ErrandPushReply,
  ErrandReply,
  ErrandView,
  GateAnswer,
  MatterLaterReply,
  PermissionReply,
  ProductModel,
  ProductsModel,
  ErrorBody,
  FaultsModel,
  FlowListModel,
  type FlowListKey,
  FlowMapModel,
  FlowModel,
  FlowTrendSeries,
  FindersModel,
  DecisionResultsModel,
  FixFollowModel,
  InsightReply,
  InsightsModel,
  ShipSplitModel,
  FrictionModel,
  PlanRoadmapModel,
  ProductsLiveModel,
  PlanWordsModel,
  PlanGraphModel,
  ProjectHygieneModel,
  ProjectIndexModel,
  ProjectPageModel,
  ProjectPlanModel,
  ProjectSetupModel,
  KpiModel,
  LeftModel,
  ArtifactPlansView,
  LibraryModel,
  LookAtModel,
  LookedAnswer,
  ResolvedView,
  MachineModel,
  MachinesModel,
  PlacesModel,
  HostHistoryModel,
  MacbookModeModel,
  type MacbookMode,
  MachineUseModel,
  MarkList,
  type MarkListState,
  NeedsModel,
  NowModel,
  DoneModel,
  EndedDaysModel,
  EndedModel,
  AtWork,
  QueueListModel,
  QueueNextReply,
  type NowWindow,
  ShippedModel,
  WayModel,
  type WayWindow,
  YoursModel,
  BottleneckModel,
  CiProductsModel,
  LimitNowReply,
  QueueLendReply,
  QueuePlacesReply,
  PulseModel,
  ReadIssueCards,
  ReadIssueDetail,
  StandingAgentModel,
  SignalAck,
  SignalDismissed,
  SinceVisit,
  SettledModel,
  TeamModel,
  ThroughputModel,
  IssueSpans,
  SessionScreen,
  LeadChanges,
  NoteAnswer,
  SessionStory,
  ThreadMarkView,
  ThreadFileView,
  type ThreadPoints,
  ThreadMessageView,
  ThreadRetryView,
  ThreadNotesView,
  ThreadNoteVersionsView,
  ThreadRhythmView,
  ThreadSeatSetView,
  ThreadTiersView,
  type ChatEffort,
  type ChatTier,
  ThreadToldView,
  ThreadStopView,
  ThreadSplitView,
  ThreadOwnerSaidView,
  type ThreadOwnerSayBody,
  ThreadUnsaidView,
  ThreadView,
  FindView,
  ThreadJoinedView,
  ThreadUndoView,
  ThreadMovedView,
  ThreadNamedView,
  PlanSlateAnswer,
  LeadVerbAnswer,
  ThreadsView,
  ENDED_CHAT_DAYS,
  ThreadFindView,
  type ThreadAbout,
  type ShortOrderBody,
  ShortOrderView,
  WeekSpendModel,
} from '@software-factory/contract'
import { z } from 'zod'
import type { Undo } from './changes.ts'
import type { LeftOf } from './left.ts'
import { ARTIFACT_PAGE, artifactsAfter } from './artifacts.ts'
import type { ImageTarget, VERDICT_WORDS } from './artifact.ts'
import { isNetworkError, markFailing, markRecovered } from './restart.ts'
import { collect } from './batch.ts'
import { clientHeaders } from './client.ts'

let newerServer: (() => void) | undefined

/** What happens when an answer carries fields this bundle does not know: the app asks for the new bundle (`queries/client.ts`). */
export function onNewerServer(handler: () => void): void {
  newerServer = handler
}

/** A non-2xx answer of the API. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    /** what the API said about it (`ErrorBody.error`), when it said anything */
    readonly detail: string | null = null,
  ) {
    super(detail ?? `${path} answered ${status}`)
    this.name = 'ApiError'
  }
}

/**
 * A failed read that says the server is gone: no answer at all, or a 5xx. A 4xx is the server answering (a missing record is a
 * 404), and a shape mismatch is an answer too, so neither says Offline.
 */
export const isOfflineFailure = (error: unknown): boolean =>
  isNetworkError(error) || (error instanceof ApiError && error.status >= 500)

/** An answer that does not match the schema this bundle was built with: usually the server was deployed after this page loaded. */
export class ShapeError extends Error {
  constructor(
    readonly path: string,
    detail: string,
  ) {
    super(`${path} does not match the contract: ${detail}`)
    this.name = 'ShapeError'
  }
}

interface Issue {
  code: string
  path: readonly PropertyKey[]
  /** of a discriminated union that no member matched */
  discriminator?: string
}

interface Schema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false; error: { issues: readonly Issue[] } }
}

const valueAt = (data: unknown, path: readonly PropertyKey[]): unknown =>
  path.reduce<unknown>((at, key) => (at as Record<PropertyKey, unknown> | undefined)?.[key], data)

/** The path of the list entry this issue says is of a kind the bundle does not know; null for every other issue. */
function unknownEntry({ code, path, discriminator }: Issue, data: unknown): string | null {
  const field = path.at(-1)
  const named = (code === 'invalid_value' && field === 'kind') || (code === 'invalid_union' && field === discriminator)
  if (!named || typeof path.at(-2) !== 'number' || typeof valueAt(data, path) !== 'string') return null
  return JSON.stringify(path.slice(0, -1))
}

/** `data` without the list entries at `paths`. */
function without(data: unknown, paths: ReadonlySet<string>, at: PropertyKey[] = []): unknown {
  if (Array.isArray(data))
    return data.flatMap((entry, index) =>
      paths.has(JSON.stringify([...at, index])) ? [] : [without(entry, paths, [...at, index])],
    )
  if (data === null || typeof data !== 'object') return data
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, without(value, paths, [...at, key])]))
}

/**
 * The answer as the schema reads it. A page stays open across deploys, so a server newer than this bundle may say more than
 * it knows: an added field is ignored (the contract's objects are strict, so zod names it), a list entry of an unknown
 * `kind` is left out, and `onNewer` asks for the new bundle in the background. Anything else (a missing or retyped field,
 * a new value of another enum) is a `ShapeError`.
 */
export function parseShape<T>(path: string, schema: Schema<T>, data: unknown, onNewer?: () => void): T {
  let read = data
  let result = schema.safeParse(read)
  if (result.success) return result.data
  const unknown = new Set(result.error.issues.flatMap((issue) => unknownEntry(issue, data) ?? []))
  if (unknown.size > 0) {
    read = without(data, unknown)
    result = schema.safeParse(read)
  }
  if (!result.success && !result.error.issues.every((issue) => issue.code === 'unrecognized_keys'))
    throw new ShapeError(path, JSON.stringify(result.error.issues))
  onNewer?.()
  return result.success ? result.data : (read as T)
}

/** True while a screen has no data because the bundle is older than the server: the new bundle is on its way, the screen shows its skeleton. */
export const awaitsUpdate = (error: Error | null): boolean => error instanceof ShapeError

/** What a page without data says while the server restarts: its skeleton is up and the retries bring the data. */
export const RESTART_NOTE = 'The server is restarting. This page reloads by itself'

/** What a page says in place of its data when the query has none and nothing is coming (`useScreen` says `failed`): for a `ShapeError` only after the new bundle did not arrive in time. */
export function failureNote(error: Error | null, restarting = false): string {
  if (restarting && (!error || isNetworkError(error))) return RESTART_NOTE
  if (error instanceof ShapeError) return 'This Console is older than the server. Reload the page to update it'
  if (error instanceof ApiError)
    return `The server answered ${error.status}. Reload the page; if it stays, read the server log.`
  if (error) return 'The server cannot be reached. This page retries by itself; check that the factory is running.'
  return 'No data yet. The page fills in when the server answers.'
}

let tokenless = false

/**
 * True once an answer said this page's writes get no token (`x-factory-writes: none`, `api/console.ts`): the Console was
 * opened on the server's own host, where a write is 401. What the page would send by itself is then not sent.
 */
export const writesRefused = (): boolean => tokenless

/** `fetch` that tells the restart state whether the server answered at all (an HTTP status, even an error, is an answer). */
async function fetchOrMark(path: string, init: RequestInit): Promise<Response> {
  try {
    const response = await fetch(path, init)
    if (response.headers.get('x-factory-writes') === 'none') tokenless = true
    markRecovered()
    return response
  } catch (error) {
    if (isNetworkError(error)) markFailing()
    throw error
  }
}

/** Same-origin GET of a `/v1` path, parsed with the contract's schema: the server's listener adds the credential. */
/** The paths this page has polled. */
const polledPaths = new Set<string>()

/**
 * A page's first poll of a path names the time of that poll (`x-factory-since`): the server then computes that read afresh and
 * serves no answer from before the page, so a question asked before the page opened is in its list at once. A later poll
 * is served as the server keeps it.
 */
function openedSince(path: string, headers: Record<string, string>): Record<string, string> {
  if (!('x-factory-poll' in headers) || polledPaths.has(path)) return {}
  return { 'x-factory-since': String(Math.max(lastChangeAt(), Date.now())) }
}

async function getJson<T>(
  path: string,
  schema: Schema<T>,
  signal?: AbortSignal,
  headers: Record<string, string> = {},
): Promise<T> {
  const sent = { ...clientHeaders(), ...headers, ...openedSince(path, headers) }
  // before any await: a batch collects what starts while it is open
  const response = await (collect({ path, headers: sent, signal }, fetchOrMark) ??
    fetchOrMark(path, { signal, cache: 'no-store', headers: { accept: 'application/json', ...sent } }))
  // only an answer marks the path polled: a request that never reached the server leaves its first poll to the next one
  if ('x-factory-poll' in headers) polledPaths.add(path)
  if (!response.ok) throw await refusedBy(response, path)
  return parseShape(path, schema, await response.json(), () => newerServer?.())
}

/** What a person reads when a window with no token is refused: the server's own sentence names `FACTORY_TOKEN`, which a person on the Console cannot set. */
export const READ_ONLY_WORDS = 'This window can only read. Open the Console through its tailnet address.'

/** The words of a refusal the Console shows: a missing bearer token is said as what the person can do, never as the variable's name. */
export function refusalWords(status: number, detail: string | null): string | null {
  if (status === 401 && detail?.includes('FACTORY_TOKEN')) return READ_ONLY_WORDS
  return detail
}

/** A refusal with what the API said about it. */
async function refusedBy(response: Response, path: string): Promise<ApiError> {
  const refusal = ErrorBody.safeParse(await response.json().catch(() => null))
  return new ApiError(response.status, path, refusalWords(response.status, refusal.success ? refusal.data.error : null))
}

/**
 * A poll of a screen the server keeps a finished answer for (`x-factory-poll`); a CLI read is never served one.
 * `x-factory-since` names the newest change the stream told of: a kept answer from before it would hide it, bar the figures over days (kpis, seats, agents, capacity loop, friction), which follow a person's write alone. `now`,
 * `at-work` and `look-at` send it alone (`sinceHeaders`): the server keeps their answers for the Console without being asked.
 */
const sinceHeaders = (): Record<string, string> => ({
  ...(lastChangeAt() > 0 && { 'x-factory-since': String(lastChangeAt()) }),
})
const pollHeaders = (): Record<string, string> => ({
  'x-factory-poll': '1',
  ...sinceHeaders(),
})
export const fetchNeeds = (signal?: AbortSignal) => getJson('/v1/needs', NeedsModel, signal, pollHeaders())
/** The owner's matters with their minutes, the one count and the one sentence (`GET /v1/yours`). */
export const fetchYours = (signal?: AbortSignal) => getJson('/v1/yours', YoursModel, signal, pollHeaders())
/** The documents in one order (`GET /v1/library`); `past` lists the past ones by month, not their number alone. */
export const fetchSettled = (signal?: AbortSignal) => getJson('/v1/settled', SettledModel, signal, pollHeaders())
export const fetchLibrary = (
  { product, past, agents }: { product: string; past: boolean; agents: boolean },
  signal?: AbortSignal,
) => {
  const search = new URLSearchParams({
    ...(product ? { product } : {}),
    ...(past ? { past: 'true' } : {}),
    ...(agents ? { agents: 'true' } : {}),
  })
  return getJson(`/v1/library?${search}`, LibraryModel, signal)
}
/** Documents and comments by their text. */
export const fetchArtifactSearch = (q: string, product: string, signal?: AbortSignal) =>
  getJson(
    `/v1/artifacts/search?${new URLSearchParams({ q, limit: '30', ...(product ? { product } : {}) })}`,
    ArtifactSearch,
    signal,
  )
/** The owner's marks on running pages, newest first; with none of repo, batch or message, every project's. */
export const fetchMarks = (
  { state, message, ...of }: { repo?: string; batch?: string; message?: number; state: MarkListState },
  signal?: AbortSignal,
) =>
  getJson(
    `/v1/marks?${new URLSearchParams({ state, ...of, ...(message === undefined ? {} : { message: String(message) }) })}`,
    MarkList,
    signal,
  )
/** The factory's pulse (`GET /v1/pulse`): pace, limit and the board's lists. */
export const fetchPulse = (signal?: AbortSignal) => getJson('/v1/pulse', PulseModel, signal, pollHeaders())
/**
 * The factory now (`GET /v1/now`): the counts, the limit and the clock. No poll header: a kept answer would hide a change
 * the stream just told of.
 */
/** Every agent at work with its station. */
export const fetchAtWork = (signal?: AbortSignal) => getJson('/v1/at-work', AtWork, signal, sinceHeaders())
/** How work comes in, where it stands and which standing agent acts on it. */
export const fetchFlowMap = (signal?: AbortSignal) => getJson('/v1/flow-map', FlowMapModel, signal)
/** The list behind one of its counts. */
export const fetchFlowList = (of: FlowListKey, signal?: AbortSignal) =>
  getJson(`/v1/flow-map/list/${of}`, FlowListModel, signal)
/** A standing agent's last shifts and its charter. */
export const fetchStanding = (id: string, signal?: AbortSignal) =>
  getJson(`/v1/flow-map/standing/${encodeURIComponent(id)}`, StandingAgentModel, signal)
export const fetchNow = (
  window: NowWindow,
  since: string | undefined,
  hours: { from: string; to: string } | null,
  signal?: AbortSignal,
) => {
  const search = new URLSearchParams({ window, ...(since ? { since } : {}), ...hours })
  return getJson(`/v1/now?${search}`, NowModel, signal, sinceHeaders())
}
/** What was done between two instants: the plan rows that shipped by product, the upkeep by class. */
export const fetchDone = ({ from, to }: { from: string; to: string }, signal?: AbortSignal) =>
  getJson(`/v1/done?${new URLSearchParams({ from, to })}`, DoneModel, signal)
/** The agents of the changes closed in the last 24 hours. */
export const fetchEnded = (signal?: AbortSignal) => getJson('/v1/ended', EndedModel, signal)
/** One page of the agents of the last 30 days; `search` is `endedSearch`'s. */
export const fetchEndedDays = (search: string, signal?: AbortSignal) =>
  getJson(`/v1/ended/days?${search}`, EndedDaysModel, signal)
/** What shipped, one page of the list; `search` is `shippedSearch`'s. */
export const fetchShipped = (search: string, signal?: AbortSignal) =>
  getJson(`/v1/shipped?${search}`, ShippedModel, signal)
/** Which change each product's users have, per repo; no work repo is on it. */
export const fetchProduct = (key: string, signal?: AbortSignal) =>
  getJson(`/v1/products/${encodeURIComponent(key)}`, ProductModel, signal)
export const fetchProductHeads = (signal?: AbortSignal) => getJson('/v1/products', ProductsModel, signal)
export const fetchProductsLive = (signal?: AbortSignal) => getJson('/v1/products/live', ProductsLiveModel, signal)

/** How long a change takes until it is live, and where the time goes. */
export const fetchWay = (window: WayWindow, signal?: AbortSignal) =>
  getJson(`/v1/way?window=${window}`, WayModel, signal, pollHeaders())
/** What is broken now and was in the last day. */
export const fetchFaults = (signal?: AbortSignal) => getJson('/v1/faults', FaultsModel, signal, pollHeaders())

/** What there is for him to check out: `search` is the query of `GET /v1/look-at`. */
export const fetchLookAt = (search: string, signal?: AbortSignal) =>
  getJson(`/v1/look-at?${search}`, LookAtModel, signal, sinceHeaders())

/** The limit of each of the last `hours` hours that have ended. */
export const fetchLimits = (hours: number, signal?: AbortSignal) =>
  getJson(`/v1/limits?hours=${hours}`, LimitsView, signal)
/** The changes to the machine of the last `days` days, newest first: the orders too, for their Undo. */
export const fetchChanges = (days: number, signal?: AbortSignal) =>
  getJson(`/v1/changes?days=${days}&kind=all`, ChangesView, signal)
/** What an undo answers is not read: the list is read again. */
const Accepted = z.looseObject({})
/** Takes an order back through the verb that made it (`lib/changes.ts` says which). */
export const sendUndo = ({ method, path, body }: Undo) => sendJson(method, path, body, Accepted)
/** Each standing team member and the line of its last shift. */
/** What stands in line as admission's newest look left it (`GET /v1/queue`); the filters are applied in the page. */
export const fetchQueue = (signal?: AbortSignal) => getJson('/v1/queue', QueueListModel, signal)
export const fetchTeam = (signal?: AbortSignal) => getJson('/v1/team', TeamModel, signal)
/** How long the queued work lasts, per project and in all. */
/** One entry per plan with an open row: its rows, chunks, shipped days and the gates and dates ahead. */
/** What one plan, Issue or chat left. */
export const fetchLeft = (of: LeftOf, signal?: AbortSignal) =>
  getJson(`/v1/left?${new URLSearchParams(of)}`, LeftModel, signal)
export const fetchPlanRoadmap = (signal?: AbortSignal) =>
  getJson('/v1/plan-roadmap', PlanRoadmapModel, signal, pollHeaders())
export const fetchPlanOfRoadmap = (plan: string, signal?: AbortSignal) =>
  getJson(`/v1/plan-roadmap?${new URLSearchParams({ plan })}`, PlanRoadmapModel, signal)
/** One plan's steps and what waits on what. */
export const fetchPlanGraph = (plan: string, signal?: AbortSignal) =>
  getJson(`/v1/plan-graph?${new URLSearchParams({ plan })}`, PlanGraphModel, signal)
/** What was said and decided in one plan. */
export const fetchPlanWords = (plan: string, signal?: AbortSignal) =>
  getJson(`/v1/plan-words?${new URLSearchParams({ plan })}`, PlanWordsModel, signal)
export const fetchChain = (signal?: AbortSignal) => getJson('/v1/chain', ChainModel, signal)
export const fetchProjectIndex = (signal?: AbortSignal) =>
  getJson('/v1/projects', ProjectIndexModel, signal, pollHeaders())
/** One project's page; an unknown project (404) is an `ApiError`. */
export const fetchProjectPage = (name: string, signal?: AbortSignal) =>
  getJson(`/v1/projects/${encodeURIComponent(name)}`, ProjectPageModel, signal)
/** The project.yaml in force as a described form and as YAML. */
export const fetchProjectSetup = (name: string, signal?: AbortSignal) =>
  getJson(`/v1/projects/${encodeURIComponent(name)}/setup`, ProjectSetupModel, signal)
export const fetchProjectHygiene = (name: string, signal?: AbortSignal) =>
  getJson(`/v1/projects/${encodeURIComponent(name)}/hygiene`, ProjectHygieneModel, signal)
/** The project's plan rows with their derived state (`done`, `open`, `filable`, `waiting`). */
export const fetchProjectPlan = (name: string, signal?: AbortSignal) =>
  getJson(`/v1/projects/${encodeURIComponent(name)}/plan`, ProjectPlanModel, signal)
export const fetchFlow = (signal?: AbortSignal) => getJson('/v1/flow', FlowModel, signal, pollHeaders())
/** The three counts per bucket, peak and average, over a window (`/v1/flow/trend`). */
export const fetchFlowTrend = (
  window: FlowTrendSeries['window'],
  bucket: FlowTrendSeries['bucket'],
  signal?: AbortSignal,
) => getJson(`/v1/flow/trend?window=${window}&bucket=${bucket}`, FlowTrendSeries, signal)
export const fetchKpis = (days: number, signal?: AbortSignal) => getJson(`/v1/kpis?days=${days}`, KpiModel, signal)
export const fetchCapacityLoop = (days: number, signal?: AbortSignal) =>
  getJson(`/v1/capacity-loop?days=${days}`, CapacityLoopModel, signal)
/** Where the host's memory and CPU and the leads' hours went over the last `hours` hours. */
export const fetchThroughput = (hours: number, signal?: AbortSignal) =>
  getJson(`/v1/throughput?hours=${hours}`, ThroughputModel, signal)
export const fetchFriction = (days: number, signal?: AbortSignal) =>
  getJson(`/v1/friction?days=${days}`, FrictionModel, signal, pollHeaders())
/** What each loop and team member filed over the last `days` days and what became of it. */
export const fetchAgents = (days: number, signal?: AbortSignal) =>
  getJson(`/v1/agents?days=${days}`, AgentsModel, signal)
export const fetchFinders = (signal?: AbortSignal) => getJson('/v1/finders', FindersModel, signal, pollHeaders())
export const fetchInsights = (signal?: AbortSignal) => getJson('/v1/insights', InsightsModel, signal, pollHeaders())
export const fetchDecisionResults = (signal?: AbortSignal) =>
  getJson('/v1/decision-results', DecisionResultsModel, signal, pollHeaders())
export const fetchFixFollow = (days: number, signal?: AbortSignal) =>
  getJson(`/v1/fix-follow?days=${days}`, FixFollowModel, signal, pollHeaders())
export const fetchShipSplit = (days: number, signal?: AbortSignal) =>
  getJson(`/v1/ship-split?days=${days}`, ShipSplitModel, signal)
/** Every account as the picker judges it, with its leads. One the registry switches off is in the list (`enabled: false`): the strip leaves it out, the Accounts screen names it. */
export const fetchAccounts = (signal?: AbortSignal) => getJson('/v1/accounts', AccountsView, signal)
export const fetchMachine = (signal?: AbortSignal) => getJson('/v1/machine', MachineModel, signal)
/** Every machine that runs work, the mini first (`GET /v1/machines`). */
export const fetchPlaces = (signal?: AbortSignal) => getJson('/v1/places', PlacesModel, signal)
export const fetchHost = (signal?: AbortSignal) => getJson('/v1/host', HostHistoryModel, signal)
export const fetchMacbookMode = (signal?: AbortSignal) => getJson('/v1/machines/macbook/mode', MacbookModeModel, signal)
export const setMacbookMode = (mode: MacbookMode) =>
  sendJson('POST', '/v1/machines/macbook/mode', { mode }, MacbookModeModel)
export const fetchMachines = (signal?: AbortSignal) => getJson('/v1/machines', MachinesModel, signal)
/** CI by product; with a repo, its jobs and test steps too. */
export const fetchCiProducts = (repo: string, signal?: AbortSignal) =>
  getJson(`/v1/ci-products${repo ? `?repo=${encodeURIComponent(repo)}` : ''}`, CiProductsModel, signal)
export const fetchMachineUse = (hours: number, signal?: AbortSignal) =>
  getJson(`/v1/machine-use?hours=${hours}`, MachineUseModel, signal)
/** Issue cards, newest activity first: every one, open and closed, for the command palette (`all`, 550 KB at 500 Issues); only the open ones (a twentieth of that) for a title lookup. */
export const fetchIssueCards = (signal?: AbortSignal, scope: 'all' | 'open' = 'all') =>
  getJson(`/v1/issues?state=${scope}&limit=500`, ReadIssueCards, signal, pollHeaders())
/** The newest page of artifacts: what the first paint of Reading and the command palette shows. */
export const fetchArtifacts = (signal?: AbortSignal) =>
  getJson(`/v1/artifacts?limit=${ARTIFACT_PAGE}`, ArtifactList, signal)
/** The documents of one chat, newest first. */
export const fetchThreadDocuments = (thread: number, signal?: AbortSignal) =>
  getJson(`/v1/artifacts?thread=${thread}`, ArtifactList, signal)
/** Every artifact older than `cursor`, the last of the newest page. */
export const fetchOlderArtifacts = (cursor: string, signal?: AbortSignal) =>
  artifactsAfter(cursor, async (before) => {
    const query = new URLSearchParams({ limit: String(ARTIFACT_PAGE), before })
    return (await getJson(`/v1/artifacts?${query}`, ArtifactList, signal)).artifacts
  })
/** The collections of artifacts, pinned first. */
export const fetchCollections = (signal?: AbortSignal) => getJson('/v1/artifact-collections', CollectionList, signal)

/** Same-origin write (POST, PATCH, DELETE) of an optional JSON body to one of the answer verbs the listener forwards; a refusal throws with the API's own words. */
async function sendJson<T>(
  method: string,
  path: string,
  body: unknown,
  schema: Schema<T>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetchOrMark(path, {
    method,
    ...(signal ? { signal } : {}),
    headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    throw await refusedBy(response, path)
  }
  return parseShape(path, schema, await response.json(), () => newerServer?.())
}

const postJson = <T>(path: string, body: unknown, schema: Schema<T>) => sendJson('POST', path, body, schema)

/** The write of an act (`lib/acts.ts`): its route with the params put in; the answer is read by the act that needs it. */
export const sendAct = <T>(method: 'POST' | 'DELETE', path: string, body: unknown, schema: Schema<T>) =>
  sendJson(method, path, body, schema)

/** The limit of this minute and its cure. */
export const fetchLimit = (signal?: AbortSignal) => getJson('/v1/limit', LimitNowReply, signal)
/** The room behind the limit, of this minute or of the hour `at`. */
export const fetchBottleneck = (at: string, signal?: AbortSignal) =>
  getJson(`/v1/bottleneck${at ? `?at=${encodeURIComponent(at)}` : ''}`, BottleneckModel, signal)
export const putQueuePlaces = (project: string, places: number, until: string) =>
  sendJson('PUT', `/v1/queue/places/${encodeURIComponent(project)}`, { places, until }, QueuePlacesReply)
export const dropQueuePlaces = (project: string) =>
  sendJson('DELETE', `/v1/queue/places/${encodeURIComponent(project)}`, undefined, QueuePlacesReply)
export const putQueueLend = (project: string, on: boolean) =>
  sendJson('PUT', '/v1/queue/lend', { on, project }, QueueLendReply)
export const setInsightNotUseful = (id: number) => postJson(`/v1/insights/${id}/not-useful`, {}, InsightReply)
export const putQueueNext = (issue: string, why: string) => postJson('/v1/queue/next', { issue, why }, QueueNextReply)
export const dropQueueNext = (issue: string) =>
  sendJson('DELETE', `/v1/queue/next/${encodeURIComponent(issue)}`, undefined, QueueNextReply)
export const fetchDecision = (id: string, signal?: AbortSignal) =>
  getJson(`/v1/decisions/${encodeURIComponent(id)}`, DecisionView, signal)
/** One artifact revision (the latest when none is named) with its annotations and verdicts. */
export const fetchArtifact = (id: string, revision?: number, signal?: AbortSignal) =>
  getJson(
    `/v1/artifacts/${encodeURIComponent(id)}${revision === undefined ? '' : `?revision=${revision}`}`,
    ArtifactDetail,
    signal,
  )
/** What is new in revision `to` since `from`; without `from`, since the revision he had open before this visit. */
export const fetchArtifactChanges = (id: string, to: number, from?: number, signal?: AbortSignal) =>
  getJson(
    `/v1/artifacts/${encodeURIComponent(id)}/changes?to=${to}${from === undefined ? '' : `&from=${from}`}`,
    ArtifactChanges,
    signal,
  )
/** The latest revision of a view-format artifact with its figures read from the factory just now (the server shares one reading for 60 seconds). */
export const fetchArtifactView = (id: string, signal?: AbortSignal) =>
  getJson(`/v1/artifacts/${encodeURIComponent(id)}/view`, ResolvedView, signal)
/** The plans of one document as they stand now, read apart from the document. */
export const fetchArtifactPlans = (id: string, signal?: AbortSignal) =>
  getJson(`/v1/artifacts/${encodeURIComponent(id)}/plans`, ArtifactPlansView, signal)
/** One Issue with its history, by number (`12`); a 404 is an `ApiError`. */
export const fetchIssue = (id: string, signal?: AbortSignal) =>
  getJson(`/v1/issues/${encodeURIComponent(id)}`, ReadIssueDetail, signal)
/** An agent's story: the newest entries, or those behind `after`. */
export const fetchStory = (session: string, after: number | null, signal?: AbortSignal) =>
  getJson(
    `/v1/sessions/${encodeURIComponent(session)}/story${after === null ? '' : `?after=${after}`}`,
    SessionStory,
    signal,
  )
/** What a lead's tree has changed so far, asked for on a click; a tree that is gone is an `ApiError` 404. */
export const fetchLeadChanges = (session: string, signal?: AbortSignal) =>
  getJson(`/v1/sessions/${encodeURIComponent(session)}/changes`, LeadChanges, signal)
/** His message to a lead, typed into a running turn after about 30 s; `id` makes a repeat the same note. */
export const sendSessionNote = (session: string, body: { id: string; text: string }) =>
  postJson(`/v1/sessions/${encodeURIComponent(session)}/note`, body, NoteAnswer)
/** Stop: the Issue waits on his word, and the stop key is pressed in its terminal. */
export const stopLead = (issue: string, call: string) =>
  postJson(
    `/issues/${encodeURIComponent(issue)}/pause`,
    { reason: 'stopped on the page', now: true, call },
    LeadVerbAnswer,
  )
/** Go on: his words (or "Go on.") as a note on the Issue that ends the wait. */
export const goOn = (issue: string, body: { text: string; call: string }) =>
  postJson(`/issues/${encodeURIComponent(issue)}/note`, { ...body, wake: true }, NoteAnswer)
/** What an agent's terminal shows now; a session that ended is an `ApiError` 404. */
export const fetchScreen = (session: string, signal?: AbortSignal) =>
  getJson(`/v1/sessions/${encodeURIComponent(session)}/screen`, SessionScreen, signal)
export const fetchSpans = (id: string, signal?: AbortSignal) =>
  getJson(`/v1/issues/${encodeURIComponent(id)}/spans`, IssueSpans, signal)
export const fetchChat = (thread: number, signal?: AbortSignal) => getJson(`/v1/threads/${thread}`, ThreadView, signal)
/** `ended`: also the chats that ended in the last so many days; without it only those with something new. */
export const fetchThreads = (signal?: AbortSignal, ended?: number) =>
  getJson(ended === undefined ? '/v1/threads' : `/v1/threads?ended=${ended}`, ThreadsView, signal, pollHeaders())
/** The chats whose title, messages or notes hold all these words. */
export const fetchThreadSearch = (q: string, signal?: AbortSignal) =>
  getJson(`/v1/threads/search?${new URLSearchParams({ q })}`, ThreadFindView, signal)
/** Everything that holds these words: chats, changes, products, plans, documents and agents at work. */
export const fetchFind = (q: string, signal?: AbortSignal) =>
  getJson(`/v1/find?${new URLSearchParams({ q })}`, FindView, signal)
export const fetchThreadNotes = (thread: number, signal?: AbortSignal) =>
  getJson(`/v1/threads/${thread}/notes`, ThreadNotesView, signal)
/** The chats with the ones that ended in the last year. */
export const fetchEndedThreads = (signal?: AbortSignal) =>
  getJson(`/v1/threads?ended=${ENDED_CHAT_DAYS}`, ThreadsView, signal, pollHeaders())
export const fetchThreadPage = (thread: number, before?: number, signal?: AbortSignal) =>
  getJson(`/v1/threads/${thread}${before === undefined ? '' : `?before=${before}`}`, ThreadView, signal)
/** A send that hangs is given up and tried again under the same id. */
const SEND_MS = 15_000
/** His sentence from a page into the chat it belongs to; the same id is one message. */
export const sayInChat = (body: z.input<typeof ThreadOwnerSayBody>) =>
  sendJson('POST', '/v1/threads/say', body, ThreadOwnerSaidView, AbortSignal.timeout(SEND_MS))
export const unsayInChat = (id: string) =>
  sendJson('POST', '/v1/threads/say/undo', { id }, ThreadUnsaidView, AbortSignal.timeout(SEND_MS))
const UPLOAD_MS = 60_000
/** A picture of a message, as base64; a slow line needs longer than words do. */
export const uploadThreadFile = (data: string) =>
  sendJson('POST', '/v1/threads/files', { data }, ThreadFileView, AbortSignal.timeout(UPLOAD_MS))
/** Whether the factory no longer holds a picture it took, asked past the browser's cache. */
export const threadFileGone = async (sha: string): Promise<boolean> =>
  (await fetch(`/v1/threads/files/${sha}`, { cache: 'no-store' })).status === 404
/** A shipped picture as bytes, so that what he points at is what is uploaded with his points. */
export async function fetchShipPicture(issue: number, signal?: AbortSignal) {
  const path = `/v1/issues/${issue}/picture`
  const response = await fetch(path, signal ? { signal } : {})
  if (!response.ok) throw new ApiError(response.status, path)
  const blob = await response.blob()
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  const src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(String(reader.result)))
    reader.addEventListener('error', () => reject(new Error('the picture could not be read')))
    reader.readAsDataURL(blob)
  })
  return { sha: new Uint8Array(digest).toHex(), src }
}
export const sendThreadMessage = (
  thread: number,
  body: {
    id: string
    text: string
    plan?: string
    answers?: number
    files?: string[]
    about?: ThreadAbout[]
    points?: ThreadPoints
  },
) => sendJson('POST', `/v1/threads/${thread}/messages`, body, ThreadMessageView, AbortSignal.timeout(SEND_MS))
export const startThread = (body: {
  id: string
  text: string
  product: string | null
  products: string[]
  newProduct?: string
  files?: string[]
  about?: ThreadAbout[]
  tier?: ChatTier
  effort?: ChatEffort
}) => sendJson('POST', '/v1/threads', body, ThreadView, AbortSignal.timeout(SEND_MS))
export const fetchThreadTiers = (signal?: AbortSignal) => getJson('/v1/threads/tiers', ThreadTiersView, signal)
/** What a chat answers with from his next message; null: the factory's own choice. */
export const setThreadSeat = (thread: number, seat: { tier: ChatTier; effort: ChatEffort } | null) =>
  sendJson('PUT', `/v1/threads/${thread}/seat`, seat ?? { default: true }, ThreadSeatSetView)
/** Stop waits for the agent's terminal to answer: longer than a send. */
export const stopThread = (thread: number) => postJson(`/v1/threads/${thread}/stop`, {}, ThreadStopView)
/** A new chat that begins with message `n`, for the products chosen. */
export const splitThread = (
  thread: number,
  body: { n: number; id: string; product?: string | null; products?: string[]; newProduct?: string },
) => postJson(`/v1/threads/${thread}/split`, body, ThreadSplitView)
export const fetchNoteVersions = (thread: number, signal?: AbortSignal) =>
  getJson(`/v1/threads/${thread}/notes/versions`, ThreadNoteVersionsView, signal)
/** Writes the page as his, over the version he read: a newer one refuses it with 409. */
export const writeThreadNotes = (thread: number, body: { text: string; base: number }) =>
  sendJson('PUT', `/v1/threads/${thread}/notes`, body, ThreadNotesView)
export const fetchTold = (thread: number, change: number, signal?: AbortSignal) =>
  getJson(`/v1/threads/${thread}/renewals/${change}`, ThreadToldView, signal)
/** Takes the chat's rhythm away; the Console sets none. */
export const stopRhythm = (thread: number) => postJson(`/v1/threads/${thread}/rhythm`, { off: true }, ThreadRhythmView)
export const retryThread = (thread: number) => postJson(`/v1/threads/${thread}/retry`, {}, ThreadRetryView)
/** Stop and Go on of the cards in a chat: each a hold recorded as his. */
export const pausePlan = (plan: string) =>
  postJson('/v1/plans/pause', { plan, reason: 'stopped in the chat' }, PlanSlateAnswer)
export const resumePlan = (plan: string) =>
  postJson('/v1/plans/resume', { plan, reason: 'went on in the chat' }, PlanSlateAnswer)
export const pauseIssue = (number: string) =>
  postJson(`/issues/${number}/pause`, { reason: 'stopped in the chat' }, LeadVerbAnswer)
const chatVerb = <T>(thread: number, verb: string, body: unknown, schema: Schema<T>) =>
  postJson(`/v1/threads/${thread}/${verb}`, body, schema)
/** End, split, join, its undo, move and pin: the writes of a chat's menu. */
export const joinThread = (thread: number, into: number) => chatVerb(thread, 'join', { into }, ThreadJoinedView)
export const undoThread = (thread: number) => chatVerb(thread, 'undo', {}, ThreadUndoView)
export const moveThread = (
  thread: number,
  product: string | null,
  /** to put a chat back: what `was` of the move named */
  back?: { products: string[]; newProduct: string | null },
) => chatVerb(thread, 'move', { product, ...back }, ThreadMovedView)
/** `null`: no name of its own; `was` sent back puts the old one back. */
export const nameThread = (thread: number, title: string | null) => chatVerb(thread, 'name', { title }, ThreadNamedView)
export const markThreadRead = (thread: number, n: number) =>
  postJson(`/v1/threads/${thread}/read`, { n }, ThreadMarkView)
export const fetchErrands = (signal?: AbortSignal) => getJson('/v1/errands', ErrandList, signal)
/** One Errand by id: the list holds only the newest ones. */
export const fetchErrand = (id: string, signal?: AbortSignal) =>
  getJson(`/v1/errands/${encodeURIComponent(id)}`, ErrandView, signal)

/** `fromNowOn`: the answer stands as a word for the next question of this project and class. */
export const answerDecision = (id: string, answer: string, note = '', fromNowOn = false) =>
  postJson(
    `/v1/decisions/${encodeURIComponent(id)}/answer`,
    { answer, ...(note ? { note } : {}), ...(fromNowOn ? { fromNowOn: true } : {}) },
    DecisionReply,
  )
/** The Undo of `withdrawPermission`. */
export const restorePermission = (id: string) =>
  postJson(`/v1/permissions/${encodeURIComponent(id)}/restore`, {}, PermissionReply)

/** Takes a standing word back; what was done under it stays. */
export const withdrawPermission = (id: string) =>
  postJson(`/v1/permissions/${encodeURIComponent(id)}/withdraw`, {}, PermissionReply)
export const finishErrand = (id: string, note: string, outcome: 'done' | 'not_needed' | 'answered' = 'done') =>
  postJson(
    `/v1/errands/${encodeURIComponent(id)}/done`,
    { ...(note ? { note } : {}), ...(outcome === 'done' ? {} : { outcome }) },
    ErrandReply,
  )
/** "It is done" from the matter: the server runs the check before it closes; one that disagrees keeps it open and says so. */
export const lookAndFinishErrand = (id: string, note: string) =>
  postJson(`/v1/errands/${encodeURIComponent(id)}/done`, { ...(note ? { note } : {}), look: true }, ErrandReply)
/** Another option put in place of an answered Decision's. */
export const changeDecision = (id: string, option: string) =>
  postJson(`/v1/decisions/${encodeURIComponent(id)}/change`, { option }, DecisionChangeReply)
/** A matter that closed itself goes back to his list, with his words. */
export const returnErrand = (id: string, say: string) =>
  postJson(`/v1/errands/${encodeURIComponent(id)}/return`, { say }, ErrandReply)
export const answerGate = (id: string, answer: string, note = '') =>
  postJson(`/v1/gates/${encodeURIComponent(id)}/answer`, note ? { answer, note } : { answer }, GateAnswer)
/** "Not now": the matter leaves the list until the time, or until the MacBook is in use. */
export const putMatterLater = (id: string, body: { until: string } | { sign: 'macbook' }, words: string) =>
  postJson(`/v1/matters/${encodeURIComponent(id)}/later`, { ...body, ...(words ? { words } : {}) }, MatterLaterReply)
/** The owner's Approve on an `approval` Errand: the server runs its command on the mini; what it came to lands on the Errand. */
/** He opened a finished plan or a shipped picture: it leaves "Look at". */
export const markLooked = (subject: string) => postJson('/v1/looked', { subject }, LookedAnswer)
export const approveErrand = (id: string, note = '') =>
  postJson(`/v1/errands/${encodeURIComponent(id)}/approve`, note ? { note } : {}, ErrandApproveReply)
/** The button "Push what waits to my MacBook": the desk pass now, as on his return. */
export const pushDesk = () => postJson('/v1/desk/push', {}, DeskPushReply)
/** His Run: the stored command of one Errand as a dialog on the MacBook. The page sends the id, never a command. */
export const pushErrand = (id: string) => postJson(`/v1/errands/${encodeURIComponent(id)}/push`, {}, ErrandPushReply)
/** Runs an Errand's check now: the open matter of a sitting asks, so what is done leaves at once. */
export const checkErrand = (id: string) => postJson(`/v1/errands/${encodeURIComponent(id)}/check`, {}, ErrandCheckReply)
/** `self`: "do it yourself" also holds for the next ask of the same thing. */
export const turnBackErrand = (id: string, note: string, self = false) =>
  postJson(`/v1/errands/${encodeURIComponent(id)}/turn-back`, { note, ...(self ? { self: true } : {}) }, ErrandReply)
/** The owner's visit mark: he touched the Console just now. Moves the server's visit marker; answers the band of the visit and whether it was his return. */
export const markVisit = (letter?: string) =>
  postJson('/v1/since/visit', letter === undefined ? {} : { letter }, SinceVisit)
/** The owner's look at an artifact revision: opening it marks it seen, and the lists stop saying it changed. */
export const markArtifactRead = (id: string, mark: { revision?: number; opened?: boolean } = {}) =>
  postJson(`/v1/artifacts/${encodeURIComponent(id)}/read`, mark, ArtifactReply)
/** The owner's look at a collection: what the list said changed in it is seen. */
export const markCollectionRead = (id: string) =>
  postJson(`/v1/artifact-collections/${encodeURIComponent(id)}/read`, {}, CollectionReply)
/** The owner's pin or unpin of a collection: the page it leads, with the cards. */
export const pinCollection = (id: string, pinned: boolean) =>
  postJson(`/v1/artifact-collections/${encodeURIComponent(id)}/${pinned ? 'pin' : 'unpin'}`, {}, CollectionReply)
/** The owner's mode on an account (Fill first, Hold for a model, Pause) and its clear (Back to normal); the answer is the mode now in force. */
export const fetchWeekSpend = (weeks: number, signal?: AbortSignal) =>
  getJson(`/v1/week-spend?weeks=${weeks}`, WeekSpendModel, signal, pollHeaders())
export const setShortOrder = (body: ShortOrderBody) => postJson('/v1/accounts/short-order', body, ShortOrderView)
export const setAccountMode = (id: string, body: AccountModeBody) =>
  postJson(`/v1/accounts/${encodeURIComponent(id)}/mode`, body, AccountModeAnswer)
export const clearAccountMode = (id: string) =>
  sendJson('DELETE', `/v1/accounts/${encodeURIComponent(id)}/mode`, undefined, AccountModeAnswer)
export const promoteSignal = (id: string, repo: string | null) =>
  postJson(`/signals/${encodeURIComponent(id)}/promote`, repo ? { repo } : {}, SignalAck)

export const dismissSignal = (id: string, reason: string) =>
  postJson(`/signals/${encodeURIComponent(id)}/dismiss`, { reason }, SignalDismissed)

/** The artifact page's own writes: an annotation on the revision shown, with its heading path, and the verdict on it. */
export const postAnnotation = (
  id: string,
  body: {
    revision: number
    quote: string
    path?: string
    occurrence?: number
    prefix?: string
    suffix?: string
    /** a comment on a picture instead of a passage: the server derives the quote from it */
    image?: ImageTarget
    comment: string
  },
) => postJson(`/v1/artifacts/${encodeURIComponent(id)}/annotations`, { ...body, author: 'owner' }, ArtifactReply)

export const postVerdict = (
  id: string,
  body: { verdict: keyof typeof VERDICT_WORDS; note?: string; revision: number },
) => postJson(`/v1/artifacts/${encodeURIComponent(id)}/verdict`, body, ArtifactReply)

/** The owner's edit of an annotation's comment, and its removal: both answer with the artifact like a new annotation. */
export const patchAnnotation = (id: string, annotationId: string, comment: string) =>
  sendJson(
    'PATCH',
    `/v1/artifacts/${encodeURIComponent(id)}/annotations/${encodeURIComponent(annotationId)}`,
    { comment },
    ArtifactReply,
  )

export const deleteAnnotation = (id: string, annotationId: string) =>
  sendJson(
    'DELETE',
    `/v1/artifacts/${encodeURIComponent(id)}/annotations/${encodeURIComponent(annotationId)}`,
    undefined,
    ArtifactReply,
  )
