import { sharedRun } from '../kernel/fresh-for.ts'
import { requestPart } from '../kernel/telemetry.ts'
import type { RemoteLine } from '../kernel/transcript-line.ts'
import type { ReadingSpec, StoredReadings } from '../kernel/stored-readings.ts'
import type { PortError, Result } from '../kernel/result.ts'
import { readLine, type Turns } from '../kernel/turns.ts'
import type { RemoteOffer } from '../kernel/step-hosts.ts'
import {
  type AccountsView,
  AGENTS_DEFAULT_DAYS,
  AgentsModel,
  CapacityLoopModel,
  CI_BEFORE_DEFAULT,
  CI_WINDOW_DEFAULT_HOURS,
  CI_WINDOW_MAX_HOURS,
  CiModel,
  BatchVerdictModel,
  BatchVerdictQuery,
  CiProductsModel,
  CiProductsQuery,
  CiQuery,
  DaysQuery,
  DEFAULT_DAYS,
  DEFAULT_HOURS,
  ErrorBody,
  KEPT_READS,
  LANDING_MAX_DAYS,
  LandingModel,
  LandingQuery,
  type KeptRead,
  QueueListModel,
  QueueListQuery,
  FindersModel,
  JudgmentsModel,
  type LoopView,
  FixFollowModel,
  DECIDED_DEFAULT_DAYS,
  DecidedModel,
  DecidedQuery,
  FollowUpsModel,
  FollowUpsQuery,
  FlowModel,
  FLOW_TREND_DEFAULT_WINDOW,
  flowTrendBucketOf,
  FlowTrendQuery,
  FlowTrendSeries,
  FrictionModel,
  type HostProcess,
  HostHistoryModel,
  FaultsModel,
  HoursQuery,
  ISSUE_ID_META,
  KpiModel,
  SeatsModel,
  SHIP_SPLIT_DEFAULT_DAYS,
  ShipSplitModel,
  ShipSplitQuery,
  TestFailuresModel,
  TestFailuresQuery,
  MachineModel,
  MachinesModel,
  MACHINE_USE_DEFAULT_HOURS,
  MachineUseModel,
  MachineUseQuery,
  PlacesModel,
  PlacesQuery,
  PulseModel,
  WEEK_SPEND_DEFAULT_WEEKS,
  WeekSpendModel,
  WeekSpendQuery,
  PlanGraphModel,
  InsightsModel,
  DecisionResultsModel,
  DecisionResultsQuery,
  DECISION_RESULTS_DAYS,
  PlanGraphQuery,
  PlanRoadmapQuery,
  PlanWordsModel,
  PlanWordsQuery,
  ReadyModel,
  ReadyQuery,
  RunwayModel,
  PlanListModel,
  PlanListQuery,
  PlanRoadmapModel,
  PlanRoadmapServed,
  type PlanRoadmapShort,
  PlanStatsModel,
  TeamModel,
  LetterModel,
  LibraryModel,
  LibraryQuery,
  emptyLeft,
  LeftModel,
  LeftQuery,
  LetterQuery,
  PacketModel,
  PacketQuery,
  RetroModel,
  ThroughputModel,
  SINCE_FROM_MAX_DAYS,
  SinceModel,
  SinceQuery,
  SinceVisit,
  SinceVisitRequest,
  THRESHOLDS,
  NeedsModel,
  NeedsQuery,
  YoursModel,
  SETTLED_DEFAULT_DAYS,
  SettledModel,
  SettledQuery,
  ChainModel,
  ProjectHygieneModel,
  ProjectIndexModel,
  ProjectPageModel,
  ProjectSetupModel,
  type QueueReason as QueueReasonSchema,
  type WaitTime,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { Elysia } from 'elysia'
import * as z from 'zod'
import { CONSOLE_REPO } from '../app/quality-ship.ts'
import type { UnitOfWork } from '../app/unit-of-work.ts'
import { PROJECT_SCHEMA } from '../app/project-schema.ts'
import { teamOf } from '../app/team-read.ts'
import type { PacketRead } from '../compose-packet.ts'
import { registerVisit, type VisitStore } from '../app/visit.ts'
import { postgresLetterStore } from '../adapters/postgres/letter-store.ts'
import type { CiTimes, MergeLines, MergeStanding, MergeStandings } from '../domains/improve/ports.ts'
import { finders } from '../app/loops/finders.ts'
import { type FaultSources, readFaults } from '../read/faults.ts'
import { type CapacityConstants, readCapacityLoop } from '../read/capacity-loop.ts'
import { readChain } from '../read/chain.ts'
import { readPlanGraph } from '../read/plan-graph.ts'
import { readPlanWords } from '../read/plan-words.ts'
import { planStamp, readPlanRoadmap } from '../read/plan-roadmap.ts'
import { readReady } from '../read/ready.ts'
import { readPlanList } from '../read/horizon.ts'
import * as shelf from '../app/library-shelf.ts'
import { askedStamp } from '../read/asked-stamp.ts'
import { readLibrary } from '../read/library.ts'
import { type LeftOf, readLeft, type RepoWeb } from '../read/what-it-left.ts'
import { readRunway } from '../read/runway.ts'
import { slateOf } from '../app/planning-slate.ts'
import { readPlanStats } from '../read/plan-stats.ts'
import { readProjectGroups } from '../read/project-groups.ts'
import { readProjectIndex } from '../read/project-index.ts'
import { loadProjects, readProjectHygiene, readProjectPage } from '../read/project-page.ts'
import { readProjectSetup } from '../read/project-setup.ts'
import { type QueueReasons, readFlow } from '../read/flow.ts'
import { readQueueList } from '../read/queue-list.ts'
import type { QueueLook } from '../app/queue-look.ts'
import { readFlowTrend } from '../read/flow-trend.ts'
import { readFixFollow } from '../read/fix-follow.ts'
import { readDecisionResults } from '../read/decision-results.ts'
import { readInsights } from '../read/insights.ts'
import { readDecided } from '../read/decided.ts'
import { readFollowUps } from '../read/follow-ups.ts'
import { readFriction } from '../read/friction.ts'
import { readGithubBudget } from '../read/github-budget.ts'
import { readHostSamples } from '../read/host.ts'
import { readBatchVerdict } from '../read/batch-verdict.ts'
import { readCiProducts } from '../read/ci-products.ts'
import { readCi } from '../read/ci-window.ts'
import { readLandingFigures } from '../read/landing-figures.ts'
import { machineUseReader } from '../read/machine-use.ts'
import { readMachines, redactMachines, type StepHostReading } from '../read/machines.ts'
import { readPlaces } from '../read/places.ts'
import { DEFAULT_CI_CAP_JOBS } from '../kernel/hosted-ci.ts'
import { issueCosts } from '../read/issue-costs.ts'
import { type QuotaAtResetReader, readKpis } from '../read/kpis.ts'
import { redactKpis } from '../read/kpis-redact.ts'
import { readSeats } from '../read/seats-model.ts'
import { readRetro } from '../read/retro.ts'
import { readLetter } from '../read/letter.ts'
import type { SlotsReading } from '../read/pulse.ts'
import { readPulseModel } from '../read/pulse-headline.ts'
import { productNamed, readProductsFile, type RoadmapPlans } from '../read/roadmap.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'
import { readTeamFacts } from '../read/team.ts'
import { readThroughput } from '../read/throughput.ts'
import { redactCapacityLoop, redactThroughput } from '../read/throughput-redact.ts'
import type { TimedSetting } from '../kernel/until.ts'
import { loadOpenProjects } from '../read/work.ts'
import { readShipSplit } from '../read/ship-split.ts'
import { readProductRows } from '../read/product-rows.ts'
import { type LedgerReset, readWeekSpend } from '../read/week-spend.ts'
import { readAgents } from '../read/agents.ts'
import { readJudgments } from '../read/judgments.ts'
import { loopReads } from '../read/loops.ts'
import { matterProducts, needsModel, needsOfProduct, readNeeds } from '../read/needs.ts'
import type { SeatTable } from '../read/seats.ts'
import type { KeptPicture } from '../read/ship-shown.ts'
import { type BlobStore, readYours } from '../read/yours.ts'
import { readSettled } from '../read/settled.ts'
import { readSince, storedSince } from '../read/since.ts'
import { readTestFailures } from '../read/test-failures.ts'
import { stoppingSql } from '../read/bounded.ts'
import { narrowChain } from '../read/chain-narrow.ts'
import { issueRefOf } from '../read/sessions.ts'
import { callerOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import type { Caller } from './policy.ts'

/**
 * A project param, which may be a repo path (`projectOf`). Since 1.4.31 Elysia decodes every escape of a path param but
 * `%2F` (GHSA-pxh4-839p-c8c8, encoded path routing), so the slashes are put back here, after the route is matched.
 */
const projectParam = (value: string): string => value.replace(/%2F/gi, '/')

const shortRoadmapOf = ({ entries, folded: { items: _items, ...folded }, ...model }: PlanRoadmapModel) =>
  ({
    ...model,
    folded,
    entries: entries.map(({ steps: _steps, ...entry }) => entry),
  }) satisfies PlanRoadmapShort

/** What the read models read from: the database, and the reasons the capacity use case gives queued Issues. */
export interface ReadModelDeps {
  sql: SQL
  /** whether a ship's picture is still kept, for a finished plan's card; absent, the card shows none */
  keptPicture?: KeptPicture
  /** a checkout's address on the web, for the pull request links of `read left`; absent, they have none */
  repoWeb?: RepoWeb
  /** why each queued Issue stays queued; absent or failing, the Flow screen shows the Issues without a reason */
  queueReasons?: () => Promise<QueueReasons | null>
  /** the open queue in admission order, for `read ready`; absent: Issue order */
  queueOrder?: () => Promise<readonly string[] | null>
  /** admission's newest look, for `read queue`; absent or null, the list reads unread */
  lastLook?: () => QueueLook | null
  /** how old that look may be before `GET /v1/queue` says old; absent, the read's own limit */
  queueLookOldMs?: number | undefined
  /** the role table's lead row, for the seat badge of an Issue with no lead yet; absent or null, such an Issue shows none */
  seatTable?: SeatTable
  /** the accounts' reset ledger for the figure `quota_at_reset` beside `queue_wait_p90` (`packages/accounts`); absent, that figure is left out */
  quotaAtReset?: QuotaAtResetReader
  /** the accounts' weekly resets, for `read week-spend`; absent, its past weeks have no used or unused figure */
  resetLedger?: () => readonly LedgerReset[]
  /** the answers of the slow sums kept and renewed; absent, every route reads as it is asked */
  readings?: StoredReadings
  /** the provider's offers, for the weeks `read week-spend` says had one; absent, no week says so */
  weekOffers?: () => readonly { kind: string; from: number; to: number; words?: string }[]
  /** when the open seat takes work and whether the Claude accounts are short now (`claudeShort`, null: unread); absent, the seats read says `always` */
  openState?: () => Promise<SeatsModel['open']>
  /** the host's load and memory with the admission ceilings; null when the capacity use case cannot read them */
  machine?: () => Promise<Omit<MachineModel, 'at'> | null>
  /** the test slots now: how many are busy and how long the waiters have waited; null or absent: unread */
  slots?: () => Promise<SlotsReading | null>
  /** each step host as its probe last saw it, asking again in the background; absent, `GET /v1/machines` lists the mini alone */
  stepHostReadings?: () => Promise<readonly StepHostReading[]>
  /** the server's version and start time with the host's busiest processes; absent, `GET /v1/host` is 503 */
  host?: {
    version: string
    startedAt: Date
    top: () => Promise<{ topByCpu: HostProcess[]; topByMemory: HostProcess[] }>
  }
  /** the owner's visit marker, moved by `POST /v1/since/visit` alone; absent, that verb answers 503 and `GET /v1/since` reads from the stored start */
  visits?: UnitOfWork<{ visits: VisitStore }>
  /** the accounts with the offers that run, for `GET /v1/now`'s dates and head; absent: it names none */
  accounts?: () => Promise<Result<AccountsView, PortError>>
  /** the owner's visit mark began a new visit after two hours or more away: the desk pass starts at once (never awaited, never throws) */
  onReturn?: () => void
  /** he is back after four hours or more: the Queue Manager looks at what is open */
  onLongReturn?: () => void
  /** the duration of a repo's finished CI runs; absent, `GET /v1/retro` has check figures only */
  ciTimes?: CiTimes
  /** shifts a team member may begin in a day (`config/team.json`); absent, `GET /v1/team` says no cap */
  teamCap?: number
  /** the team members this server runs (`FACTORY_TEAM`), for `GET /v1/flow-map`; absent, none */
  teamMembers?: readonly string[]
  /** a team member's packet (`compose-packet.ts`); absent, `GET /v1/packet/:member` is 503 */
  packet?: PacketRead
  /** the host's live merge line (`GET /v1/issues/:id/spans`); absent, the read says it did not answer */
  mergeLine?: MergeStanding
  /** the same line asked for every worktree at once (`GET /v1/at-work`); absent, the read says it did not answer */
  mergeStandings?: MergeStandings
  /** what a remote lead's transcript copy ends on; absent, its running turn is not heard */
  remoteLine?: (session: string) => RemoteLine | undefined
  /** the host's merge lines now, read for the running hour of `GET /v1/bottleneck`; absent, that hour's merge line is not known */
  mergeLines?: MergeLines
  /** `FACTORY_STEP_BOX_PROJECTS` */
  boxProjects?: readonly string[]
  /** the settings in force the capacity loop tunes; absent, `GET /v1/capacity-loop` is 503 */
  capacityConstants?: CapacityConstants
  /** the transcript archive: `GET /v1/retro` names an archived transcript where Claude's own is gone */
  archiveDir?: string
  /** the data directory `scripts/deploy.sh` writes `deploys.log` into; absent, `GET /v1/throughput` has no deploys */
  dataDir?: string
  /** the owner's Herdr groups file the Projects table groups by; absent or unreadable, every project is in Other */
  projectGroupsFile?: string
  /** the plans with each row's state, for the roadmap reads; absent, no plan is open */
  roadmapPlans?: RoadmapPlans
  /** the products file; unset, `config/products.json` */
  productsFile?: string
  /** the counting epoch (`config/throughput.json`): the throughput, capacity-loop, friction and retro reads count nothing before it; absent, everything counts */
  epoch?: Date | null
  /** the tenant class's budget and the repo its findings are filed on; absent, the defaults */
  tenantBudget?: { project: string; budgetMib: number }
  /** the host's cores, for the Throughput read to name beside the load */
  cores?: number
  /** the step hosts with the projects the owner admitted to each, for the Throughput and capacity-loop reads; absent, none */
  stepHosts?: readonly { name: string; projects: readonly string[] }[]
  /** the hosted CI jobs at once the account allows (`FACTORY_CI_CAP_JOBS`) */
  ciCapJobs?: number
  /** what the step hosts that say so offer now, by name (the MacBook's runner mode); absent, none does */
  stepHostOffers?: () => ReadonlyMap<string, RemoteOffer>
  now?: () => Date
  /** the loop runner's loops, for the hung ones in `GET /v1/faults`; absent, none */
  loops?: () => readonly LoopView[]
  /** how long a timed wait with Issues behind it must last to reach Needs you; absent, the default (`FACTORY_LONG_WAIT_MS`) */
  longWaitMs?: number
  /** the settings written with an end, which Needs you lists while they hold */
  timed?: readonly TimedSetting[]
  /** the artifact contents `read yours` counts words in; absent, a review has no time */
  blobs?: BlobStore
}

/** `QueueReason` of the contract from the capacity use case's entries (`main.ts` binds it). */
export const queueReasonMap = (
  entries: readonly {
    issue: string
    reason: {
      kind: z.infer<typeof QueueReasonSchema>['kind']
      message: string
      opensAt: Date | null
      cause?: WaitTime
    } | null
    reasons?: readonly { kind: string }[]
  }[],
): QueueReasons =>
  new Map(
    entries.flatMap((entry) =>
      entry.reason
        ? [
            [
              entry.issue,
              {
                ...entry.reason,
                opensAt: entry.reason.opensAt?.toISOString() ?? null,
                ...(entry.reasons ? { kinds: entry.reasons.map((r) => r.kind) } : {}),
              },
            ] as const,
          ]
        : [],
    ),
  )

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }),
  { status: 503 },
)

/** Each machine as `read machines` says it, names whole: the callers redact what they show. */
async function machinesOf(deps: ReadModelDeps, now: Date) {
  const [machine, hosts] = await Promise.all([deps.machine?.().catch(() => null), deps.stepHostReadings?.() ?? []])
  return readMachines(deps.sql, {
    now,
    mini: {
      load: machine?.load ?? null,
      loadCeiling: machine?.loadCeiling ?? null,
      slots: deps.capacityConstants?.slots ?? null,
    },
    hosts,
  })
}

const noProject = (name: string) =>
  Response.json(ErrorBody.parse({ error: `no project ${name}`, code: 'not_found' }), { status: 404 })

const noMachine = () =>
  Response.json(ErrorBody.parse({ error: 'the host cannot be read in this process', code: 'unavailable' }), {
    status: 503,
  })

const noHost = () =>
  Response.json(ErrorBody.parse({ error: 'the host history is not wired in this process', code: 'unavailable' }), {
    status: 503,
  })

/**
 * `GET /v1/finders` prices every finder with its own usage-schema reads (64 finders, about 5 queries each, in turn): 3.6 s at a
 * load of 14 and up to 18 s at 30, and every Console poll started another full run (2026-12-17: 102 of about 200 slow answers
 * in 30 minutes lifted the route p95 to 3.2 s). A finished answer is reused this long; the figures move by the day.
 */
const FINDERS_FRESH_MS = 120_000

/** `GET /v1/agents` prices each loop's and member's Issues against the usage schema, as the finders do: kept as long. */
const AGENTS_FRESH_MS = 120_000

/**
 * How long a kept answer is still served, while one background run replaces it, once its keep has ended: the poll after a
 * keep never waits on the full run (2026-12-17: those waiters were the 2 to 14 s answers of the route p95 after #1636 and #1639).
 */
const STALE_SERVE_MS = 300_000

/** `GET /v1/seats` reads the window's Issues twice (the seat table and the tripwire's longer window): a finished answer is reused this long per window. */
const SEATS_FRESH_MS = 120_000

/** `GET /v1/kpis` reads the window and its history and takes up to three pool connections (p95 22.8 s in the week to 2026-12-24): kept as the seats are. */
const KPIS_FRESH_MS = 120_000
/** `GET /v1/week-spend` reads five weeks of usage in about ten seconds: a finished answer is reused this long. */
const WEEK_FRESH_MS = 120_000

/**
 * How old a stored reading grows before the loop renews it (`kernel/stored-readings.ts`): under the age at which the
 * Console calls its figure old (`queries/now.ts`). The week's sums and the finders cost seconds; the others under one.
 */
const WEEK_STORED_MS = 300_000
const FINDERS_STORED_MS = 300_000
const READING_STORED_MS = 105_000

/** What the Console asks for, which is what is stored; other keys are read as they are asked. */
const WEEK_KEY = JSON.stringify({ weeks: 4, redact: false })
const FOLLOW_KEYS = ['7', '28']

/** `GET /v1/capacity-loop` scans days of host samples (2 to 5 s at a load of 20) and the Console asks every minute or so. */
const CAPACITY_FRESH_MS = 60_000

/** `GET /v1/throughput` costs seconds of database time over figures that cover hours (2026-12-24: 28 calls in 90 s, 226 database seconds). */
const THROUGHPUT_FRESH_MS = 60_000

/** The polled screens (needs, flow, pulse, friction): a finished answer serves the polls for this long. */
const POLLED_FRESH_MS = 30_000
/** One reading of what waits on him serves `needs` and `yours` this long: how much older than its ask either answer may be. */
const SCOPED_FRESH_MS = 15_000
/** A Console poll sends this header and may be served a finished answer; on the polled screens every other reader (the CLI, a script) reads fresh. `/v1/finders` and `/v1/capacity-loop` serve their kept answer to every caller. */
const POLL_HEADER = 'x-factory-poll'
export const pollMode = (request: Request) => (request.headers.get(POLL_HEADER) === '1' ? 'poll' : 'fresh')
/** The Console's screens read `/v1/now`, `at-work`, `look-at` and a chat without the header: its ask is a poll too. */
export const screenMode = (request: Request) => (callerOf(request) === 'console' ? 'poll' : pollMode(request))
/** `/v1/needs` as it is kept: the whole list and the product of each matter, to narrow it by `?product` */
const KeptNeeds = z.object({ model: NeedsModel, matters: z.array(z.string().nullable()) })

interface LibraryAsk {
  product?: string | undefined
  past: boolean
  agents: boolean
}

/** the polled runs keep the answer of a poll only: their keys end in `|poll` */
export const polled = {
  keepMs: POLLED_FRESH_MS,
  staleMs: STALE_SERVE_MS,
  keeps: (key: string) => key.endsWith('|poll'),
}

/** A change says what it moves, so an answer nothing moved is served; what no change announces shows within this. */
const KEPT_STALE_MS = 60_000
/** the run of a read `KEPT_READS` names */
const keptRead = (read: KeptRead) => ({ ...polled, staleMs: KEPT_STALE_MS, movedBy: KEPT_READS[read] })

/** Fix-follow looks back further than the other reads: a ship younger than 72 hours is in no share. */
const FIX_FOLLOW_DAYS = 14
const READY_SUMMARY =
  "ready Issues in queue order; with --explain every other open Issue's root: the walk down its open waits to the nodes that wait on nothing in the graph, the most stuck of those and of the gates and holds on the way, classed work (running or ready), gate, owner, held (a broken edge, a stall, a cycle) or stranded (a drained project, a paused plan), grouped by root with what it holds, the cycles and the critical path; --plan, --repo and --product narrow it"

/** Follow-ups read a month: the owner comes back to a ship in the two weeks after it. */
const FOLLOW_UPS_DAYS = 30

/** What `GET /v1/faults` and the count in `GET /v1/now` read from. */
export const faultSources = (
  deps: Pick<ReadModelDeps, 'sql' | 'loops' | 'productsFile' | 'stepHostReadings'>,
): FaultSources => ({
  sql: deps.sql,
  loops: deps.loops ?? (() => []),
  productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE,
  serverHosts: async () =>
    ((await deps.stepHostReadings?.()) ?? []).filter((host) => host.kind === 'server').map((host) => host.name),
})

/** The callers that hear a work repo's names: the owner, his delegates and the Console listener. */
const seesWorkNames = (who: Caller): boolean =>
  who === 'owner' || who === 'orchestrator' || who === 'hermes' || who === 'console'

/**
 * The Console's computed screens, all `GET /v1/*`: what waits on the owner, the Issues by state, the chain, the KPIs and
 * the friction. `caller` says who is reading; the read token gets work-repo text replaced. Unbound (the OpenAPI document
 * alone), the routes answer 503.
 */
export const readModelRoutes = (
  deps: ReadModelDeps | undefined,
  caller: (request: Request) => Caller = callerOf,
  line: Turns = readLine(),
) => {
  const now = () => (deps?.now ?? (() => new Date()))()
  const days = (query: { days?: string | undefined }) => (query.days === undefined ? DEFAULT_DAYS : Number(query.days))
  /** the last week-spend read that found the usage database, else when this server started (not `now()`: tests count its calls) */
  let weekSpendReadAt = new Date()
  /** the polled screens: concurrent asks for one answer share one run (a key is what the answer depends on) */
  /** the one reading of what waits on him, unredacted: `needs` and `yours` both answer from it */
  const scopedRun = sharedRun(
    async (_key: string) => {
      if (!deps) return null
      const [queue, groups, productsFile] = await Promise.all([
        deps.queueReasons?.().catch(() => null),
        readProjectGroups(deps.projectGroupsFile),
        readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE),
      ])
      const needs = await requestPart('needs.read', () =>
        readNeeds(deps.sql, now(), {
          longWaitMs: deps.longWaitMs,
          timed: deps.timed,
          seatTable: deps.seatTable,
          epoch: deps.epoch,
          queue,
          roadmap: { plans: deps.roadmapPlans ?? (async () => []), groups, productsFile },
        }),
      )
      return { needs, productsFile }
    },
    { keepMs: SCOPED_FRESH_MS, keeps: polled.keeps, movedBy: KEPT_READS.needs },
  )
  /**
   * The mark of `needs`' stored reading is in the key: one asked for because a thing was just written is never answered
   * from a reading made before it.
   */
  const scopedNeeds = async (key: string) =>
    deps ? scopedRun(`needs|${await askedStamp(deps.sql)}|${key.endsWith('|poll') ? 'poll' : 'fresh'}`) : null
  const readNeedsAnswer = async (key: string) => {
    const scoped = await scopedNeeds(key)
    if (!scoped) return null
    const options = { redact: key.startsWith('redact') }
    return {
      model: NeedsModel.parse(needsModel(scoped.needs, options)),
      matters: matterProducts(scoped.needs, options),
    }
  }
  const needsRun = sharedRun(readNeedsAnswer, keptRead('needs'))
  const readYoursAnswer = async (key: string) => {
    const scoped = await scopedNeeds(key)
    if (!deps || !scoped) return null
    return YoursModel.parse(await readYours(deps.sql, scoped.needs, deps.blobs, scoped.productsFile))
  }
  const yoursRun = sharedRun(readYoursAnswer, keptRead('yours'))
  const settledRun = sharedRun(async (key: string) => {
    if (!deps) return null
    const [days] = key.split('|')
    const productsFile = await readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
    return SettledModel.parse(await readSettled(deps.sql, { now: now(), days: Number(days), productsFile }))
  }, keptRead('settled'))
  const flowRun = sharedRun(async (key: string) => {
    if (!deps) return null
    const { redact, repo } = JSON.parse(key.slice(0, key.lastIndexOf('|'))) as { redact: boolean; repo?: string }
    const queue = await deps.queueReasons?.().catch(() => null)
    return FlowModel.parse(
      await readFlow(deps.sql, { now: now(), repo, queue: queue ?? undefined, redact, seatTable: deps.seatTable }),
    )
  }, keptRead('flow'))
  const pulseRun = sharedRun(async (key: string) => {
    if (!deps) return null
    const sources = { ...deps, machine: deps.machine, productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE }
    return PulseModel.parse(await readPulseModel(sources, { now: now(), redact: key.startsWith('redact') }))
  }, keptRead('pulse'))
  /** a poll's way to a reading: stored where this process keeps them, else `run`. Every other caller reads as it did. */
  const stored = <T>(spec: ReadingSpec<T>, run = spec.read): ((key: string) => Promise<T | null>) =>
    deps?.readings?.reading({ ...spec, other: run }) ?? run
  /**
   * What a page shows first is answered from the last reading, after a restart too, while no person wrote and nothing was
   * asked of him since.
   */
  const firstLook = <T>(spec: Pick<ReadingSpec<T>, 'name' | 'parse' | 'read'> & { key: string }, run = spec.read) =>
    stored(
      {
        ...spec,
        everyMs: POLLED_FRESH_MS,
        keys: [spec.key],
        freshAfterWrite: true,
        stamp: () => (deps ? askedStamp(deps.sql) : Promise.resolve('')),
      },
      run,
    )
  const needsKept = firstLook(
    {
      name: 'needs',
      key: 'full|poll',
      parse: (value) => KeptNeeds.parse(value),
      read: readNeedsAnswer,
    },
    needsRun,
  )
  const yoursKept = firstLook(
    { name: 'yours', key: 'yours|poll', parse: (value) => YoursModel.parse(value), read: readYoursAnswer },
    yoursRun,
  )
  const readLibraryAnswer = async (key: string) => {
    if (!deps) return null
    const { product, past, agents } = JSON.parse(key) as LibraryAsk
    const productsFile = deps.productsFile ?? DEFAULT_PRODUCTS_FILE
    const model = await readLibrary(deps.sql, {
      now: now(),
      shelf,
      productsFile: await readProductsFile(productsFile),
      product: await productNamed(productsFile, product, async () => (deps ? loadProjects(deps.sql) : [])),
      past,
      agents,
    })
    return LibraryModel.parse(model)
  }
  /** the library as every page asks for it: no product, the past and the agents' documents as numbers */
  const libraryKept = firstLook({
    name: 'library',
    key: JSON.stringify({ past: false, agents: false } satisfies LibraryAsk),
    parse: (value) => LibraryModel.parse(value),
    read: readLibraryAnswer,
  })
  const readFinders = async (_key: string) => {
    if (!deps) return null
    return FindersModel.parse(await finders(loopReads(deps.sql), now(), { cost: issueCosts(deps.sql).ofIssues }))
  }
  const findersShared = sharedRun(readFinders, { keepMs: FINDERS_FRESH_MS, staleMs: STALE_SERVE_MS })
  const findersPolled = stored(
    {
      name: 'finders',
      everyMs: FINDERS_STORED_MS,
      keys: ['all'],
      parse: (value) => FindersModel.parse(value),
      read: readFinders,
    },
    findersShared,
  )
  const seatsRun = sharedRun(
    async (key: string) => {
      if (!deps) return null
      return SeatsModel.parse(
        await readSeats(deps.sql, {
          now: now(),
          days: Number(key),
          epoch: deps.epoch ?? null,
          open: (await deps.openState?.().catch(() => null)) ?? { when: 'always', claudeShort: null },
        }),
      )
    },
    { keepMs: SEATS_FRESH_MS, staleMs: STALE_SERVE_MS, afterWritesOnly: true },
  )
  const readWeek = async (key: string) => {
    if (!deps) return null
    const { weeks, redact } = JSON.parse(key) as { weeks: number; redact: boolean }
    const resets = deps.resetLedger?.() ?? []
    const productsFile = await readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
    const offers = deps.weekOffers?.() ?? []
    const input = { now: now(), weeks, redact, resets, offers, productsFile, lastReadAt: weekSpendReadAt }
    const model = WeekSpendModel.parse(await readWeekSpend(deps.sql, input))
    if (model.unavailable === null) weekSpendReadAt = input.now
    return model
  }
  const weekShared = sharedRun(readWeek, { keepMs: WEEK_FRESH_MS, staleMs: STALE_SERVE_MS })
  const weekPolled = stored(
    {
      name: 'week-spend',
      everyMs: WEEK_STORED_MS,
      keys: [WEEK_KEY],
      parse: (value) => WeekSpendModel.parse(value),
      keeps: (model) => model.unavailable === null,
      read: readWeek,
    },
    weekShared,
  )
  const readInsightsModel = async (_key: string) => {
    if (!deps) return null
    const rows = await readProductRows(deps.sql, deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
    return InsightsModel.parse(await readInsights(deps.sql, now(), (repo) => rows.rowOf(repo) || repo))
  }
  const insightsRun = stored({
    name: 'insights',
    everyMs: READING_STORED_MS,
    keys: ['all'],
    parse: (value) => InsightsModel.parse(value),
    // "Not useful" takes a card off: the next read says so
    freshAfterWrite: true,
    read: readInsightsModel,
  })
  const readDecisions = async (days: string) => {
    if (!deps) return null
    const productsFile = await readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
    return DecisionResultsModel.parse(
      await readDecisionResults(deps.sql, { now: now(), days: Number(days), productsFile }),
    )
  }
  const decisionsRun = stored({
    name: 'decision-results',
    everyMs: READING_STORED_MS,
    keys: [String(DECISION_RESULTS_DAYS)],
    parse: (value) => DecisionResultsModel.parse(value),
    freshAfterWrite: true,
    read: readDecisions,
  })
  const readFollow = async (days: string) => {
    if (!deps) return null
    const rows = await readProductRows(deps.sql, deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
    const productOf = (repo: string): string => rows.rowOf(repo) || repo
    return FixFollowModel.parse(await readFixFollow(deps.sql, { now: now(), days: Number(days), productOf }))
  }
  const followRun = stored({
    name: 'fix-follow',
    everyMs: READING_STORED_MS,
    keys: FOLLOW_KEYS,
    parse: (value) => FixFollowModel.parse(value),
    read: readFollow,
  })
  /** The figures over days (kpis, seats, agents, capacity-loop, friction) are sums over a window: they follow a person's write alone, so a heard change does not end them. */
  const kpisRun = sharedRun(
    async (key: string) => {
      if (!deps) return null
      return KpiModel.parse(
        await readKpis(deps.sql, {
          now: now(),
          days: Number(key),
          epoch: deps.epoch ?? null,
          ...(deps.quotaAtReset ? { quotaAtReset: deps.quotaAtReset } : {}),
        }),
      )
    },
    { keepMs: KPIS_FRESH_MS, staleMs: STALE_SERVE_MS, afterWritesOnly: true },
  )
  const agentsRun = sharedRun(
    async (key: string) => {
      if (!deps) return null
      return AgentsModel.parse(await readAgents(deps.sql, { now: now(), days: Number(key) }))
    },
    { keepMs: AGENTS_FRESH_MS, staleMs: STALE_SERVE_MS, afterWritesOnly: true },
  )
  /** the capacity loop's figures by the days asked: the unredacted model, redacted per caller after the run */
  const capacityRun = sharedRun(
    async (key: string) => {
      if (!deps?.capacityConstants) return null
      return readCapacityLoop(deps.sql, {
        now: now(),
        days: Number(key),
        constants: deps.capacityConstants,
        epoch: deps.epoch ?? null,
        ...(deps.stepHosts === undefined ? {} : { stepHosts: deps.stepHosts.map((host) => host.name) }),
        ...(deps.stepHostOffers === undefined ? {} : { stepHostOffers: deps.stepHostOffers() }),
        ...(deps.stepHosts === undefined
          ? {}
          : { stepProjects: [...new Set(deps.stepHosts.flatMap((host) => host.projects))] }),
        ...(deps.boxProjects === undefined ? {} : { boxProjects: deps.boxProjects }),
      })
    },
    { keepMs: CAPACITY_FRESH_MS, staleMs: STALE_SERVE_MS, afterWritesOnly: true },
  )
  /** the throughput model by the hours asked: the unredacted model, redacted per caller after the run */
  const throughputRun = sharedRun(
    async (key: string) => {
      if (!deps) return null
      return ThroughputModel.parse(
        await readThroughput(deps.sql, {
          now: now(),
          hours: Number(key),
          dataDir: deps.dataDir,
          tenantBudget: deps.tenantBudget,
          ...(deps.cores === undefined ? {} : { cores: deps.cores }),
          epoch: deps.epoch ?? null,
          queue: await deps.queueReasons?.().catch(() => null),
          ...(deps.ciCapJobs === undefined ? {} : { ciCapJobs: deps.ciCapJobs }),
          ...(deps.stepHosts === undefined
            ? {}
            : {
                stepRemoteProjects: [...new Set(deps.stepHosts.flatMap((host) => host.projects))],
                stepHosts: deps.stepHosts.map((host) => host.name),
              }),
        }),
      )
    },
    { keepMs: THROUGHPUT_FRESH_MS, staleMs: STALE_SERVE_MS },
  )
  const faultsRun = sharedRun(async (_key: string) => {
    if (!deps) return null
    return FaultsModel.parse(await readFaults(faultSources(deps), now()))
  }, keptRead('faults'))
  const machineUse = machineUseReader()
  const projectsRun = sharedRun(async (_key: string) => {
    if (!deps) return null
    const queue = await deps.queueReasons?.().catch(() => null)
    const groups = await readProjectGroups(deps.projectGroupsFile)
    return readProjectIndex(deps.sql, { now: now(), groups, queue: queue ?? undefined })
  }, keptRead('project-index'))
  const frictionRun = sharedRun(
    async (key: string) => {
      if (!deps) return null
      return FrictionModel.parse(
        await readFriction(deps.sql, {
          now: now(),
          days: Number(key.split('|')[0]),
          compare: true,
          epoch: deps.epoch ?? null,
        }),
      )
    },
    { ...polled, afterWritesOnly: true },
  )
  /** no key part for redaction: the policy keeps the read token off this route and nothing in the answer is masked */
  const testFailuresRun = sharedRun(
    async (key: string, signal) => {
      if (!deps) return null
      const asked = JSON.parse(key) as { repo: string; hours: number; test?: string }
      return TestFailuresModel.parse(await readTestFailures(stoppingSql(deps.sql, signal), { now: now(), ...asked }))
    },
    { line },
  )
  const redactKey = (request: Request) => (caller(request) === 'read' ? 'redact' : 'full')
  /** `read ready` and `plan ready` are one read under both nouns */
  const ready = async (request: Request, query: ReadyQuery) => {
    if (!deps) return unavailable
    const [queue, queueOrder, groups, productsFile] = await Promise.all([
      deps.queueReasons?.().catch(() => null),
      deps.queueOrder?.().catch(() => null),
      readProjectGroups(deps.projectGroupsFile),
      readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE),
    ])
    const model = await readReady(deps.sql, {
      now: now(),
      queue,
      queueOrder,
      redact: caller(request) === 'read',
      plan: query.plan,
      repo: query.repo,
      product: await productNamed(deps.productsFile ?? DEFAULT_PRODUCTS_FILE, query.product, async () =>
        deps ? loadProjects(deps.sql) : [],
      ),
      explain: query.explain === 'true',
      groups,
      productsFile,
    })
    return Response.json(ReadyModel.parse(model))
  }
  const horizonOptions = async () => {
    const [queue, productsFile] = await Promise.all([
      deps?.queueReasons?.().catch(() => null),
      readProductsFile(deps?.productsFile ?? DEFAULT_PRODUCTS_FILE),
    ])
    return { now: now(), queue, productsFile, seatTable: deps?.seatTable }
  }
  const readRoadmapModel = async (_key: string) => {
    if (!deps) return null
    const options = { ...(await horizonOptions()), slate: slateOf, keptPicture: deps.keptPicture }
    return PlanRoadmapModel.parse(await readPlanRoadmap(deps.sql, options))
  }
  /** one plan for its own page: nothing is kept, and a finished one is on `recent` however old */
  const readPlanOfRoadmap = async (plan: string) => {
    if (!deps) return null
    const options = { ...(await horizonOptions()), slate: slateOf, keptPicture: deps.keptPicture }
    const found = await readPlanRoadmap(deps.sql, { ...options, only: new Set([plan]), alone: true })
    return PlanRoadmapModel.parse(found)
  }
  /** in the first paint of the Overview and of every chat, and a graph a plan to work out: a poll takes the kept one */
  const roadmapPolled = stored({
    name: 'plan-roadmap',
    everyMs: READING_STORED_MS,
    keys: ['all'],
    parse: (value) => PlanRoadmapModel.parse(value),
    freshAfterWrite: true,
    behindAfterWrite: true,
    // a plan or a row just synced is on the roadmap at the next ask: a chat's Plan tab reads its steps from it
    stamp: async () => (deps ? planStamp(deps.sql) : ''),
    read: readRoadmapModel,
  })
  return new Elysia({ prefix: '/v1' })
    .get(
      '/yours',
      async ({ request }) => {
        const model = await yoursKept(`yours|${pollMode(request)}`)
        return model ? Response.json(model) : unavailable
      },
      {
        response: { 200: YoursModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.yours',
          summary:
            'what is his as matters (open Errands about one thing are one; chat questions and quarantined signals among them), grouped by where he does it, with minutes, what ends first and the one sentence that counts them',
        },
      },
    )
    .get(
      '/settled',
      async ({ query, request }) => {
        const days = query.days ?? String(SETTLED_DEFAULT_DAYS)
        const model = await settledRun(`${days}|${pollMode(request)}`)
        return model ? Response.json(model) : unavailable
      },
      {
        query: SettledQuery,
        response: { 200: SettledModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.settled',
          summary:
            'settled without him: what ended without his answer in the last days (1 to 30, default 7), newest first, at most 100 with the count left out; matters their check or lead closed, Decisions and gate defaults, pauses and plan changes a chat made on its own, cures the factory put first and lent places; each with its proof, who ended it and the one way back',
        },
      },
    )
    .get(
      '/faults',
      async ({ request }) => {
        const model = await faultsRun(`faults|${pollMode(request)}`)
        return model ? Response.json(model) : unavailable
      },
      {
        response: { 200: FaultsModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.faults',
          summary:
            'what is broken now and what was in the last 24 hours, one entry per event: a product a monitor cannot reach (incidents that wait on one another are one; a backup or drift report, a threshold and a finding are not broken), a machine away with its alerts, GitHub refusing or its reads used up, an account signed out, the factory’s loops or readings standing still. Each says whom it hits (others, him, agents), since when, the change before it, the Issue on it, when it is looked at again, the act of his if one helps, and the times of its steps. A work repo is counted and never named. A limit is no fault',
        },
      },
    )
    .get(
      '/needs',
      async ({ query, request }) => {
        const read = await needsKept(`${redactKey(request)}|${pollMode(request)}`)
        if (!read) return unavailable
        const { model, matters } = read
        // filtered after the redaction, so a product the caller may not read is never matched
        const product = await productNamed(deps?.productsFile ?? DEFAULT_PRODUCTS_FILE, query.product, async () =>
          deps ? loadProjects(deps.sql) : [],
        )
        return Response.json(product === undefined ? model : needsOfProduct(model, product, matters))
      },
      {
        query: NeedsQuery,
        response: { 200: NeedsModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.needs',
          summary:
            "the owner's list: open Decisions, artifacts awaiting a verdict, Reports that ask for his comments, open owner gates and open Errands (counts.yours is the count of the matters of read yours), intake beside them (quarantined signals, long waits) and what he set himself (setByYou); within a kind, the item that holds the most first, then newest (owner gates: oldest first); defaulted: the gate defaults taken, to overrule; and next: at most 5 lines across kinds, his acts and holds by rows plus Issues held, then the product to plan; each item says its plan and product, and ?product keeps one product's items and counts",
        },
      },
    )
    .get(
      '/queue',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const look = deps.lastLook?.() ?? null
        const who = caller(request)
        const product = await productNamed(deps.productsFile ?? DEFAULT_PRODUCTS_FILE, query.product, async () =>
          loadProjects(deps.sql),
        )
        return Response.json(
          QueueListModel.parse(
            await readQueueList(
              {
                sql: deps.sql,
                productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE,
                look: look && { at: look.at, queue: look.queue, reasons: queueReasonMap(look.queue) },
                oldAfterMs: deps.queueLookOldMs,
              },
              // a work repo's words are for the owner, his delegate and his Console alone
              {
                now: now(),
                query: { ...query, product },
                names: who === 'owner' || who === 'orchestrator' || who === 'console',
              },
            ),
          ),
        )
      },
      {
        query: QueueListQuery,
        response: { 200: QueueListModel, ...errorResponses(400, 503) },
        detail: {
          operationId: 'read.queue',
          summary:
            "what stands in line, as admission's newest look left it: each queued Issue with its place, whether it can start, every reason, what ends the first and when; over 'can start' and 'cannot yet' counted as `read now` counts them. It never looks itself; `look.state` says unread or old",
        },
      },
    )
    .get(
      '/flow',
      async ({ query, request }) => {
        const model = await flowRun(
          `${JSON.stringify({ redact: caller(request) === 'read', repo: query.repo })}|${pollMode(request)}`,
        )
        return model ? Response.json(model) : unavailable
      },
      {
        query: z.object({ repo: z.string().min(1).max(200).optional() }),
        response: { 200: FlowModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.flow',
          summary:
            "the Issues by stored state (settling, queued, working, waiting, watching), what closed in the last day, the three counts (queued, at work, proving) each with its reasons and how many in work run, per project and in all, and the queue state per scope; --repo limits the Issues by state, what closed and the projects to one repo (the counts in all, the trend and the queue states stay the factory's)",
        },
      },
    )
    .get(
      '/pulse',
      async ({ request }) => {
        const model = await pulseRun(`${redactKey(request)}|${pollMode(request)}`)
        return model ? Response.json(model) : unavailable
      },
      {
        response: { 200: PulseModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.pulse',
          summary:
            "the factory's pulse in one read: the headline (one sentence: shipped and planned in 24 h, what waits on the owner, what is held behind his items, how long the queued work lasts, which products have nothing queued, with its segments), the runway that sentence was built from (`read runway`'s model), the flow line (shipped in the last hour against the median hour of 7 days, the strongest rising queue reason, stale after 5 minutes), exceptions (stalled leads, projects red in production), every open Issue in one of five states (running: at work, proving, waiting, ready, held) with the three oldest waits or holds, the holds with who set them and what ends them, what holds the factory back this minute as `read limit` judges it, and the resources with figures within their line that are not it",
        },
      },
    )
    .get(
      '/letter',
      async ({ query }) => {
        if (!deps) return unavailable
        return Response.json(LetterModel.parse(await readLetter(deps.sql, query.day)))
      },
      {
        query: LetterQuery,
        response: { 200: LetterModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.letter',
          summary:
            "the owner's daily letter as it was built and sent: the newest, or the one of --day; null before the first. Never for the read token: it quotes Report titles, plan names and the reasons of pauses and drains",
        },
      },
    )
    .get(
      '/team',
      async ({ request }) => {
        if (!deps) return unavailable
        const queue = await deps.queueReasons?.().catch(() => null)
        const redact = caller(request) === 'read'
        const facts = await readTeamFacts(deps.sql, { now: now(), queue, redact })
        return Response.json(
          TeamModel.parse(teamOf({ ...facts, cap: deps.teamCap ?? null, running: deps.teamMembers ?? [], redact })),
        )
      },
      {
        response: { 200: TeamModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.team',
          summary:
            "each team member: state, last line and end state, shifts and wakes today against the cap, the share of shifts of 7 days that ended nothing, its open and overdue referrals, its acts of 24 hours that someone else undid, and the figure of its charter; the read token gets none of the members' words",
        },
      },
    )
    .get(
      '/packet/:member',
      async ({ params, query }) => {
        if (!deps?.packet) return unavailable
        const packet = await deps.packet({ member: params.member, since: query.since })
        if (packet.ok) return Response.json(PacketModel.parse(packet.value))
        const [status, code] =
          packet.error.kind === 'no_packet' ? ([404, 'not_found'] as const) : ([422, 'invalid_window'] as const)
        return Response.json(ErrorBody.parse({ error: packet.error.detail, code }), { status })
      },
      {
        params: z.object({ member: z.string() }),
        query: PacketQuery,
        response: { 200: PacketModel, ...errorResponses(404, 422, 503) },
        detail: {
          operationId: 'read.packet',
          summary:
            "a team member's packet for one shift: a Markdown text of capped sections (queue-manager: thirteen, 8,300 tokens; basalt-maintainer and throughput-manager: nine, 6,000 each) built in code from the factory's reads; a work repo contributes counts and no words",
        },
      },
    )
    .get(
      '/flow/trend',
      async ({ query }) => {
        if (!deps) return unavailable
        const window = query.window ?? FLOW_TREND_DEFAULT_WINDOW
        const bucket = query.bucket ?? flowTrendBucketOf(window)
        return Response.json(FlowTrendSeries.parse(await readFlowTrend(deps.sql, { now: now(), window, bucket })))
      },
      {
        query: FlowTrendQuery,
        response: { 200: FlowTrendSeries, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.flow-trend',
          summary:
            'Issue counts over time: the Issues counted as running, queued, at work (running and the waits), proving, waiting and with a lead (running and checking) over a window (24h by hour, 7d by hour, 30d by day; default 7d by hour), per bucket the peak and the average, computed from the applied events; counts only',
        },
      },
    )
    .get(
      '/projects',
      async ({ request }) => {
        const model = await projectsRun(`index|${pollMode(request)}`)
        if (!model) return unavailable
        // the read token hears no word of a work project, not even that it exists (NL18)
        const redact = caller(request) === 'read'
        if (!redact) return Response.json(ProjectIndexModel.parse(model))
        // and no group label only work projects fill: the owner's file may name an employer
        const projects = model.projects.filter((p) => !p.work)
        const groupsLeft = model.groups.filter((group) => projects.some((p) => p.group === group))
        return Response.json(ProjectIndexModel.parse({ ...model, projects, groups: groupsLeft }))
      },
      {
        response: { 200: ProjectIndexModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.project-index',
          summary:
            "every project the factory has read, in the owner's Herdr groups, with its counts (done in 7 days, the three counts queued, at work, proving with their reasons, and how many at work run), when it last shipped, cycle and queue wait medians against the 7 days before, its production lamp, plan rows done, running leads, what its newest full hygiene pass found; a project is one repo (how a product of several stands: read product); the read token gets no work project",
        },
      },
    )
    .get(
      '/projects/:name',
      async ({ params, request }) => {
        if (!deps) return unavailable
        const redact = caller(request) === 'read'
        const queue = await deps.queueReasons?.().catch(() => null)
        const page = await readProjectPage(deps.sql, {
          now: now(),
          name: projectParam(params.name),
          redact,
          queue: queue ?? undefined,
        })
        return page ? Response.json(ProjectPageModel.parse(page)) : noProject(projectParam(params.name))
      },
      {
        params: z.object({ name: z.string() }),
        response: { 200: ProjectPageModel, ...errorResponses(404, 503) },
        detail: {
          operationId: 'read.project-page',
          summary:
            "one project's page: a project is one repo (a product: read product); its counts, what shipped in 7 days with daily bars, and its production facts (Issues in Watch, incidents, regressions, the monitors that file alerts in it); the read token gets 404 for a work project and no monitors",
        },
      },
    )
    .get(
      '/projects/:name/setup',
      async ({ params, request }) => {
        if (!deps) return unavailable
        const redact = caller(request) === 'read'
        const model = await readProjectSetup(deps.sql, {
          now: now(),
          name: projectParam(params.name),
          schema: PROJECT_SCHEMA,
          redact,
          self: deps.dataDir ? { repo: CONSOLE_REPO, dataDir: deps.dataDir } : undefined,
        })
        return model ? Response.json(ProjectSetupModel.parse(model)) : noProject(projectParam(params.name))
      },
      {
        params: z.object({ name: z.string() }),
        response: { 200: ProjectSetupModel, ...errorResponses(404, 503) },
        detail: {
          operationId: 'read.project-setup',
          summary:
            "one project's project.yaml in force as a form: each setting in the schema's order with its description, value, whether that is the default, and how it is edited (kind, choices, unit, label, group), and the file with its defaults filled in as YAML; the read token gets 404 for a work project",
        },
      },
    )
    .get(
      '/projects/:name/hygiene',
      async ({ params, request }) => {
        if (!deps) return unavailable
        const redact = caller(request) === 'read'
        const model = await readProjectHygiene(deps.sql, { now: now(), name: projectParam(params.name), redact })
        return model ? Response.json(ProjectHygieneModel.parse(model)) : noProject(projectParam(params.name))
      },
      {
        params: z.object({ name: z.string() }),
        response: { 200: ProjectHygieneModel, ...errorResponses(404, 503) },
        detail: {
          operationId: 'read.project-hygiene',
          summary:
            "one project's hygiene: what the newest full pass found (findings, checks that did not run) with how each finding ended (filed, left out, refused), each probe (built-in, declared, opted out with its reason) with its run in that pass, and the last five passes; the read token gets 404 for a work project",
        },
      },
    )
    .get(
      '/machine',
      async () => {
        if (!deps) return unavailable
        const machine = await deps.machine?.().catch(() => null)
        if (!machine) return noMachine()
        return Response.json(MachineModel.parse({ at: now().toISOString(), ...machine }))
      },
      {
        response: { 200: MachineModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.machine',
          summary:
            "the host's 1-minute load and swap use with the ceilings above which no new lead is admitted; a reading that failed is null",
        },
      },
    )
    .get(
      '/machines',
      async ({ request }) => {
        if (!deps) return unavailable
        const model = await machinesOf(deps, now())
        const who = caller(request)
        if (seesWorkNames(who)) return Response.json(MachinesModel.parse(model))
        return Response.json(MachinesModel.parse(redactMachines(model, await loadOpenProjects(deps.sql))))
      },
      {
        response: { 200: MachinesModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.machines',
          summary:
            'every machine that runs work, the mini first: state with its reason, CPU and memory with its pressure, load against its ceiling, swap, the test steps running and waiting, and the last contact',
        },
      },
    )
    .get(
      '/places',
      async ({ query }) => {
        if (!deps) return unavailable
        const at = now()
        const [machines, open] = await Promise.all([machinesOf(deps, at), loadOpenProjects(deps.sql)])
        const model = await readPlaces(deps.sql, {
          now: at,
          window: query.window ?? '24h',
          machines,
          ciCapJobs: deps.ciCapJobs ?? DEFAULT_CI_CAP_JOBS,
          open,
        })
        return Response.json(PlacesModel.parse(model))
      },
      {
        query: PlacesQuery,
        response: { 200: PlacesModel, ...errorResponses(400, 503) },
        detail: {
          operationId: 'read.places',
          summary:
            'how full each place is: what it uses of its limit now, its share per hour of the last 24 hours or 7 days, what runs there and who waits, for the mini, the step hosts, GitHub’s hosted jobs and its API reads, under one sentence about the machines. A work repo’s steps are a count',
        },
      },
    )
    .get(
      '/machine-use',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const who = caller(request)
        const full = seesWorkNames(who)
        const model = await machineUse(deps.sql, {
          now: now(),
          hours: Number(query.hours ?? MACHINE_USE_DEFAULT_HOURS),
          hosts: deps.stepHosts?.map((host) => host.name) ?? [],
          open: full ? null : await loadOpenProjects(deps.sql),
          ...(query.step === undefined ? {} : { step: query.step }),
        })
        return Response.json(MachineUseModel.parse(model))
      },
      {
        query: MachineUseQuery,
        response: { 200: MachineUseModel, ...errorResponses(400, 503) },
        detail: {
          operationId: 'read.machine-use',
          summary:
            'how much of the test work each machine took over 1, 24, 168 or 336 hours: runs, CPU hours and share, red runs, what a start costs and how much slower than the mini, offered slot use, hours away or off, CPU hours by hour or day, why work stayed on the mini, and what the leads ran there outside test slots in the last 24 hours; with step, that one step’s runs and CPU hours by machine and by cause, whatever its rank',
        },
      },
    )
    .get(
      '/host',
      async () => {
        if (!deps) return unavailable
        if (!deps.host) return noHost()
        const at = now()
        const [samples, top, github] = await Promise.all([
          readHostSamples(deps.sql, at),
          deps.host.top(),
          readGithubBudget(deps.sql, at),
        ])
        return Response.json(
          HostHistoryModel.parse({
            at: at.toISOString(),
            version: deps.host.version,
            startedAt: deps.host.startedAt.toISOString(),
            samples,
            ...top,
            github,
          }),
        )
      },
      {
        response: { 200: HostHistoryModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.host',
          summary:
            "the host over the last 24 hours as one-minute samples (load, memory and swap use, a failed reading null), its top 8 processes by cpu and by resident memory, GitHub's core rate limit per hour with the server's own requests by caller, and the server's version and start time",
        },
      },
    )
    .get(
      '/test-failures',
      async ({ request, query }) => {
        if (!deps) return unavailable
        const hours = query.hours === undefined ? DEFAULT_HOURS : Number(query.hours)
        return Response.json(
          await testFailuresRun(JSON.stringify({ repo: query.repo, hours, test: query.test }), request.signal),
        )
      },
      {
        query: TestFailuresQuery,
        response: { 200: TestFailuresModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.test-failures',
          summary:
            "one repo's red or flaky `factory slot run` steps of the last hours (1 to 336, default 24), newest first: step, exit code, branch, commit, dirty, when, and the failed and flaky tests each recorded (suite, name, file); the newest runs are listed, and counts by step, by host and by test (with branches) cover them all; --test <words> keeps the runs and tests matching every word",
        },
      },
    )
    .get(
      '/since',
      async ({ request, query }) => {
        if (!deps) return unavailable
        const at = now()
        let since: Date
        if (query.from === undefined) since = await storedSince(deps.sql, at)
        else {
          since = new Date(query.from)
          const oldest = at.getTime() - SINCE_FROM_MAX_DAYS * 86_400_000
          if (since.getTime() > at.getTime() || since.getTime() < oldest) {
            return Response.json(
              ErrorBody.parse({
                error: `from: an instant no later than now and at most ${SINCE_FROM_MAX_DAYS} days back`,
                code: 'invalid_window',
              }),
              { status: 422 },
            )
          }
        }
        return Response.json(
          SinceModel.parse(await readSince(deps.sql, { now: at, since, redact: caller(request) === 'read' })),
        )
      },
      {
        query: SinceQuery,
        response: { 200: SinceModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.since',
          summary:
            "what happened since the owner was last here: shipped with verification, regressed, dropped, screened off, filed by origin and incidents opened, each counted once with the newest 8. It begins at the stored visit start, or at `from` (an ISO instant, at most 31 days back) when the caller picks a window. No read moves the visit marker, whoever reads: only the owner's `POST /v1/since/visit` does",
        },
      },
    )
    .post(
      '/since/visit',
      async ({ body }) => {
        if (!deps) return unavailable
        if (!deps.visits) {
          return Response.json(
            ErrorBody.parse({ error: 'the visit marker is not wired in this process', code: 'unavailable' }),
            { status: 503 },
          )
        }
        const at = now()
        const visit = await registerVisit(deps.visits, at)
        if (!visit.ok) {
          const error = `the visit marker could not be stored: ${visit.error.detail}`
          return Response.json(ErrorBody.parse({ error, code: 'unavailable' }), { status: 503 })
        }
        // his return is an event: the desk pass starts now, not at the loop's next tick
        if (visit.value.returned) deps.onReturn?.()
        if (visit.value.longAway) deps.onLongReturn?.()
        // the tap on the letter's link: the first open of a day stands, an unknown day changes nothing
        if (body?.letter) await postgresLetterStore(deps.sql).opened(body.letter, at)
        const band = await readSince(deps.sql, { now: at, since: visit.value.since, redact: false })
        const { returned, awayFrom, awayMs } = visit.value
        return Response.json(SinceVisit.parse({ ...band, returned, awayFrom: awayFrom?.toISOString() ?? null, awayMs }))
      },
      {
        body: SinceVisitRequest,
        response: { 200: SinceVisit, ...errorResponses(503) },
        detail: {
          operationId: 'read.since-visit',
          summary:
            "the owner's visit mark: he looked at the Console just now. Moves the visit marker (a new visit after 30 quiet minutes; two hours or more away is a return and starts the desk pass) and answers the band of the visit with whether it was a return. Its body may name `letter`, the day of the daily letter he opened the Console from: that day's first open is logged (`opened_at`), an unknown day changes nothing. His hands alone: no read of any kind moves the marker",
        },
      },
    )
    .get(
      '/plan-graph',
      async ({ request, query }) => {
        if (!deps) return unavailable
        const [queue, groups, productsFile] = await Promise.all([
          deps.queueReasons?.().catch(() => null),
          readProjectGroups(deps.projectGroupsFile),
          readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE),
        ])
        const graph = await readPlanGraph(deps.sql, {
          id: query.plan,
          now: now(),
          queue,
          seatTable: deps.seatTable,
          redact: caller(request) === 'read',
          groups,
          productsFile,
        })
        if (!graph) {
          return Response.json(ErrorBody.parse({ error: `no plan ${query.plan}`, code: 'not_found' }), { status: 404 })
        }
        return Response.json(PlanGraphModel.parse(graph))
      },
      {
        query: PlanGraphQuery,
        response: { 200: PlanGraphModel, ...errorResponses(404, 422, 503) },
        detail: {
          operationId: 'read.plan-graph',
          summary:
            "one plan folder on the live chain (--plan <project>/<plan>): its rows and Issues with state, seat, open gates and the root class of what waits; the edges (after, needs, follows, supersedes) with days and whether one broke; the longest remaining chain by the median working minutes of each seat's tier",
        },
      },
    )
    .get(
      '/plan-words',
      async ({ request, query }) => {
        if (!deps) return unavailable
        const words = await readPlanWords(deps.sql, {
          id: query.plan,
          now: now(),
          redact: caller(request) === 'read',
        })
        if (!words) {
          return Response.json(ErrorBody.parse({ error: `no plan ${query.plan}`, code: 'not_found' }), { status: 404 })
        }
        return Response.json(PlanWordsModel.parse(words))
      },
      {
        query: PlanWordsQuery,
        response: { 200: PlanWordsModel, ...errorResponses(404, 422, 503) },
        detail: {
          operationId: 'read.plan-words',
          summary:
            "choices: --plan <project>/<plan> gives `said`, plan.md's `decided` word for word with its date and the owner's message that has the words; `decided`, the choices the plan's Issues stated on their ships, then the sentences of the rows' `decided` that name nobody, each with the message that asks to undo it; at most 100 of each with the number left out",
        },
      },
    )
    .get(
      '/plan-roadmap',
      async ({ request, query }) => {
        const model = await (query.plan === undefined
          ? (pollMode(request) === 'poll' ? roadmapPolled : readRoadmapModel)('all')
          : readPlanOfRoadmap(query.plan))
        if (!model) return unavailable
        return Response.json(query.view === 'short' ? shortRoadmapOf(model) : model)
      },
      {
        query: PlanRoadmapQuery,
        response: { 200: PlanRoadmapServed, ...errorResponses(422, 503) },
        detail: {
          operationId: 'read.plan-roadmap',
          summary:
            'the roadmap by plan: each plan with an open row (a legacy plan file named by its product) with its name, what it builds (about, outcome, unknownAbout), its phase, build rows done (built of buildTotal), the measures of its open read rows and its proofDate, its state word, its rows done, in work, waiting and held, its chunks, the rows closed per UTC day of the last 14 days, the days of its critical path, and the gates and dates ahead; beside them the later plans (window, when, after, releasedBy, open rows) and the initiatives with the phase of each of their plans. view=short leaves out the steps of each entry and folded.items. Work repos are never on it',
        },
      },
    )
    .get('/ready', ({ request, query }) => ready(request, query), {
      query: ReadyQuery,
      response: { 200: ReadyModel, ...errorResponses(422, 503) },
      detail: { operationId: 'read.ready', summary: READY_SUMMARY },
    })
    .get('/planning/ready', ({ request, query }) => ready(request, query), {
      query: ReadyQuery,
      response: { 200: ReadyModel, ...errorResponses(422, 503) },
      detail: { operationId: 'plan.ready', summary: READY_SUMMARY },
    })
    .get(
      '/runway',
      async ({ request }) => {
        if (!deps) return unavailable
        const options = { ...(await horizonOptions()), redact: caller(request) === 'read' }
        return Response.json(RunwayModel.parse(await readRunway(deps.sql, options)))
      },
      {
        response: { 200: RunwayModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.runway',
          summary:
            "how long the filed work lasts, per project and in all: the running, ready and work-blocked Issues, each at its seat tier's median working minutes of 7 days, over the working minutes the leads delivered a day, as a range of the 7 and 14 day paces with the weekday it runs dry; leads running, Issues ready and blocked and shipped per day over 14 days; date and owner waits are listed apart and counted nowhere. Work repos are never on it",
        },
      },
    )
    .get(
      '/library',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const key = JSON.stringify({
          product: query.product,
          past: query.past === 'true',
          agents: query.agents === 'true',
        } satisfies LibraryAsk)
        const model = await (screenMode(request) === 'poll' ? libraryKept(key) : readLibraryAnswer(key))
        return model ? Response.json(model) : unavailable
      },
      {
        query: LibraryQuery,
        response: { 200: LibraryModel, ...errorResponses(422, 503) },
        detail: {
          operationId: 'read.library',
          summary:
            "the documents in one order: the four he opened last, the current ones by plan (name, product, state, built of total), what asks him, his comments (open ones, and those answered in the last 14 days with what became of them), and the past ones as a number (--past true lists them by month); --product narrows it. Specs, Decisions and an Issue's evidence are no documents; a collection with a lead page is one. The agents' own documents (specs, evidence, measured figures) are a number beside them (--agents true lists them) and never count as new",
        },
      },
    )
    .get(
      '/left',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const given = [query.plan, query.issue, query.chat].filter((one) => one !== undefined)
        const issue = query.issue === undefined ? undefined : issueRefOf(query.issue)
        if (given.length !== 1 || issue === null)
          return Response.json(ErrorBody.parse({ error: 'name one of plan, issue or chat', code: 'invalid_request' }), {
            status: 422,
          })
        const reader = caller(request)
        // the owner's chats are his words: the read token hears of none
        if (reader === 'read' && query.chat !== undefined) return Response.json(emptyLeft())
        const of: LeftOf =
          query.plan !== undefined ? { plan: query.plan } : issue ? { issue } : { chat: query.chat as number }
        const model = await readLeft(deps.sql, {
          of,
          now: now(),
          productsFile: await readProductsFile(deps.productsFile ?? DEFAULT_PRODUCTS_FILE),
          open: reader === 'read' ? await loadOpenProjects(deps.sql) : undefined,
          keptPicture: deps.keptPicture,
          repoWeb: deps.repoWeb,
          minutesOf: shelf.minutesOf,
        })
        return Response.json(LeftModel.parse(model))
      },
      {
        query: LeftQuery,
        response: { 200: LeftModel, ...errorResponses(422, 503) },
        detail: {
          operationId: 'read.left',
          summary:
            'what a plan (--plan <project>/<plan>), an Issue (--issue <n>) or a chat (--chat <n>) left: pictures (at most 6), pages to open, documents with their minutes, the plan with its figures, pull requests, and what is left for the owner',
        },
      },
    )
    .get(
      '/plans',
      async ({ query }) => {
        if (!deps) return unavailable
        const options = {
          ...(await horizonOptions()),
          slate: slateOf,
          product: await productNamed(deps.productsFile ?? DEFAULT_PRODUCTS_FILE, query.product, async () =>
            deps ? loadProjects(deps.sql) : [],
          ),
        }
        return Response.json(PlanListModel.parse(await readPlanList(deps.sql, options)))
      },
      {
        query: PlanListQuery,
        response: { 200: PlanListModel, ...errorResponses(422, 503) },
        detail: {
          operationId: 'plan.list',
          summary:
            'the slate as a table, one line per plan in rank order: rank, status, product, days of supply, ready, blocked by root class, held and appetite used; --product narrows it',
        },
      },
    )
    .get(
      '/plans/:name/stats',
      async ({ params, query }) => {
        if (!deps) return unavailable
        const name = projectParam(params.name)
        const days = query.days === undefined ? undefined : Number(query.days)
        const model = await readPlanStats(deps.sql, { ...(await horizonOptions()), name, days })
        if (!model) {
          return Response.json(ErrorBody.parse({ error: `no plan or product ${name}`, code: 'not_found' }), {
            status: 404,
          })
        }
        return Response.json(PlanStatsModel.parse(model))
      },
      {
        params: z.object({ name: z.string().min(1).max(200) }),
        query: DaysQuery,
        response: { 200: PlanStatsModel, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'plan.stats',
          summary:
            "the figures of one plan (<project>/<plan>) or of a product's plans: each row in one class (planned, filed, running, blocked by root class, held, shipped, dropped, cancelled), follow-ups per shipped row by follows edge, fix-follow at 72 h, first verification passes, lead dollars, median filed-to-closed, critical path left, horizon and appetite used; --days limits the figures over closed and landed work (1 to 90, default all time). Work repos are never on it",
        },
      },
    )
    .get(
      '/chain',
      async ({ request, query }) => {
        if (!deps) return unavailable
        const issue = query.issue === undefined ? undefined : issueRefOf(query.issue)
        if (issue === null) {
          return Response.json(
            ErrorBody.parse({ error: `${query.issue} is not an Issue (issue_12 or 12)`, code: 'invalid_request' }),
            { status: 400 },
          )
        }
        const queue = await deps.queueReasons?.().catch(() => null)
        const chain = await readChain(deps.sql, now(), {
          redact: caller(request) === 'read',
          queue: queue ?? undefined,
          seatTable: deps.seatTable,
          paths: query.paths === 'true',
        })
        return Response.json(ChainModel.parse(narrowChain(chain, { issue, repo: query.repo })))
      },
      {
        query: z.object({
          paths: z.enum(['true', 'false']).optional(),
          issue: z.string().meta(ISSUE_ID_META).optional(),
          repo: z.string().min(1).max(256).optional(),
        }),
        response: { 200: ChainModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.chain',
          summary:
            'the chain across projects: open Issues and plan rows not yet filed as nodes, after edges, and what blocks each queued Issue now; `issue` narrows it to what that Issue waits on and what waits on it, `repo` to one repo',
        },
      },
    )
    .get(
      '/kpis',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const model = await kpisRun(String(days(query)))
        // the kept answer is every caller's: the read token's copy is redacted after the run
        if (!model || caller(request) !== 'read') return Response.json(model)
        return Response.json(KpiModel.parse(redactKpis(model, await loadOpenProjects(deps.sql))))
      },
      {
        query: DaysQuery,
        response: { 200: KpiModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.kpis',
          summary:
            'the KPIs of the catalogue over the last days (1 to 90, default 7), each with its value, sample size, target or why it has none yet, its parts and the figures beside it, and its history since the counting epoch',
        },
      },
    )
    .get(
      '/seats',
      async ({ query }) => {
        if (!deps) return unavailable
        return Response.json(await seatsRun(String(days(query))))
      },
      {
        query: DaysQuery,
        response: { 200: SeatsModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.seats',
          summary:
            "the light-seat gate over the last days (1 to 90, default 7): Issues by the seat their first lead ran on, each row with its fix-follow share, the seat mix (share by tier, the light row's move-ups by size) and the five windows before it, and the tripwire that decides on it",
        },
      },
    )
    .get(
      '/retro',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const redact = caller(request) === 'read'
        return Response.json(
          RetroModel.parse(
            await readRetro(deps.sql, {
              now: now(),
              days: days(query),
              redact,
              capacityConstants: deps.capacityConstants,
              epoch: deps.epoch ?? null,
              queue: await deps.queueReasons?.().catch(() => null),
              ...(deps.archiveDir ? { archiveDir: deps.archiveDir } : {}),
              ...(deps.ciCapJobs === undefined ? {} : { ciCapJobs: deps.ciCapJobs }),
              ...(deps.ciTimes ? { ciTimes: deps.ciTimes } : {}),
            }),
          ),
        )
      },
      {
        query: DaysQuery,
        response: { 200: RetroModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.retro',
          summary:
            'what the weekly retro reads from the database over the last days (1 to 90, default 7): the KPI table with its history, the friction counts, the lead sessions with their transcript paths, samples of Issues worth reading and the ledger of the earlier retro signals, the capacity loop’s figures with the one setting to change; `factory retro` adds the transcript pass',
        },
      },
    )
    .get(
      '/friction',
      async ({ query, request }) => {
        const model = await frictionRun(`${days(query)}|${pollMode(request)}`)
        return model ? Response.json(model) : unavailable
      },
      {
        query: DaysQuery,
        response: { 200: FrictionModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.friction',
          summary:
            'counted waste over the last days (1 to 90, default 7): avoidable touches, refusals, stalls, lost leads, undelivered notes, unreviewed ships, regressions, who answered Decisions, quarantined signals',
        },
      },
    )
    .get(
      '/judgments',
      async ({ query, request }) => {
        if (!deps) return unavailable
        return Response.json(
          JudgmentsModel.parse(
            await readJudgments(deps.sql, {
              now: now(),
              days: query.days === undefined ? THRESHOLDS.judges.windowDays : Number(query.days),
              epoch: deps.epoch ?? null,
              redact: caller(request) === 'read',
            }),
          ),
        )
      },
      {
        query: DaysQuery,
        response: { 200: JudgmentsModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.judgments',
          summary:
            "what became of each judge's answers over the last days (1 to 90, default 30, as an answer needs up to 14 to count as stood): the steward, triage, the screen and the two Errand checks, each with its answers, how many were decided, how many stood, were overruled or came back, the share that did not stand and the three newest that did not; a repeated alert counts once",
        },
      },
    )
    .get(
      '/capacity-loop',
      async ({ query, request }) => {
        if (!deps?.capacityConstants) return unavailable
        const model = await capacityRun(String(days(query)))
        if (!model) return unavailable
        // only the owner and the orchestrator hear a work repo's name: for anyone else its queued hours are summed under one
        const who = caller(request)
        if (seesWorkNames(who)) return Response.json(CapacityLoopModel.parse(model))
        return Response.json(CapacityLoopModel.parse(redactCapacityLoop(model, await loadOpenProjects(deps.sql))))
      },
      {
        query: DaysQuery,
        response: { 200: CapacityLoopModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.capacity-loop',
          summary:
            'what the capacity loop did over the last days (1 to 90, default 7): Issues closed, queued hours by reason, minutes over the load ceiling, test-slot wait, the steps and repos that take most memory, processes the reaper ended, and the settings in force that tune it',
        },
      },
    )
    .get(
      '/throughput',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const model = await throughputRun(String(query.hours === undefined ? DEFAULT_HOURS : Number(query.hours)))
        if (!model) return unavailable
        // a lead's read keeps every figure and loses the names of work repos and tenants
        const who = caller(request)
        if (seesWorkNames(who)) return Response.json(model)
        return Response.json(ThroughputModel.parse(redactThroughput(model, await loadOpenProjects(deps.sql))))
      },
      {
        query: HoursQuery,
        response: { 200: ThroughputModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.throughput',
          summary:
            'where the host memory and CPU went over the last hours (1 to 336, default 24): footprint, peak and CPU by process class, by repo and by tenant, the host signals (pressure, load, idle CPU, compressor, swap) and the notable processes',
        },
      },
    )
    .get(
      '/insights',
      async ({ request }) => {
        const model = await (pollMode(request) === 'poll' ? insightsRun : readInsightsModel)('all')
        return model ? Response.json(model) : unavailable
      },
      {
        response: { 200: InsightsModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.insights',
          summary:
            'what nine fixed rules find worth an act, newest first, one open per rule and product: not live, paused and still changing, a figure of a decision missed or due, one need that keeps reaching you, work done twice, a finder that moves nothing, a call refused to chats on two days, one refused over 100 times in a day, chat answers over 5 minutes late; each with its figure, how it was counted, what could be wrong, the act and what the factory did already',
        },
      },
    )
    .get(
      '/decision-results',
      async ({ query, request }) => {
        const read = pollMode(request) === 'poll' ? decisionsRun : readDecisions
        const model = await read(String(Number(query.days ?? DECISION_RESULTS_DAYS)))
        return model ? Response.json(model) : unavailable
      },
      {
        query: DecisionResultsQuery,
        response: { 200: DecisionResultsModel, ...errorResponses(422, 503) },
        detail: {
          operationId: 'read.decision-results',
          summary:
            'what came of the decisions of the last days (1 to 365, default 90): per plan its words and the figures of its measurement rows, read, due with their date, never read 14 days past it, or waiting; plans that named no figure are counted',
        },
      },
    )
    .get(
      '/finders',
      async ({ request }) => {
        const model = await (pollMode(request) === 'poll' ? findersPolled : findersShared)('all')
        return model ? Response.json(model) : unavailable
      },
      {
        response: { 200: FindersModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.finders',
          summary:
            'the kinds of finding the hygiene, self-watch, throughput, telemetry-review and basalt-drift loops file, each open, on probation or muted for mostly dropped, cancelled or flat Issues, with its counts, the subjects it holds, when a muted finder is asked again, the figure it is judged by and the day it is read again, the Issues measured (moved, flat, worse) and unmeasured, and the list dollars of its Issues',
        },
      },
    )
    .get(
      '/agents',
      async ({ query }) => {
        const model = await agentsRun(String(query.days === undefined ? AGENTS_DEFAULT_DAYS : Number(query.days)))
        return model ? Response.json(model) : unavailable
      },
      {
        query: DaysQuery,
        response: { 200: AgentsModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.agents',
          summary:
            "what each loop and team member filed over the last days (1 to 90, default 14): shipped, dropped or cancelled, still open, the share of closed Issues that were noise, the owner's acts on them and the list dollars of their lead sessions; work repos are never counted",
        },
      },
    )
    .get(
      '/fix-follow',
      async ({ query, request }) => {
        const read = pollMode(request) === 'poll' ? followRun : readFollow
        const model = await read(String(query.days === undefined ? FIX_FOLLOW_DAYS : Number(query.days)))
        return model ? Response.json(model) : unavailable
      },
      {
        query: DaysQuery,
        response: { 200: FixFollowModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.fix-follow',
          summary:
            "of the Issues shipped in the last days (1 to 90, default 14), per repo and in all, those another Issue's fix followed (changed their lines) within 72 hours and within 7 days, with the share of those old enough; also by product, by first seat and by files touched; `pairs`: up to 100 followed changes, each with the fix that came first; ships without a landed range counted apart; alerts: each shipped Issue an alert filed, and whether its fault came back by day 3 and day 7 after the close",
        },
      },
    )
    .get(
      '/ci',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const at = now()
        const to = query.to === undefined ? at : new Date(query.to)
        const from = query.from === undefined ? undefined : new Date(query.from)
        const hours = from === undefined ? CI_WINDOW_DEFAULT_HOURS : (to.getTime() - from.getTime()) / 3_600_000
        if (!(hours > 0 && hours <= CI_WINDOW_MAX_HOURS))
          return Response.json(
            ErrorBody.parse({
              error: `from is before to and at most ${CI_WINDOW_MAX_HOURS} hours from it`,
              code: 'invalid_window',
            }),
            { status: 422 },
          )
        const model = await readCi(deps.sql, {
          now: at,
          from,
          to,
          before: query.before === undefined ? CI_BEFORE_DEFAULT : Number(query.before),
          repo: query.repo,
          open: seesWorkNames(caller(request)) ? null : await loadOpenProjects(deps.sql),
        })
        return Response.json(CiModel.parse(model))
      },
      {
        query: CiQuery,
        response: { 200: CiModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.ci',
          summary:
            'CI from the stored runs: per repo, for a window (default the last 12 hours) and the same hours of the days before: runs, reds, runner minutes, minutes a shipped change, the median and slowest green pull request run and its longest job',
        },
      },
    )
    .get(
      '/landing',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const at = now()
        const to = query.to === undefined ? at : new Date(query.to)
        const from = query.from === undefined ? undefined : new Date(query.from)
        const days = from === undefined ? 1 : (to.getTime() - from.getTime()) / 86_400_000
        if (!(days > 0 && days <= LANDING_MAX_DAYS))
          return Response.json(
            ErrorBody.parse({
              error: `from is before to and at most ${LANDING_MAX_DAYS} days from it`,
              code: 'invalid_window',
            }),
            { status: 422 },
          )
        const model = await readLandingFigures(deps.sql, {
          now: at,
          from,
          to,
          before: query.before === undefined ? undefined : Number(query.before),
          repo: query.repo,
          open: seesWorkNames(caller(request)) ? null : await loadOpenProjects(deps.sql),
          self: deps.dataDir ? { repo: CONSOLE_REPO, dataDir: deps.dataDir } : undefined,
        })
        return Response.json(LandingModel.parse(model))
      },
      {
        query: LandingQuery,
        response: { 200: LandingModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.landing',
          summary:
            "the landing figures per repo, for a window (default yesterday and today), each of its days and the days before it: changes landed, CI minutes a change, the quick check, minutes the default branch was red, red runs not the change's own, releases, check minutes on the mini, changes per agent hour, and where a batch or release rule breaks",
        },
      },
    )
    .get(
      '/batch-verdict',
      async ({ query }) => {
        if (!deps) return unavailable
        return Response.json(BatchVerdictModel.parse(await readBatchVerdict(deps.sql, query.slug, query.sha)))
      },
      {
        query: BatchVerdictQuery,
        response: { 200: BatchVerdictModel, ...errorResponses(400, 503) },
        detail: {
          operationId: 'read.batch-verdict',
          summary:
            'What a red full run of a commit was: none stored, still being run again, flaky (it counts as green) or red, with the change that broke it',
        },
      },
    )
    .get(
      '/ci-products',
      async ({ query }) => {
        if (!deps) return unavailable
        const model = await readCiProducts(deps.sql, {
          now: now(),
          repo: query.repo,
          open: await loadOpenProjects(deps.sql),
        })
        return Response.json(CiProductsModel.parse(model))
      },
      {
        query: CiProductsQuery,
        response: { 200: CiProductsModel, ...errorResponses(400, 503) },
        detail: {
          operationId: 'read.ci-products',
          summary:
            'CI by product: the median green run of the last 24 hours against the three days before, red runs, minutes a ship and the usual slowest job, slowest change first; with --repo also its jobs and test steps over 7 days',
        },
      },
    )
    .get(
      '/ship-split',
      async ({ query }) => {
        if (!deps) return unavailable
        const window = query.days === undefined ? SHIP_SPLIT_DEFAULT_DAYS : Number(query.days)
        const projects = (await loadProjects(deps.sql)).filter((p) => !p.work)
        const rows = await readProductRows(deps.sql, deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
        const productOf = (project: string) => {
          const name = rows.productOf(project)
          return { name, project: rows.firstProject(name) }
        }
        return Response.json(
          ShipSplitModel.parse(await readShipSplit(deps.sql, { now: now(), days: window, projects, productOf })),
        )
      },
      {
        query: ShipSplitQuery,
        response: { 200: ShipSplitModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.ship-split',
          summary:
            "what shipped over the last days (1 to 31, default 7), per project and per UTC day, and `went`: a count per day of each product's undertaking (plan): planned (an Issue a plan row filed or adopted) and upkeep by class (filed by the owner, alerts, outside, each finder loop, leads' follow-ups, other); a shipped Issue is closed done or healed and counts once; per calendar week also by who can see the change (others, him, library, agents, nobody, not said) and how many of those words the factory set itself. Work repos are never on it",
        },
      },
    )
    .get(
      '/week-spend',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const weeks = query.weeks === undefined ? WEEK_SPEND_DEFAULT_WEEKS : Number(query.weeks)
        // a work repo's name is the owner's, his orchestrator's and the Console's, not even his Hermes' here
        const who = caller(request)
        const redact = who !== 'owner' && who !== 'orchestrator' && who !== 'console'
        const run = pollMode(request) === 'poll' ? weekPolled : weekShared
        return Response.json(await run(JSON.stringify({ weeks, redact })))
      },
      {
        query: WeekSpendQuery,
        response: { 200: WeekSpendModel, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'read.week-spend',
          summary:
            'where the subscription week went: for the running week and the full ones before it (1 to 8, default 1), in percent of the week\'s Max windows, by product, by what it was (built, upkeep, reviews, his own sittings, helpers, not known), by model family, what expired unused, and per seat the median percent a finished change took. What cannot be joined is "not known", never spread over the others; unused comes from the account readings at each reset. A work repo is work-repo for every caller but the owner, the orchestrator and the Console; the usage database away is said in `unavailable`, with no weeks',
        },
      },
    )
    .get(
      '/decided',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const model = await readDecided(deps.sql, {
          now: now(),
          repo: projectParam(query.repo),
          days: query.days === undefined ? DECIDED_DEFAULT_DAYS : Number(query.days),
          kind: query.kind ?? 'both',
          offset: Number(query.offset ?? 0),
          redact: caller(request) === 'read',
        })
        return model ? Response.json(DecidedModel.parse(model)) : noProject(projectParam(query.repo))
      },
      {
        query: DecidedQuery,
        response: { 200: DecidedModel, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'read.decided',
          summary:
            'the Decided and Idea lines of ships: those the leads stated (issue ship --decided, --idea) in one repo over the last days (1 to 90, default 30), one entry per stored line, newest ship first, at most 200 an answer (--offset skips the newest) with the count of the older rest: the Issue and its title, the ship time, its plan row key, the text and, for a decided line, the choice and the revert clause split at the last "Revert:"; --kind decided|idea|both (default both). The read token gets 404 for a work project',
        },
      },
    )
    .get(
      '/follow-ups',
      async ({ query, request }) => {
        if (!deps) return unavailable
        const model = await readFollowUps(deps.sql, {
          now: now(),
          repo: projectParam(query.repo),
          days: query.days === undefined ? FOLLOW_UPS_DAYS : Number(query.days),
          redact: caller(request) === 'read',
        })
        return model ? Response.json(FollowUpsModel.parse(model)) : noProject(projectParam(query.repo))
      },
      {
        query: FollowUpsQuery,
        response: { 200: FollowUpsModel, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'read.follow-ups',
          summary:
            'what the owner added after a ship: in one repo, over the last days (1 to 90, default 30): the Issues he filed by hand and the notes and amendments he added that came within 14 days after the shipped event of another Issue of the repo, each attributed to the latest such ship, with the followed Issue, the hours since its ship and its plan row key; the summary has the follow-ups per 100 ships and how many followed a plan row. The read token gets 404 for a work project',
        },
      },
    )
}
