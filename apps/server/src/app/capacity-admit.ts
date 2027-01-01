import {
  type AccountReading,
  forOwner,
  hitUntil,
  isSpent,
  pickAccount,
  POLL_EVERY_MS,
  spentOpensAt,
} from '../domains/capacity/accounts.ts'
import type { BootSample } from '../domains/capacity/boot.ts'
import {
  type AdmissionInputs,
  admissionRefusals,
  aimRefusal,
  checkAdmission,
  paceRefusal,
  type RefusalKind,
  type TestLine,
} from '../domains/capacity/admission.ts'
import { DRILL_PROJECT } from '../kernel/drill.ts'
import { REFUSALS } from '../kernel/refusals.ts'
import { type DoctorReader, doctorMessage } from '../domains/capacity/doctor.ts'
import { DISK_RAMP_MS, type DiskFit, diskHeadroomMib, learnedWorktreeMib } from '../domains/capacity/disk.ts'
import {
  type LoadTrip,
  LOAD_TRIP_HISTORY_SAMPLES,
  loadTrip,
  type MemoryCeilings,
  type MemoryReading,
  sustainedSwapoutMb,
} from '../domains/capacity/host.ts'
import { STEP_WINDOW_MS, testLineOf } from '../domains/capacity/slots.ts'
import { type LaneInput, laneRoom } from '../domains/capacity/lanes.ts'
import { accountsOn, type LeadHost, placements } from '../domains/capacity/placement.ts'
import type { RemoteReading } from '../domains/capacity/remote.ts'
import { pressureThreshold } from '../kernel/remote-pressure.ts'
import type { HostLeads, RemoteOffer } from '../kernel/step-hosts.ts'
import type { AccountDesk, AccountSource, Assignment, HostReader } from '../domains/capacity/ports.ts'
import { effectiveScope, type QueueStates, WHOLE_QUEUE } from '../domains/capacity/queue-state.ts'
import { quietLeadRefusal, quietPhase } from '../domains/capacity/quiet-window.ts'
import {
  type Claim,
  type Claimant,
  claimOrder,
  claimRoom,
  countsForAim,
  holdsClaim,
  keepsClaim,
  leadStarts,
  WAKE_RETRY_MS,
} from '../domains/capacity/claims.ts'
import { landingWorktrees } from './landing-leads.ts'
import type { Places } from '../domains/capacity/places.ts'
import {
  LENT_MAX,
  lendChangeKey,
  lendingOn,
  type LendStretch,
  type LendSwitch,
  overrideWords,
  placesChangeKey,
  type PlacesOverride,
} from '../domains/capacity/places-override.ts'
import { placesInForce } from '../kernel/places.ts'
import { planWaits, SAMPLE_EVERY_MS, SAMPLES_KEEP_MS, sampleRows, type SeenWait } from '../domains/capacity/waits.ts'
import { type Edge, holds, type PendingEdge } from '../domains/planning/chain.ts'
import type { CapacityFacts, MergeLines } from '../domains/improve/ports.ts'
import type { PlanningGate } from '../domains/planning/plan-tables.ts'
import type { OpenIssueRow } from '../domains/planning/ports.ts'
import type { QueueLooks } from './queue-look.ts'
import { type WaitTime } from '@software-factory/contract'
import {
  type ChainReason,
  isHisOrder,
  isUrgent,
  type OpenIssue,
  type Ordered,
  orderQueue,
  type PendingWait,
} from '../domains/planning/queue.ts'
import type { NextEntry } from '../domains/capacity/queue-next.ts'
import { endNext, reopenMoved, sweepNext } from './queue-next.ts'
import { type PlanHold, planHolds, slateOf, UPKEEP_RANK } from '../domains/planning/slate.ts'
import { projectOf, type StoredProject } from '../domains/planning/sync.ts'
import { stepsBehind } from '../domains/planning/plan.ts'
import { replay } from '../domains/work/machine.ts'
import { throwIfStopping } from '../kernel/pass-stop.ts'
import type { LaterSince } from '../kernel/plan-later.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { isWorkRepo, openProjectsOf } from '../read/work.ts'
import { recordIn } from './issues.ts'
import type { RunsAway, RunsAwayReader } from './capacity-runs-away.ts'
import { freeHost, type ProbedHost, runsAway } from '../domains/capacity/runs-away.ts'
import { laterPlansOf } from './plan-later.ts'
import { servedPlans } from './planning-row-states.ts'
import type { PlanningDeps, PlanningStores } from './planning-deps.ts'
import { chainEdges, satisfyEdges } from './planning-pass.ts'

export interface CapacityLimits {
  loadCeiling: number
  memoryCeilings: MemoryCeilings
  /** lead starts in any pace window (`FACTORY_LEAD_PACE`); 0: unpaced; absent: `LEAD_PACE_STARTS` */
  leadPace?: number
}

export interface CapacityDeps extends PlanningDeps {
  host: HostReader
  /** the projects' own doctors; absent: no project is asked whether this host can run it */
  doctor?: DoctorReader
  /** the repos' away shares, and the step hosts as their newest probe answered; absent: no lead runs away (`runs-away.ts`) */
  runsAway?: RunsAwayReader
  stepHosts?: () => readonly ProbedHost[]
  /** a lead host's `leads.atMost` as configured, 0 for one that is gone; absent: no woken lead is held by it */
  leadHostCeiling?: (host: string) => number
  /** the step hosts that take leads, each asked for a current reading; absent: every lead runs on the mini */
  leadHosts?: () => Promise<readonly LeadHostAnswer[]>
  /** the role each of these queued Issues' leads would start on (`capacity-seats.ts`), for a host that lists seats */
  seatRoles?: (issues: readonly IssueId[]) => Promise<ReadonlyMap<IssueId, string>>
  accounts: AccountSource
  /** the accounts' read model and the mode override, from `packages/accounts` (`GET /v1/accounts`) */
  desk: AccountDesk
  limits: CapacityLimits
  /** where the pass keeps the queue it last found, for `GET /v1/queue`; absent: it is not kept */
  looks?: QueueLooks
  /** the merge lines as they stand, for the queue order; absent: the order looks at none */
  mergeLines?: MergeLines
}

export interface LeadHostAnswer {
  name: string
  leads: HostLeads
  linkUp: boolean
  answer: { reading: RemoteReading; offer?: RemoteOffer | undefined } | null
}

/** What the host said this pass; a reading that could not be taken is null and admission goes on without it. */
export interface HostInputs {
  load: number | null
  memory: MemoryReading | null
  /** how long the host has been up; null: unread, and the boot grace does not apply */
  uptimeMs: number | null
  /** the newest minute samples of the host, newest first, for the boot grace */
  samples: readonly BootSample[]
  /** the free and total disk of the volume the worktrees live on; null: unread, and no lead is kept out for disk */
  disk?: { freeMib: number; totalMib: number } | null
  /** per project name: what a worktree is learned to take on disk (null with fewer than three attempts measured), and the attempts measured */
  worktrees?: ReadonlyMap<string, { mib: number | null; attempts: number }>
  /** per project name: why its doctor says this host cannot run it; a project whose doctor is green, or has none, is absent */
  doctors: ReadonlyMap<string, string>
  /**
   * the lead aim (`domains/capacity/slot-aim.ts`): its count (0 before its first minute, or with the facts unread);
   * absent or null (a look with no host reading, `NO_HOST`): no aim
   */
  leadAim?: { target: number } | null
  /** the load tripwire over the minute samples; absent or null: too few fresh samples, the instant reading decides */
  loadTrip?: LoadTrip
  /** the host's test line now; absent or null: unread, it keeps nobody out */
  tests?: TestLine | null
  /** per repo the share of step CPU that ran off the mini, and the step hosts now; absent: no lead runs away */
  away?: RunsAway
  /** per project name: the landings waiting in its merge line; absent: not looked at, or unread */
  lineWaiting?: ReadonlyMap<string, number>
  /** the hosts that take leads; absent or empty: every lead starts on the mini */
  leadHosts?: readonly LeadHost[]
  /** per queued Issue the role of its lead; read only when a lead host lists seats */
  seatRoles?: ReadonlyMap<IssueId, string>
  notes: string[]
}

const NO_HOST: HostInputs = {
  load: null,
  memory: null,
  uptimeMs: null,
  samples: [],
  doctors: new Map(),
  notes: [],
}

export type QueueReasonKind = ChainReason['kind'] | RefusalKind

/** Why a queued Issue stays queued: the word the owner reads, with the numbers. */
export interface QueueReason {
  kind: QueueReasonKind
  message: string
  /** when a reading says the reason may end */
  opensAt: Date | null
  /** what a wait for a time waits for, as fields: the client's sentence is `waitTimeWords` of it */
  cause?: WaitTime
  /** what the reason names, for `read/wait-cause.ts`: admission's own refusals name nothing, the chain's do */
  waitsFor?: readonly IssueId[]
  ref?: string
  gate?: string
  line?: IssueId
  broken?: boolean
  later?: string
  target?: string
}

export interface QueueEntry {
  issue: IssueId
  repo: string
  project: string | null
  kind: string
  prio: number
  /** a built change that waits only to land, its size and its plan, for the list of what stands in line */
  landing?: boolean
  size?: OpenIssue['size']
  plan?: string | null
  /** the owner's priority of its project, and whether the project priorities moved this Issue's place, ahead or behind */
  projectPrio: number
  byProjectPrio: boolean
  /** the landings waiting in its repo's merge line, when they put it later in the order */
  lineWaiting?: number
  /** null: nothing keeps it out; it is admitted when it is its turn */
  reason: QueueReason | null
  /**
   * Every admission rule that holds it, `reason` first. Absent when no rule was asked: nothing keeps it out, or the chain,
   * a date or a plan does.
   */
  reasons?: QueueReason[]
  /** the account it would run on, when nothing keeps it out */
  account: string | null
  /**
   * Only for an Issue its `after` edges hold: whether it would be admitted this look with the edges gone (nothing else keeps
   * it out and every admission rule passes for it). Absent for an Issue the chain does not hold.
   */
  readyWithoutEdges?: boolean
  /** the repo's places count keeps it out and its file's `leads:` would take it, whatever the host says (`places.ts`) */
  wantsPlace?: boolean
  /** it is let in on a lent place, beyond its repo's `leads:` (`queue lend`) */
  lent?: boolean
  /** let in above the lead aim: the step host its tests run on */
  beside?: string
  /** let in on a lead host; absent: the mini */
  host?: string
  /** let in outside rules of the mini (`admitted`); absent: every rule was asked */
  exempt?: 'lead_host' | 'landing'
}

interface Snapshot {
  now: Date
  projects: StoredProject[]
  issues: (OpenIssueRow & { project: string | null })[]
  edges: Edge[]
  prio: Map<IssueId, number>
  claims: Claim[]
  /** the claims the lead aim does not count (`countsForAim`) */
  resting: ReadonlySet<IssueId>
  readings: AccountReading[]
  states: QueueStates
  assignments: Assignment[]
  /** the account each owed lead resumes on: its newest assignment, however old */
  owedAccounts: Map<IssueId, string>
  /** the lead host each owed lead is on, by its newest assignment; one on the mini is absent */
  owedHosts: ReadonlyMap<IssueId, string>
  /** the Issues pinned to the mini, and those whose last attempt left a kept worktree on it */
  keptOnMini: ReadonlySet<IssueId>
  /** the Issues with a note still to be delivered to their lead (`wokenLeads`) */
  waking: ReadonlySet<IssueId>
  /** each Issue's gates (`planning_gates`), passed or not */
  gates: Map<IssueId, PlanningGate[]>
  /** the Issues filed to fix a project's red doctor: it does not refuse them (a fix that cannot start fixes nothing) */
  doctorFixes: ReadonlySet<IssueId>
  /** the Issues whose finding names an advisory: a paused project starts these alone */
  securityFixes: ReadonlySet<IssueId>
  /** the Issues whose plan is paused or later (`slate.ts`) */
  planHolds: Map<IssueId, PlanHold>
  /** the plan of each open Issue that has one */
  planOf: ReadonlyMap<IssueId, string>
  /** the slate order: the rank of each ranked plan */
  planRanks: ReadonlyMap<string, number>
  /** the holding pending edges of each Issue: a row file's wait on a target with no Issue yet */
  pending: ReadonlyMap<IssueId, PendingWait[]>
  /** the open entries of `queue next`, oldest first */
  next: NextEntry[]
  /** the steps of its plan that wait behind each Issue (`stepsBehind`) */
  behind: ReadonlyMap<IssueId, number>
  /** the stored places counts, by project (`places.ts`) */
  places: ReadonlyMap<string, Places>
  /** the overrides of projects' places, ended ones among them until a pass sweeps them */
  overrides: Map<string, PlacesOverride>
  lending: ReadonlyMap<string, LendSwitch>
  stretches: LendStretch[]
}

/** The minute samples a host reading looks back on. */
const RECENT_SAMPLES = LOAD_TRIP_HISTORY_SAMPLES

// The instant reading (a rate since the last pass) and the minute samples' 300 s window: the higher gates, so a lull
// between swapout bursts does not open the gate (Issue 858).
const gatedMemory = (
  instant: MemoryReading,
  samples: Parameters<typeof sustainedSwapoutMb>[0],
  now: Date,
): MemoryReading => ({
  ...instant,
  swapoutMbPer300s: Math.max(instant.swapoutMbPer300s, sustainedSwapoutMb(samples, now)),
})

/**
 * The load and memory the admission gate reads, and nothing else of `readHost`: `GET /v1/machine` is polled by every
 * open Console page, and the whole reading (the account poll, the projects' doctors, the learned costs) made it answer
 * in seconds on a loaded host (2026-11-26).
 */
export async function readMachine(deps: CapacityDeps): Promise<Pick<HostInputs, 'load' | 'memory'>> {
  const load = await deps.host.load()
  const memory = await deps.host.memory()
  const recent = await deps.uow.run(async ({ capacity }) => ok(await capacity.recentHostSamples(RECENT_SAMPLES)))
  return {
    load: load.ok ? load.value : null,
    memory: memory.ok ? gatedMemory(memory.value, recent.ok ? recent.value : [], deps.clock.now()) : null,
  }
}

/** Reads what a host reading and an account poll say, outside any transaction. */
export async function readHost(deps: CapacityDeps): Promise<HostInputs> {
  const notes: string[] = []
  const load = await deps.host.load()
  const memory = await deps.host.memory()
  if (!load.ok) notes.push(`load reading failed (${load.error.detail}): new leads are admitted without it`)
  if (!memory.ok) {
    notes.push(
      `memory reading failed (${memory.error.detail}): new leads are admitted without it, the next pass reads again`,
    )
  }
  const uptime = await deps.host.uptimeMs()
  if (!uptime.ok) notes.push(`uptime reading failed (${uptime.error.detail}): the boot grace does not apply this pass`)
  // asked before the clock is read, so a probe's answer is never newer than the look
  const answers = (await deps.leadHosts?.()) ?? []
  const now = deps.clock.now()
  const facts = await deps.uow.run(async ({ capacity, planning, reads }) => {
    const drained = new Set(answers.length ? (await capacity.drains()).map((drain) => drain.host) : [])
    return ok({
      leadHosts: await Promise.all(
        answers.map(async ({ answer, ...host }) => ({
          ...host,
          check:
            answer?.reading.leadKit && answer.reading.leadImage
              ? await capacity.leadCheck(host.name, answer.reading.leadKit, answer.reading.leadImage)
              : null,
          drained: drained.has(host.name),
          reading: answer?.reading ?? null,
          offer: answer?.offer,
          pressure: pressureThreshold(await capacity.pressureBaseline(now, host.name)),
        })),
      ),
      queued: answers.some((host) => host.leads.seats !== null)
        ? (await reads.open()).filter((row) => row.state === 'queued').map((row) => row.id)
        : [],
      projects: deps.doctor ? await planning.projects() : [],
      recent: await capacity.recentHostSamples(RECENT_SAMPLES),
      slots: await capacity.slots(),
      stepMs: await capacity.stepMedianMs(new Date(now.getTime() - STEP_WINDOW_MS)),
      sizes: await capacity.worktreeSizes(),
      leadAim: (await capacity.leadAim())?.target ?? 0,
      away: await deps.runsAway?.(capacity, deps.stepHosts?.() ?? [], now),
    })
  })
  if (!facts.ok)
    notes.push(
      `the worktree sizes and the lead aim's signals could not be read (${facts.error.detail}): no new lead until they are`,
    )
  const doctors = await readDoctors(deps.doctor, facts.ok ? facts.value.projects : [])
  const lines = await deps.mergeLines?.lines()
  if (lines && !lines.ok) notes.push(`merge lines unread (${lines.error.detail}): the queue order looks at none`)
  const seatRoles = facts.ok && facts.value.queued.length > 0 ? await deps.seatRoles?.(facts.value.queued) : undefined
  const disk = deps.host.disk ? await deps.host.disk() : null
  if (disk && !disk.ok) notes.push(`disk reading failed (${disk.error.detail}): new leads are admitted without it`)
  return {
    ...(lines?.ok ? { lineWaiting: new Map(lines.value.map((line) => [line.project, line.inLine])) } : {}),
    disk: disk?.ok ? disk.value : null,
    worktrees: new Map(
      facts.ok
        ? facts.value.sizes.map((s) => [
            s.repo,
            { mib: learnedWorktreeMib(s.sizesMibNewestFirst), attempts: s.attempts },
          ])
        : [],
    ),
    load: load.ok ? load.value : null,
    memory: memory.ok ? gatedMemory(memory.value, facts.ok ? facts.value.recent : [], now) : null,
    uptimeMs: uptime.ok ? uptime.value : null,
    // Without the samples the grace has nothing to go on, and a booting host admits nothing.
    samples: facts.ok ? facts.value.recent : [],
    doctors,
    // Unread facts leave the aim in place with neither signal (`tests`, `loadTrip`): it admits nothing beyond what runs.
    leadAim: { target: facts.ok ? facts.value.leadAim : 0 },
    loadTrip: facts.ok ? loadTrip(facts.value.recent, deps.limits.loadCeiling, now, load.ok ? load.value : null) : null,
    tests: facts.ok ? { ...testLineOf(facts.value.slots, now), stepMs: facts.value.stepMs } : null,
    ...(facts.ok && facts.value.away ? { away: facts.value.away } : {}),
    ...(facts.ok ? { leadHosts: facts.value.leadHosts } : {}),
    ...(seatRoles ? { seatRoles } : {}),
    notes,
  }
}

/**
 * Asks the doctor of every project that declares one (the reader keeps a reading until it is due, so this is seldom a run) and
 * answers the refusal of each whose doctor is red. A doctor that cannot be run is no reading: that project is admitted.
 */
async function readDoctors(
  reader: DoctorReader | undefined,
  projects: readonly StoredProject[],
): Promise<Map<string, string>> {
  const red = new Map<string, string>()
  if (!reader) return red
  const asked = projects.filter((p) => p.project.doctor !== null && !p.project.work)
  const readings = await Promise.all(
    asked.map((p) => reader.read({ project: p.name, repo: p.repo, command: p.project.doctor as string })),
  )
  asked.forEach((p, i) => {
    const reading = readings[i]
    if (reading && !reading.ok) red.set(p.name, doctorMessage(p.name, reading))
  })
  return red
}

/**
 * Reads the accounts through `packages/accounts` (the registry, the cache files, the modes in force) and stores the readings
 * as facts, each with the package's verdict for the bulk lane: whether the account takes work, its place, why not and when
 * it opens. A failed read stores nothing; the stored readings go stale and admit nothing.
 */
export async function refreshAccounts(deps: CapacityDeps): Promise<Result<AccountReading[], PortError>> {
  const read = await deps.accounts.read(deps.clock.now())
  if (!read.ok) return read
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.recordReadings(read.value)
    return ok(read.value)
  })
}

/** Polls when the newest reading is older than a minute; a failed poll leaves the stored readings (stale ones admit nothing). */
export async function pollIfDue(deps: CapacityDeps): Promise<string[]> {
  const latest = await deps.uow.run(async ({ capacity }) => ok(await capacity.latestReadings()))
  const now = deps.clock.now().getTime()
  const newest = latest.ok ? Math.max(0, ...latest.value.map((r) => r.readAt.getTime())) : 0
  if (latest.ok && newest > 0 && now - newest < POLL_EVERY_MS) return []
  const notes: string[] = []
  const polled = await refreshAccounts(deps)
  if (!polled.ok) notes.push(`account poll failed (${polled.error.detail}): admission goes on the readings it has`)
  return notes
}

function gatesByIssue(gates: readonly PlanningGate[]): Map<IssueId, PlanningGate[]> {
  const by = new Map<IssueId, PlanningGate[]>()
  for (const gate of gates) by.set(gate.issue as IssueId, [...(by.get(gate.issue as IssueId) ?? []), gate])
  return by
}

/** The rank of every ranked plan on the slate. */
async function planRanksOf(
  planning: PlanningStores['planning'],
  events: Parameters<typeof slateOf>[1],
  later: LaterSince,
): Promise<Map<string, number>> {
  const slate = slateOf(
    (await planning.plans()).map((plan) => plan.id),
    events,
    later,
  )
  return new Map(slate.flatMap((e) => (e.rank === null ? [] : [[e.plan, e.rank] as const])))
}

/** `landing`: the worktrees whose land waits (`landingWorktrees`), for every look that judges the lead aim. */
async function snapshotOf(
  stores: PlanningStores,
  now: Date,
  landing: ReadonlySet<string> = new Set(),
): Promise<Snapshot> {
  const projects = await stores.planning.projects()
  const rows = await stores.reads.open()
  const claims = await stores.capacity.claims()
  const taken = new Set(claims.map((claim) => claim.issue))
  const owedIds = rows.filter((row) => holdsClaim(row.state, row.waitReason) && !taken.has(row.id)).map((row) => row.id)
  const planOf = await stores.planning.issuePlans()
  const planEvents = await stores.planning.planEvents()
  const later = await laterPlansOf(stores)
  const owedAssignments = await stores.capacity.latestAssignments(owedIds)
  return {
    now,
    projects,
    issues: rows.map((row) => ({ ...row, project: projectOf(projects, row.repo)?.name ?? null })),
    edges: await chainEdges(stores),
    prio: await stores.planning.prios(),
    claims,
    resting: await stores.capacity.restingLeads(now, landing),
    readings: await stores.capacity.latestReadings(),
    states: await stores.capacity.queueStates(now),
    assignments: await stores.capacity.recentAssignments(),
    owedAccounts: latestAccounts(owedAssignments),
    owedHosts: new Map(owedAssignments.flatMap((a) => (a.host ? [[a.issue, a.host] as const] : []))),
    keptOnMini: new Set(await stores.reads.keptOnMini()),
    waking: new Set(await stores.capacity.wakingIssues()),
    doctorFixes: new Set(await stores.reads.doctorFixIssues()),
    securityFixes: new Set(await stores.reads.securityFixIssues()),
    gates: gatesByIssue(await stores.planning.gates()),
    planHolds: planHolds(planOf, planEvents, later),
    planOf,
    planRanks: await planRanksOf(stores.planning, planEvents, later),
    pending: pendingByIssue(await stores.planning.pendingEdges(), await laterRowsOf(stores.planning, projects, later)),
    places: await stores.capacity.places(),
    overrides: await stores.capacity.placeOverrides(),
    lending: await stores.capacity.lendSwitches(),
    stretches: await stores.capacity.lendStretches(),
    next: await stores.capacity.nextEntries(),
    behind: stepsBehind(
      await servedPlans(stores.planning),
      await stores.planning.filedRows(),
      new Set(rows.map((row) => row.id)),
    ),
  }
}

/** The project's override while it holds (`queue places`): the clock ends it. */
const overrideOf = (snap: Snapshot, project: StoredProject): PlacesOverride | null => {
  const override = snap.overrides.get(project.name)
  return override && override.until > snap.now ? override : null
}

interface Room {
  leads: number
  counted: boolean
  /** the override's words, when it is what `leads` comes from */
  override?: string
}

/** What admission takes in the project: its override, else `leads:`, or its places count where that is lower. */
function roomOf(snap: Snapshot, project: StoredProject): Room {
  const override = overrideOf(snap, project)
  const count = placesInForce(project.project, snap.places.get(project.name), override?.places)
  if (override) return { leads: override.places, counted: false, override: overrideWords(override, snap.now) }
  const counted = count !== null && count < project.project.leads
  return { leads: counted ? count : project.project.leads, counted }
}

/**
 * The rows of the later plans, as `project:key`, each with its plan's name. A work repo's plan is named by its id: its
 * words stay out of a queue reason, which the read token sees.
 */
async function laterRowsOf(
  planning: PlanningStores['planning'],
  projects: readonly StoredProject[],
  later: LaterSince,
): Promise<Map<string, { id: string; name: string }>> {
  if (later.size === 0) return new Map()
  const open = openProjectsOf(projects)
  const names = new Map(
    (await planning.plans()).map((plan) => [
      plan.id,
      isWorkRepo(plan.project, open) ? plan.id : (plan.name ?? plan.id),
    ]),
  )
  return new Map(
    (await planning.planRows()).flatMap(({ project, key: row, plan }) => {
      const id = `${project}/${plan}`
      return later.has(id) ? [[`${project}:${row}`, { id, name: names.get(id) ?? id }] as const] : []
    }),
  )
}

/** The pending edges that hold, by Issue (`follows` and `supersedes` hold nothing). */
function pendingByIssue(
  edges: readonly PendingEdge[],
  laterRows: ReadonlyMap<string, { id: string; name: string }>,
): Map<IssueId, PendingWait[]> {
  const out = new Map<IssueId, PendingWait[]>()
  for (const { issue, target, reason } of edges.filter(holds)) {
    const plan = laterRows.get(target)
    out.set(issue, [...(out.get(issue) ?? []), { target, reason, later: plan?.name, laterPlan: plan?.id }])
  }
  return out
}

/** The claims that stand: an Issue's own (`keepsClaim`); a closed Issue has none. */
function standingClaims(snap: Snapshot): Claim[] {
  const rows = new Map(snap.issues.map((i) => [i.id, i]))
  return snap.claims.filter((claim) => {
    const row = rows.get(claim.issue)
    return row !== undefined && keepsClaim(row, claim)
  })
}

/** An override past its end goes, and its change ends at that time; run under the capacity lock. */
async function sweepOverrides(stores: PlanningStores, snap: Snapshot): Promise<void> {
  for (const [project, override] of snap.overrides) {
    if (override.until > snap.now) continue
    await stores.changes.end(placesChangeKey(project, override), override.until, null)
    await stores.capacity.dropPlaceOverride(project)
    snap.overrides.delete(project)
  }
}

/** A stretch of lending ends once its project holds no lent place any more; run after `sweepClaims`. */
async function sweepStretches(stores: PlanningStores, snap: Snapshot): Promise<void> {
  for (const stretch of snap.stretches) {
    const repo = snap.projects.find((p) => p.name === stretch.project)?.repo
    if (snap.claims.some((c) => c.lent && c.repo === repo)) continue
    await stores.changes.end(lendChangeKey(stretch), snap.now, null)
    await stores.capacity.endLendStretch(stretch.project)
  }
  snap.stretches = await stores.capacity.lendStretches()
}

/** Opens the project's stretch with its change, unless one is open. */
async function openStretch(stores: PlanningStores, snap: Snapshot, project: string, issue: IssueId): Promise<void> {
  if (snap.stretches.some((s) => s.project === project)) return
  const stretch = { project, since: snap.now }
  const set = snap.lending.get(project) ?? snap.lending.get('')
  await stores.capacity.openLendStretch(stretch)
  await stores.changes.insert({
    key: lendChangeKey(stretch),
    at: snap.now,
    what: `queue lend: ${project} takes a lent place, from Issue ${issueNumber(issue)}`,
    project,
    issue,
    ref: null,
    by: set?.by ?? 'owner',
    figure: '',
    limit: null,
    before: null,
    source: 'queue lend',
    kind: 'order',
  })
}

/** The claims of Issues that no longer work in their repo go back; run under the capacity lock. */
async function sweepClaims(stores: PlanningStores, snap: Snapshot): Promise<IssueId[]> {
  const standing = new Set(standingClaims(snap).map((claim) => claim.issue))
  const stale = snap.claims.filter((claim) => !standing.has(claim.issue)).map((claim) => claim.issue)
  if (stale.length === 0) return []
  const released = await stores.capacity.releaseClaims(stale)
  snap.claims = snap.claims.filter((claim) => !released.includes(claim.issue))
  return released
}

const claimantOf = (issue: IssueId, row: Parameters<typeof isUrgent>[0], since: Date | null = null): Claimant => ({
  issue,
  urgent: isUrgent(row),
  since,
})

/**
 * The candidate's lane with the repo's cap on it and the Issues running in it: the repo's claim holders and the leads
 * that work without a claim (owed, a resumed wait) both count, since both are leads at work. Null when the Issue has no
 * lane or the project declares no cap on it (an undeclared lane is unlimited within `leads`).
 */
function laneOf(
  candidate: IssueId,
  project: StoredProject,
  claims: readonly Claim[],
  owed: readonly (OpenIssueRow & { project: string | null })[],
  laneByIssue: ReadonlyMap<IssueId, string | null>,
): LaneInput | null {
  const name = laneByIssue.get(candidate)
  const cap = name ? project.project.lanes[name]?.leads : undefined
  if (!name || cap === undefined) return null
  const holders = [
    ...claims.filter((c) => c.repo === project.repo).map((c) => c.issue),
    ...owed.filter((o) => o.project === project.name).map((o) => o.id),
  ].filter((id) => id !== candidate && laneByIssue.get(id) === name)
  return { name, cap, holders }
}

/**
 * What the claims that just started will still take on disk, host-wide: each claim younger than `DISK_RAMP_MS` is counted at its
 * repo's learned worktree size, since the checkout and the install that fill it take minutes and the free reading does not show
 * them yet. A lead admitted in this pass has no age and counts whole, so one pass cannot admit several against one reading.
 */
function youngDiskMib(claims: readonly Claim[], snap: Snapshot, host: HostInputs): number {
  const nameOf = new Map(snap.projects.map((p) => [p.repo, p.name]))
  return claims.reduce((sum, claim) => {
    if (snap.now.getTime() - claim.takenAt.getTime() >= DISK_RAMP_MS) return sum
    return sum + (host.worktrees?.get(nameOf.get(claim.repo) ?? '')?.mib ?? 0)
  }, 0)
}

/** The account each Issue was last admitted on (the newest attempt's, so a list of one attempt each or newest first). */
function latestAccounts(assignments: readonly Assignment[]): Map<IssueId, string> {
  const accounts = new Map<IssueId, string>()
  for (const a of assignments) if (!accounts.has(a.issue)) accounts.set(a.issue, a.account)
  return accounts
}

/**
 * The leads on each account, the pick's tie-break: every claim, and every owed lead on the account it will resume on. A
 * woken lead is pinned to the account of its latest assignment (see `resumeClaim`). Only owed leads count: one still in
 * a wait that gave its claim up is idle and uses nothing.
 */
function leadsOnAccounts(
  claims: readonly Claim[],
  owed: readonly { id: IssueId }[],
  accountByIssue: ReadonlyMap<IssueId, string>,
): Map<string, number> {
  const leads = new Map<string, number>()
  const add = (account: string | null | undefined) => {
    if (account) leads.set(account, (leads.get(account) ?? 0) + 1)
  }
  for (const claim of claims) add(claim.account)
  for (const o of owed) add(accountByIssue.get(o.id))
  return leads
}

/** The accounts that took a lead after their latest sample: the sample does not show it yet. */
function loadedAccounts(snap: Snapshot): Set<string> {
  const loaded = new Set<string>()
  for (const reading of snap.readings) {
    if (!reading.sampledAt) continue
    if (snap.assignments.some((a) => a.account === reading.account && a.assignedAt >= (reading.sampledAt as Date))) {
      loaded.add(reading.account)
    }
  }
  return loaded
}

/** The Issues whose landing a light session holds: their starts are outside the pace of lead starts (NL71). */
const lightLandings = (snap: Snapshot): Set<IssueId> =>
  new Set(snap.issues.filter((row) => row.lightLanding).map((row) => row.id))

/**
 * The woken leads that wait for their place: a wait ended (working or watching, no claim), the note that says so is still to be
 * delivered, and nothing in their repo keeps them out (`resumeBlock`). They are a lead the host is about to carry, so the
 * lead aim and its pace count them ahead of every new lead; one its repo keeps out holds nobody back elsewhere.
 */
function wokenLeads(snap: Snapshot): Snapshot['issues'] {
  const taken = new Set(snap.claims.map((claim) => claim.issue))
  return snap.issues.filter((row) => {
    if ((row.state !== 'working' && row.state !== 'watching') || row.finalizing) return false
    if (taken.has(row.id) || !snap.waking.has(row.id)) return false
    const project = snap.projects.find((p) => p.name === row.project)
    return project !== undefined && resumeBlock(snap, row, project) === null
  })
}

/** The refusals that say the same of every Issue: under one of them the queue's order decides who starts first. */
const HOST_WIDE: ReadonlySet<QueueReasonKind> = new Set(['boot', 'load', 'memory', 'tests', 'aim'])

/** The places of `queue next` and of his orders among the ranks `aheadWords` counts: plan ranks start at 1. */
const NEXT_AHEAD = 0
const ORDER_AHEAD = 0.5

const aheadRank = (row: Ordered): number => {
  if (row.next !== null) return NEXT_AHEAD
  return isHisOrder(row.issue) ? ORDER_AHEAD : row.planRank
}

/** "4 queued Issues go first (plan rank 1: 3, upkeep: 1)". */
function aheadWords(ranks: readonly number[]): string {
  const counts = new Map<number, number>()
  for (const rank of ranks) counts.set(rank, (counts.get(rank) ?? 0) + 1)
  const parts = [...counts]
    .sort(([a], [b]) => a - b)
    .map(([rank, n]) => {
      if (rank === NEXT_AHEAD) return `queue next: ${n}`
      if (rank === ORDER_AHEAD) return `your orders: ${n}`
      return `${rank === UPKEEP_RANK ? 'upkeep' : `plan rank ${rank}`}: ${n}`
    })
  const first = ranks.length === 1 ? 'queued Issue goes' : 'queued Issues go'
  return `${ranks.length} ${first} first (${parts.join(', ')})`
}

/** A look that may lend a place: what the pass let in already, and the Issues it may not take. */
interface LendLook {
  /** the projects the pass let an Issue in for */
  letIn: ReadonlySet<string>
  skip: ReadonlySet<IssueId>
}

/**
 * A chain reason as a client may get it: without the blocker's repo, and without its title and short name where the blocker is in another,
 * work repository. Its words are for that repo's readers alone, and the waiting Issue's own row cannot say so.
 */
export function sent(reason: ChainReason, repo: string, projects: readonly StoredProject[]): ChainReason {
  if (reason.kind !== 'chain') return reason
  const { blockerRepo, cause, ...rest } = reason
  if (cause?.kind !== 'hold') return rest
  const held = blockerRepo !== undefined && blockerRepo !== repo && isWorkRepo(blockerRepo, openProjectsOf(projects))
  return { ...rest, cause: held ? { ...cause, title: null, short: null } : cause }
}

/** The rules that read the mini's room, left out: boot, load, memory, disk, the test line and the lead aim. */
const UNREAD_HOST = {
  boot: null,
  load: null,
  loadTrip: null,
  memory: null,
  diskFit: null,
  tests: null,
  leadAim: null,
}

/**
 * Every queued Issue in queue order with the reason it stays queued, or nothing when it may be admitted. Each Issue is
 * decided as if the ones before it were admitted (they take a claim and an account), so the reasons of the later ones
 * are the ones they would meet in turn. Pure: the snapshot and the host readings are passed in.
 */
function evaluateQueue(snap: Snapshot, host: HostInputs, limits: CapacityLimits, lend?: LendLook): QueueEntry[] {
  const open: OpenIssue[] = snap.issues.map((i) => ({
    id: i.id,
    project: i.project,
    kind: i.kind,
    state: i.state,
    waitReason: i.waitReason,
    finalizing: i.finalizing,
    landing: i.landing,
    recovered: i.recovered,
    notBefore: i.notBefore,
    gates: snap.gates.get(i.id),
    size: i.size,
    since: i.since,
    loop: i.loop,
    ordered: i.ordered,
    plan: snap.planOf.get(i.id),
    planHold: snap.planHolds.get(i.id),
    pending: snap.pending.get(i.id),
  }))
  const ordered = orderQueue({
    open,
    edges: snap.edges,
    prio: snap.prio,
    projectPrio: snap.states.prios,
    planRank: snap.planRanks,
    now: snap.now,
    paused: new Set([...snap.states.switches].flatMap(([name, set]) => (set.paused ? [name] : []))),
    next: snap.next.map((entry) => entry.issue),
    behind: snap.behind,
    lineWaiting: host.lineWaiting,
  })
  const claims = [...snap.claims]
  const taken = new Set(claims.map((s) => s.issue))
  const loaded = loadedAccounts(snap)
  const repoOf = new Map(snap.issues.map((i) => [i.id, i.repo]))
  const laneByIssue = new Map(snap.issues.map((i) => [i.id, i.lane]))
  const projectOf = new Map(snap.issues.map((i) => [i.id, i.project]))
  const projectByName = new Map(snap.projects.map((p) => [p.name, p]))
  // A queued handed-over landing is owed its place too: its builder's claim goes back while the handover is written, and a
  // new lead must not take it before the light session starts.
  const owed = snap.issues.filter(
    (i) =>
      (holdsClaim(i.state, i.waitReason) || (i.state === 'queued' && i.landing)) &&
      !taken.has(i.id) &&
      i.project !== null,
  )
  // the mini's aim, pace and disk count its own leads only
  const wokenRows = wokenLeads(snap).filter((row) => !snap.owedHosts.has(row.id))
  const miniClaims = (): Claim[] => claims.filter((claim) => !claim.host)
  const miniAssignments = snap.assignments.filter((a) => !a.host)
  const woken = wokenRows.length
  const wokenLandings = wokenRows.filter((row) => row.lightLanding).length
  const landings = lightLandings(snap)
  const queuedLanding = (issue: OpenIssue): boolean => issue.state === 'queued' && landings.has(issue.id)
  /** which of the mini's rules a lead was not asked: all of them on a lead host, the load rule for a queued landing */
  const exemption = (issue: OpenIssue, host: string | undefined): Pick<QueueEntry, 'exempt'> => {
    if (host) return { exempt: 'lead_host' }
    return queuedLanding(issue) ? { exempt: 'landing' } : {}
  }
  const roomFor = (issue: OpenIssue, project: StoredProject): Room =>
    queuedLanding(issue) && !overrideOf(snap, project)
      ? { leads: project.project.leads, counted: false }
      : roomOf(snap, project)
  // The boot grace's gap: the newest admission of any lead, and each one this look admits in turn.
  let lastAdmittedAt: Date | null = miniAssignments.reduce<Date | null>(
    (newest, a) => (newest === null || a.assignedAt > newest ? a.assignedAt : newest),
    null,
  )

  /** The step host the project's tests run on, when its work runs away and one is free now. */
  const besideOf = (project: StoredProject): string | null =>
    host.away && runsAway(host.away.shares.get(project.repo)) ? freeHost(host.away.hosts, project, snap.now) : null

  /** The leads the aim counts whose tests run elsewhere now, by the rule of `besideOf`; a resting one is out of the count already. */
  const awayLeads = (): number =>
    miniClaims().filter((claim) => {
      if (snap.resting.has(claim.issue)) return false
      const project = projectByName.get(projectOf.get(claim.issue) ?? '')
      return project !== undefined && besideOf(project) !== null
    }).length

  /** The host a candidate let in above the lead aim runs its tests on; null: it was let in within the aim. */
  const startedBeside = (issue: OpenIssue, project: StoredProject): string | null => {
    const { beside, leadAim } = inputsFor(issue, project)
    if (!beside || !leadAim) return null
    return leadAim.running + (leadAim.woken ?? 0) + (leadAim.waiting ?? 0) >= leadAim.target ? beside : null
  }

  /**
   * The admission rules for `issue` against the claims as they stand now; changes nothing. `hostless` leaves out the
   * rules that read the host's room: boot, load, memory, disk, the test line and the lead aim. A project's red doctor
   * stays: its lead could not run.
   */
  const inputsFor = (issue: OpenIssue, project: StoredProject, room = roomFor(issue, project)): AdmissionInputs => {
    const leadsByAccount = leadsOnAccounts(claims, owed, snap.owedAccounts)
    const worktree = host.worktrees?.get(project.name)
    const diskFit: DiskFit | null = host.disk
      ? {
          repo: project.name,
          candidateMib: worktree?.mib ?? null,
          attempts: worktree?.attempts ?? 0,
          freeMib: host.disk.freeMib,
          headroomMib: diskHeadroomMib(host.disk.totalMib, worktree?.mib ?? null),
          running: miniClaims().length,
          growingMib: youngDiskMib(miniClaims(), snap, host),
        }
      : null
    const scope = effectiveScope(snap.states, project.name)
    const landing = queuedLanding(issue)
    const inputs: AdmissionInputs = {
      quiet: quietLeadRefusal(snap.states.quiet, snap.now, {
        issue: issue.id,
        project: project.name,
        holders: holdersOf(claims, project.repo),
      }),
      lane: laneOf(issue.id, project, buildingClaims(claims, snap.issues), owed, laneByIssue),
      now: snap.now,
      state: scope.state,
      stateProject: scope.project,
      stateSwitch: snap.states.switches.get(scope.project ?? WHOLE_QUEUE) ?? null,
      securityFix: snap.securityFixes.has(issue.id),
      doctor: snap.doctorFixes.has(issue.id) ? null : (host.doctors.get(project.name) ?? null),
      ...room,
      holders: buildingClaims(claims, snap.issues)
        .filter((s) => s.repo === project.repo)
        .map((s) => ({ issue: s.issue, urgent: s.urgent, lent: s.lent ?? false })),
      owed: owed.filter((o) => o.project === project.name).map((o) => claimantOf(o.id, o, o.since)),
      candidate: claimantOf(issue.id, issue),
      runsNoTests: project.name === DRILL_PROJECT,
      beside: besideOf(project),
      boot:
        host.uptimeMs === null
          ? null
          : {
              uptimeMs: host.uptimeMs,
              samples: host.samples,
              lastAdmittedAt,
              load: host.load,
              loadCeiling: limits.loadCeiling,
            },
      // A queued landing starts no new work: its worktree is built and its own steps still queue for a slot, so the load, the
      // disk fit and the test line do not hold it (NL90). Memory and the boot grace do.
      load: landing ? null : host.load,
      loadCeiling: limits.loadCeiling,
      loadTrip: landing ? null : (host.loadTrip ?? null),
      tests: landing ? null : (host.tests ?? null),
      memory: host.memory,
      memoryCeilings: limits.memoryCeilings,
      diskFit: landing ? null : diskFit,
      // A queued landing is held neither by the lead aim nor by its pace: it works in the worktree its builder prepared.
      leadAim:
        host.leadAim && !landing
          ? {
              ...host.leadAim,
              running: countsForAim(claims, snap.resting),
              waiting: waitingLandings.size,
              away: awayLeads(),
              woken,
              wokenLandings,
              started: leadStarts(miniClaims(), miniAssignments, landings),
              pace: limits.leadPace,
            }
          : null,
      accounts: snap.readings,
      allowed: project.project.accounts ?? null,
      loaded,
      leadsByAccount,
    }
    return inputs
  }

  const verdictFor = (issue: OpenIssue, project: StoredProject, room = roomFor(issue, project), hostless = false) => {
    const inputs = inputsFor(issue, project, room)
    return checkAdmission(hostless ? { ...inputs, ...UNREAD_HOST } : inputs)
  }

  /** The lead host the candidate starts on and the account there; null: it is judged as a lead of the mini. */
  const onLeadHost = (issue: OpenIssue, project: StoredProject, room: Room) => {
    if (!host.leadHosts?.length) return null
    const candidate = {
      project,
      role: host.seatRoles?.get(issue.id) ?? null,
      lane: laneByIssue.get(issue.id) ?? null,
      staysOnMini: (issue.landing ?? false) || snap.keptOnMini.has(issue.id),
    }
    const onHost = ({ name, reading }: LeadHost) => {
      const here = claims.filter((claim) => claim.host === name)
      return {
        leads: here.length + owed.filter((o) => snap.owedHosts.get(o.id) === name).length,
        unsampled: reading ? here.filter((claim) => claim.takenAt >= reading.at).length : 0,
      }
    }
    for (const at of placements(host.leadHosts, candidate, onHost, snap.now)) {
      // the mini's host rules say nothing of a lead elsewhere
      const verdict = checkAdmission({
        ...inputsFor(issue, project, room),
        ...UNREAD_HOST,
        allowed: accountsOn(project, at.leads.accounts),
      })
      if (verdict.admit) return { ...verdict, host: at.name }
    }
    return null
  }

  const decide = (issue: OpenIssue, project: StoredProject, room = roomFor(issue, project)) =>
    onLeadHost(issue, project, room) ?? { ...verdictFor(issue, project, room), host: undefined }

  // A queued landing counts as running for the aim until its claim, unless a drain or a red doctor of its project, or its repo's
  // `leads:`, its lane or its accounts, holds it: those keep back only its own repo's leads, so no other repo's lead waits for them.
  const waitingLandings = new Set<IssueId>()
  for (const row of ordered) {
    const { issue } = row
    const project = issue.project === null ? undefined : projectByName.get(issue.project)
    if (row.reason !== null || project === undefined || taken.has(issue.id) || !queuedLanding(issue)) continue
    const held = verdictFor(issue, project, roomFor(issue, project), true)
    if (held.admit || !['drain', 'doctor', 'claim', 'lane', 'window'].includes(held.refusal.kind))
      waitingLandings.add(issue.id)
  }

  /** The places count keeps it out and the file's `leads:` would let it in, whatever the host reads this look. */
  const wantsPlace = (issue: OpenIssue, project: StoredProject): boolean => {
    const room = roomOf(snap, project)
    if (!room.counted) return false
    const atCount = verdictFor(issue, project, room, true)
    if (atCount.admit || atCount.refusal.kind !== 'claim') return false
    return verdictFor(issue, project, { leads: project.project.leads, counted: false }, true).admit
  }

  /** The queued Issues looked at before this one that only the host or their turn keeps out, by plan rank. */
  const ahead: number[] = []
  /** The host's reason with the place in the queue in front, so a wait for the queue's order does not read as the host's. */
  const placed = (reason: QueueReason): QueueReason =>
    HOST_WIDE.has(reason.kind) && ahead.length > 0
      ? { ...reason, message: `${aheadWords(ahead)}; ${reason.message}` }
      : reason

  const entries = ordered.map((row): QueueEntry => {
    const { issue } = row
    const base = {
      issue: issue.id,
      repo: repoOf.get(issue.id) ?? '',
      project: issue.project,
      kind: issue.kind,
      prio: row.prio,
      projectPrio: row.projectPrio,
      byProjectPrio: row.byProjectPrio,
      ...(row.lineWaiting === undefined ? {} : { lineWaiting: row.lineWaiting }),
      landing: issue.landing ?? false,
      size: issue.size ?? null,
      plan: issue.plan ?? null,
    }
    if (row.reason) {
      const reason = { opensAt: null, ...sent(row.reason, base.repo, snap.projects) }
      if (row.reason.kind !== 'chain') return { ...base, reason, account: null }
      // Held by its edges: would it run without them? Nothing of the chain's keeps it out and the rules let it in.
      const held = issue.project === null ? undefined : projectByName.get(issue.project)
      const ready = row.withoutEdges === null && held !== undefined && decide(issue, held).admit
      return { ...base, reason, account: null, readyWithoutEdges: ready }
    }
    const project = issue.project === null ? undefined : projectByName.get(issue.project)
    if (!project) return { ...base, reason: null, account: null }
    const verdict = decide(issue, project)
    if (!verdict.admit) {
      const reason = placed(verdict.refusal)
      const rest = admissionRefusals(inputsFor(issue, project)).slice(1)
      const refused = { ...base, reason, reasons: [reason, ...rest], account: null }
      if (HOST_WIDE.has(verdict.refusal.kind)) ahead.push(aheadRank(row))
      return wantsPlace(issue, project) ? { ...refused, wantsPlace: true } : refused
    }
    const at = verdict.host
    // before its own claim counts among the running
    const beside = at ? null : startedBeside(issue, project)
    claims.push({
      issue: issue.id,
      repo: project.repo,
      urgent: isUrgent(issue),
      account: verdict.account.account,
      takenAt: snap.now,
      host: at ?? null,
    })
    waitingLandings.delete(issue.id)
    loaded.add(verdict.account.account)
    ahead.push(aheadRank(row))
    if (!at) lastAdmittedAt = snap.now
    return {
      ...base,
      reason: null,
      account: verdict.account.account,
      ...(beside ? { beside } : {}),
      ...(at ? { host: at } : {}),
      ...exemption(issue, at),
    }
  })

  /**
   * Lending (`queue lend`), after the normal look: when it let nobody in, the first Issue held by its project's `leads:`
   * alone takes a lent place, unless another project has something to start (let in, or held by the host alone). Never
   * where the file says `leads: 1`, an override holds or the places count binds; the lanes and the host's rules stand.
   */
  const lendPlace = (look: LendLook): void => {
    if (entries.some((e) => e.account !== null)) return
    // an Issue the queue order itself holds (chain, date, gate, plan) is nothing to start: it is never a candidate here
    const open = new Map(ordered.filter((row) => row.reason === null).map((row) => [row.issue.id, row.issue]))
    const startable = new Set(look.letIn)
    for (const entry of entries) {
      const issue = open.get(entry.issue)
      const project = entry.project === null ? undefined : projectByName.get(entry.project)
      if (!issue || !project || !entry.reason) continue
      if (verdictFor(issue, project, roomFor(issue, project), true).admit) startable.add(project.name)
    }
    for (const [at, entry] of entries.entries()) {
      const issue = open.get(entry.issue)
      const project = entry.project === null ? undefined : projectByName.get(entry.project)
      if (!issue || !project || entry.reason?.kind !== 'claim' || look.skip.has(issue.id)) continue
      if (project.project.leads <= 1 || !lendingOn(snap.lending, project.name)) continue
      if (overrideOf(snap, project) || roomOf(snap, project).counted) continue
      if ([...startable].some((name) => name !== project.name)) continue
      if (claims.filter((c) => c.lent && c.repo === project.repo).length >= LENT_MAX) continue
      const verdict = decide(issue, project, { leads: roomFor(issue, project).leads + 1, counted: false })
      if (!verdict.admit) continue
      const { reason: _reason, reasons: _reasons, wantsPlace: _wants, ...held } = entry
      entries[at] = {
        ...held,
        reason: null,
        account: verdict.account.account,
        lent: true,
        ...(verdict.host ? { host: verdict.host } : {}),
        ...exemption(issue, verdict.host),
      }
      return
    }
  }
  if (lend) lendPlace(lend)
  return entries
}

export interface Admitted {
  /** the lead host it starts on; absent: the mini */
  host?: string
  issue: IssueId
  attempt: number
  account: string
  repo: string
  /** started above the lead aim: the step host its tests run on */
  beside?: string
}

export interface PassResult {
  admitted: Admitted[]
  /** the queue as the last look found it, in order, each with the reason it stays queued */
  queue: QueueEntry[]
  notes: string[]
}

type Step = {
  admitted: Admitted | null
  skipped: IssueId | null
  queue: QueueEntry[]
  /** of what was admitted: its project, and whether on a lent place */
  project?: string
  lent?: boolean
}

/**
 * Admits the first Issue in queue order that nothing keeps out, deciding everything again inside one transaction:
 * under the capacity lock, the chain, the claims, the queue state, the host and the accounts are looked at as they stand,
 * and `admitted` is recorded together with the claim and the account (its `start_lead` effect is package 4's).
 */
async function admitOne(
  deps: CapacityDeps,
  host: HostInputs,
  skip: ReadonlySet<IssueId>,
  lend: LendLook | undefined,
  landing: ReadonlySet<string>,
): Promise<Result<Step, PortError>> {
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const now = deps.clock.now()
    const satisfied = await satisfyEdges(stores, deps)
    if (!satisfied.ok) return satisfied
    await reopenMoved(stores)
    const snap = await snapshotOf(stores, now, landing)
    await sweepClaims(stores, snap)
    await sweepStretches(stores, snap)
    await sweepOverrides(stores, snap)
    await sweepNext(stores, snap)
    const queue = evaluateQueue(snap, host, deps.limits, lend)
    const next = queue.find((entry) => entry.account !== null && entry.reason === null && !skip.has(entry.issue))
    if (!next || next.account === null) return ok<Step>({ admitted: null, skipped: null, queue })

    const history = await stores.work.history(next.issue)
    if (!history) return err(portError('refused', `Issue ${issueNumber(next.issue)} vanished`))
    const attempt = replay(next.issue, history).attempt + 1
    const recorded = await recordIn(stores.work, deps, {
      issueId: next.issue,
      key: key('admit', next.issue, attempt),
      event: {
        kind: 'admitted',
        payload: { load: host.load, memory: host.memory, ...(next.exempt ? { exempt: next.exempt } : {}) },
        actor: 'factory',
      },
    })
    if (!recorded.ok) return err(portError('refused', JSON.stringify(recorded.error)))
    // The machine said no (the Issue moved since the look): nothing is kept, the next look finds it as it is.
    if (recorded.value.result !== 'applied') return ok<Step>({ admitted: null, skipped: next.issue, queue })

    await stores.capacity.takeClaim({
      issue: next.issue,
      repo: snap.projects.find((p) => p.name === next.project)?.repo ?? next.repo,
      urgent: isUrgent({ kind: next.kind, loop: snap.issues.find((i) => i.id === next.issue)?.loop }),
      account: next.account,
      takenAt: now,
      lent: next.lent ?? false,
      host: next.host ?? null,
    })
    if (next.lent && next.project !== null) await openStretch(stores, snap, next.project, next.issue)
    // at the start's own time: `reopenMoved` reads which attempt spent the entry
    await endNext(stores, next.issue, 'started', recorded.value.event.at)
    await stores.capacity.assign({
      issue: next.issue,
      attempt,
      account: next.account,
      repo: next.repo,
      assignedAt: now,
      host: next.host ?? null,
    })
    return ok<Step>({
      admitted: {
        issue: next.issue,
        attempt,
        account: next.account,
        repo: next.repo,
        ...(next.beside ? { beside: next.beside } : {}),
        ...(next.host ? { host: next.host } : {}),
      },
      skipped: null,
      queue,
      ...(next.project === null ? {} : { project: next.project }),
      lent: next.lent ?? false,
    })
  })
}

/** The queue intervals are kept 400 days, as the hourly class rollups (a few rows per Issue). */
const WAITS_KEEP_MS = 400 * 86_400_000

/**
 * Records what the last look found each queued Issue waiting for (`factory.queue_intervals`): an Issue with a reason has an
 * open interval of that kind, a new one begins only when the wait changes (`sameWait`), and an Issue that left the queue
 * (admitted, closed) or has no reason any more ends its interval at this look. The stretches one rule held it alone are
 * kept the same way beside them (`factory.queue_alone`). The same look marks the projects with an
 * Issue that wants a place, for the hourly places judgment. A failure is a note, never the pass's.
 */
async function recordWaits(deps: CapacityDeps, queue: readonly QueueEntry[], notes: string[]): Promise<void> {
  const seen: SeenWait[] = queue.flatMap((entry) =>
    entry.reason
      ? [
          {
            issue: entry.issue,
            project: entry.project ?? entry.repo,
            kind: entry.reason.kind,
            message: entry.reason.message,
          },
        ]
      : [],
  )
  // held by one rule alone: lifting it would have admitted the Issue, the only waits the throughput loop counts
  const held = new Set<string>(queue.flatMap((entry) => (entry.reasons?.length === 1 ? [entry.issue] : [])))
  const alone = seen.filter((wait) => held.has(wait.issue))
  const stored = await deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    const now = deps.clock.now()
    const keepSince = new Date(now.getTime() - WAITS_KEEP_MS)
    await capacity.applyWaits(now, planWaits(await capacity.openWaits(), seen), keepSince)
    await capacity.applyWaits(now, planWaits(await capacity.openWaits(true), alone), keepSince, true)
    await capacity.notePlacesWanted(
      queue.flatMap((e) => (e.wantsPlace && e.project ? [e.project] : [])),
      now,
    )
    return ok(undefined)
  })
  if (!stored.ok) notes.push(`the queue intervals could not be stored (${stored.error.detail})`)
}

/**
 * Samples every reason of the queue the pass looked at (`factory.wait_samples`, `sampleRows`), when the newest sample is
 * `SAMPLE_EVERY_MS` old: the intervals keep the first reason only. A failure is a note, never the pass's.
 */
async function recordSample(deps: CapacityDeps, queue: readonly QueueEntry[], notes: string[]): Promise<void> {
  const waiting = queue.flatMap((entry) =>
    entry.reason
      ? [
          {
            project: entry.project ?? entry.repo,
            first: entry.reason.kind,
            all: (entry.reasons ?? [entry.reason]).map((r) => r.kind),
          },
        ]
      : [],
  )
  const stored = await deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    const now = deps.clock.now()
    const newest = await capacity.newestWaitSample()
    if (newest && now.getTime() - newest.getTime() < SAMPLE_EVERY_MS) return ok(undefined)
    const { quiet } = await capacity.queueStates(now)
    const rows = sampleRows(waiting, Boolean(quiet && !quiet.endedAt))
    await capacity.recordWaitSample(now, rows, new Date(now.getTime() - SAMPLES_KEEP_MS))
    return ok(undefined)
  })
  if (!stored.ok) notes.push(`the reasons' sample could not be stored (${stored.error.detail})`)
}

/**
 * Records, on the unsatisfied edges of each Issue the chain holds, whether this look would have admitted it without them
 * (`planning_edges.ready_since`). A failure is a note, never the pass's.
 */
async function recordReadiness(deps: CapacityDeps, queue: readonly QueueEntry[], notes: string[]): Promise<void> {
  const held = queue.filter((entry) => entry.readyWithoutEdges !== undefined)
  const stored = await deps.uow.run(async ({ capacity, planning }) => {
    await capacity.lock()
    await planning.noteReadiness(deps.clock.now(), {
      ready: held.filter((entry) => entry.readyWithoutEdges).map((entry) => entry.issue),
      held: held.filter((entry) => !entry.readyWithoutEdges).map((entry) => entry.issue),
    })
    return ok(undefined)
  })
  if (!stored.ok) notes.push(`the edges' readiness could not be stored (${stored.error.detail})`)
}

/**
 * The host readings with the load read now. A reading that fails keeps the pass's last one (`readHost` already noted a
 * failure), so a host that answered before is never admitted into without a load because of one slow `sysctl`. A
 * tripped tripwire is not cleared by one reading under the ceiling: `loadTrip` releases it only after the load has stayed
 * at its release line for several minutes.
 */
async function withFreshLoad(deps: CapacityDeps, host: HostInputs): Promise<HostInputs> {
  const load = await deps.host.load()
  if (!load.ok) return host
  // The tripwire counts the reading of the instant as a sample, so it is judged on the load read now, as the finding judges it.
  const trip =
    host.samples.length > 0
      ? loadTrip(host.samples, deps.limits.loadCeiling, deps.clock.now(), load.value)
      : (host.loadTrip ?? null)
  return { ...host, load: load.value, loadTrip: trip }
}

/** The most Issues one pass admits; the rest wait for the next. */
const PASS_LIMIT = 20

/**
 * The admission pass: poll the accounts if the readings are old, read the host once (the load is read again before each
 * admission), then admit one Issue at a time, each decided again in its own transaction, until nothing more may start. Replay-safe: the event key names the
 * attempt, so a second pass admits nothing twice.
 */
export async function admissionPass(
  deps: CapacityDeps,
  options: { limit?: number } = {},
): Promise<Result<PassResult, PortError>> {
  const notes = await pollIfDue(deps)
  const first = await readHost(deps)
  notes.push(...first.notes)
  let host = first
  const admitted: Admitted[] = []
  const skip = new Set<IssueId>()
  let queue: QueueEntry[] = []
  const letIn = new Set<string>()
  // one lent place a look
  let lentOne = false
  const landing = await landingWorktrees(deps)
  for (let i = 0; i < (options.limit ?? PASS_LIMIT); i++) {
    throwIfStopping()
    // The load is read again before every admission, not once for the pass: the doctors and the
    // admissions before this one all take time, and the 1-minute load moves by tens in a minute on a busy host (Issue 1742:
    // a lead admitted with the load over its ceiling on the samples either side).
    host = await withFreshLoad(deps, host)
    const step = await admitOne(deps, host, skip, lentOne ? undefined : { letIn, skip }, landing)
    if (!step.ok) return step
    queue = step.value.queue
    if (step.value.skipped) skip.add(step.value.skipped)
    if (!step.value.admitted) {
      if (step.value.skipped) continue
      break
    }
    admitted.push(step.value.admitted)
    if (step.value.project) letIn.add(step.value.project)
    lentOne ||= step.value.lent === true
  }
  deps.looks?.set({ at: deps.clock.now(), queue })
  await recordWaits(deps, queue, notes)
  await recordSample(deps, queue, notes)
  await recordReadiness(deps, queue, notes)
  return ok({ admitted, queue, notes })
}

/** The queue as it stands, in order, with the reason each Issue stays queued. Reads only. */
export async function queueView(
  deps: CapacityDeps,
): Promise<Result<{ queue: QueueEntry[]; notes: string[]; woken: number }, PortError>> {
  const notes = await pollIfDue(deps)
  const host = await readHost(deps)
  host.notes.unshift(...notes)
  const landing = await landingWorktrees(deps)
  const viewed = await deps.uow.run(async (stores) => {
    const snap = await snapshotOf(stores, deps.clock.now(), landing)
    const queue = evaluateQueue(snap, host, deps.limits, { letIn: new Set(), skip: new Set() })
    return ok({ queue, woken: wokenLeads(snap).length })
  })
  return viewed.ok ? ok({ ...viewed.value, notes: host.notes }) : viewed
}

/**
 * What capacity holds right now, for the host loop's minute sample: the claims held, the Issues in the queue and the
 * load ceiling. From the stored readings alone (no poll, no host reading).
 */
export async function capacityFacts(deps: CapacityDeps): Promise<Result<CapacityFacts, PortError>> {
  return deps.uow.run(async (stores) => {
    const snap = await snapshotOf(stores, deps.clock.now())
    return ok({
      leads: snap.claims.filter((claim) => !claim.host).length,
      // one held by its filed date or a gate waits for the world outside, not for capacity; a later plan's is counted out
      queued: evaluateQueue(snap, NO_HOST, deps.limits).filter(
        (entry) => !['date', 'gate', 'plan_later'].includes(entry.reason?.kind ?? ''),
      ).length,
      loadCeiling: deps.limits.loadCeiling,
    })
  })
}

/**
 * The queued Issues nothing but capacity holds (`queue next` of a cure): no chain, date, gate or plan, no drain and no red
 * doctor. No account poll and no host reading, as `claimQueued`; the doctors are asked, or a red one would hold nothing.
 */
export async function freeButForCapacity(deps: CapacityDeps): Promise<Result<IssueId[], PortError>> {
  const projects = await deps.uow.run(async ({ planning }) => ok(deps.doctor ? await planning.projects() : []))
  if (!projects.ok) return projects
  const doctors = await readDoctors(deps.doctor, projects.value)
  const viewed = await deps.uow.run(async (stores) => {
    const snap = await snapshotOf(stores, deps.clock.now())
    return ok(evaluateQueue(snap, { ...NO_HOST, doctors }, deps.limits))
  })
  if (!viewed.ok) return viewed
  const byCapacity = (kind: string): boolean =>
    kind !== 'drain' && kind !== 'doctor' && (REFUSALS as readonly string[]).includes(kind)
  return ok(viewed.value.filter((q) => q.reason === null || byCapacity(q.reason.kind)).map((q) => q.issue))
}

/**
 * The queued Issues that stay queued for lack of a claim, from the stored readings alone: no account poll and no host
 * reading (a null load and memory are skipped, as in a failed reading), so what is left is the chain and the repo's
 * claims. A deadlock is a deadlock whatever the load is, and the steward calls this every pass.
 */
export async function claimQueued(deps: CapacityDeps): Promise<Result<{ issue: IssueId; repo: string }[], PortError>> {
  const viewed = await deps.uow.run(async (stores) => {
    const snap = await snapshotOf(stores, deps.clock.now())
    return ok(evaluateQueue(snap, NO_HOST, deps.limits))
  })
  if (!viewed.ok) return viewed
  return ok(viewed.value.filter((q) => q.reason?.kind === 'claim').map((q) => ({ issue: q.issue, repo: q.repo })))
}

/**
 * The claims that count against a repo's `leads: N` and its lanes: those of leads that build. A lead in its watch builds
 * nothing, so its place is free for another lead; its claim stays (the host's memory, load, disk and account counts still
 * count its running session) and counts against the repo again the moment its watch fails or a note gives it work.
 */
const buildingClaims = (claims: readonly Claim[], issues: readonly { id: IssueId; state: string }[]): Claim[] => {
  const watching = new Set(issues.filter((i) => i.state === 'watching').map((i) => i.id))
  return claims.filter((c) => !watching.has(c.issue))
}

/** The Issues holding a claim in `repo`, oldest claim first. */
const holdersOf = (claims: readonly Claim[], repo: string): IssueId[] =>
  claims
    .filter((c) => c.repo === repo)
    .toSorted((a, b) => a.takenAt.getTime() - b.takenAt.getTime())
    .map((c) => c.issue)

const quietBlock = (snap: Snapshot, issue: IssueId, project: StoredProject): string | null =>
  quietLeadRefusal(snap.states.quiet, snap.now, {
    issue,
    project: project.name,
    holders: holdersOf(snap.claims, project.repo),
  })

/**
 * What keeps a lead back from a wait out of its repo's claim, or null when it would take it now: its lane's cap, then
 * the repo's claims with the resumed leads served first (oldest wait first, then the lower Issue). The account is
 * never a reason: the lead is pinned to the account of its latest assignment (`moveWalled` changes it only while the lead is
 * walled). The resume itself and the steward's stall check both ask this, so the two cannot disagree about who is waiting.
 */
function resumeBlock(snap: Snapshot, row: Snapshot['issues'][number], project: StoredProject): string | null {
  const issue = row.id
  const quiet = quietBlock(snap, issue, project)
  if (quiet) return quiet
  // A lead back from a wait gave its lane place up with its claim, so a lead of the lane may have started meanwhile.
  // Only the lane's claim holders count here: another owed lead of the lane would otherwise wait for this one.
  const laneFree = laneRoom({
    lane: laneOf(
      issue,
      project,
      buildingClaims(snap.claims, snap.issues),
      [],
      new Map(snap.issues.map((i) => [i.id, i.lane])),
    ),
    urgent: isUrgent(row),
  })
  if (!laneFree.granted) {
    return `Issue ${issueNumber(issue)} waits for its lane in ${project.name}: ${laneFree.message}`
  }
  const owed = snap.issues
    .filter(
      (i) =>
        i.project === project.name && holdsClaim(i.state, i.waitReason) && !snap.claims.some((s) => s.issue === i.id),
    )
    .map((i) => claimantOf(i.id, i, i.since))
  const room = claimRoom({
    ...roomOf(snap, project),
    holders: buildingClaims(snap.claims, snap.issues)
      .filter((s) => s.repo === project.repo)
      .map((s) => ({ issue: s.issue, urgent: s.urgent, lent: s.lent ?? false })),
    owed,
    candidate: claimantOf(issue, row),
  })
  if (room.granted) return null
  const account = snap.owedAccounts.get(issue)
  const pinned = account ? `; it resumes on account ${account}, which never holds a resume back` : ''
  return `Issue ${issueNumber(issue)} waits for a claim in ${project.name}: ${room.message}${pinned}`
}

export interface StalledClaim {
  issue: IssueId
  /** the account the lead resumes on; null: none on file */
  account: string | null
}

/**
 * Of these Issues, whose refusal for a claim is a stall: the repo's claim would be granted to them right now, in the
 * order that serves resumed leads (`resumeBlock`), so nothing explains the refusal. A repo that is full, or whose
 * free places go to resumed leads ahead of the Issue (a herd woken at once waits its turn), is a rightful wait.
 */
export async function claimStalled(
  deps: CapacityDeps,
  issues: readonly IssueId[],
): Promise<Result<StalledClaim[], PortError>> {
  return deps.uow.run(async (stores) => {
    const snap = await snapshotOf(stores, deps.clock.now())
    // The claims of Issues that stopped working are not released here (a read), but they are no one's any more.
    snap.claims = standingClaims(snap)
    const stalled: StalledClaim[] = []
    for (const issue of issues) {
      const row = snap.issues.find((i) => i.id === issue)
      const project = row && snap.projects.find((p) => p.name === row.project)
      if (!row || !project || snap.claims.some((c) => c.issue === issue)) continue
      if (resumeBlock(snap, row, project)) continue
      const host = snap.owedHosts.get(issue)
      if (host && hostFull(snap, row, host, deps.leadHostCeiling)) continue
      stalled.push({ issue, account: snap.owedAccounts.get(issue) ?? null })
    }
    return ok(stalled)
  })
}

/**
 * Whether a quiet window holds this Issue's lead: it is neither nudged nor sent back, so its turn ends and it stays parked.
 */
export async function quietParked(deps: PlanningDeps, issue: IssueId): Promise<Result<boolean, PortError>> {
  return deps.uow.run(async (stores) => {
    const now = deps.clock.now()
    const states = await stores.capacity.queueStates(now)
    if (quietPhase(states.quiet, now) === null) return ok(false)
    const snap = await snapshotOf(stores, now)
    const row = snap.issues.find((i) => i.id === issue)
    const project = row && snap.projects.find((p) => p.name === row.project)
    return ok(project !== undefined && quietBlock(snap, issue, project) !== null)
  })
}

/** Gives an Issue's claim back (finalize calls this from every exit path). True when it held one. Idempotent. */
export async function releaseClaim(deps: PlanningDeps, issue: IssueId): Promise<Result<boolean, PortError>> {
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    return ok((await capacity.releaseClaims([issue])).length > 0)
  })
}

/** The woken leads served before this one, in claim order. */
function wokenAhead(snap: Snapshot, row: Snapshot['issues'][number]): Snapshot['issues'] {
  // A lead still waiting (a note into a Decision wait) has no wait end: it is behind every woken lead.
  const self = claimantOf(row.id, row, row.state === 'waiting' ? null : row.since)
  return wokenLeads(snap).filter((o) => o.id !== row.id && claimOrder(claimantOf(o.id, o, o.since), self) < 0)
}

/**
 * Why a woken lead's host has no place for it, or null: the host's claims and the woken leads of that host ahead of it
 * fill `leads.atMost`, the ceiling a new lead is held by (`placementRefusal`), so a fix and a watch are held too.
 * `atMost` 0 holds nobody: it takes no new lead and lets its running and sleeping ones finish.
 */
function hostFull(
  snap: Snapshot,
  row: Snapshot['issues'][number],
  host: string,
  ceiling: CapacityDeps['leadHostCeiling'],
): string | null {
  const atMost = ceiling?.(host) ?? 0
  if (atMost === 0) return null
  const leads =
    snap.claims.filter((claim) => claim.host === host).length +
    wokenAhead(snap, row).filter((o) => snap.owedHosts.get(o.id) === host).length
  return leads < atMost ? null : `Issue ${issueNumber(row.id)} waits for ${host}: it runs ${leads} of ${atMost} leads`
}

/**
 * What keeps a woken lead from the mini, or null: the lead aim and its pace, judged as for a new lead (`aimRefusal`,
 * `paceRefusal`), with the woken leads ahead of it in claim order counted as running and starting. A fix and the drill's
 * lead pass, as they do when new. So does a lead woken into its watch: the new watch waits behind this note, and what
 * checks a ship is not held for the host. No stored count yet: no aim. The host's instant readings and the account are not asked:
 * the aim already steps down on load and memory, and the lead is pinned to its account.
 */
async function wakeHold(
  stores: PlanningStores,
  snap: Snapshot,
  row: Snapshot['issues'][number],
  project: StoredProject,
  pace: number | undefined,
): Promise<string | null> {
  if (isUrgent(row) || project.name === DRILL_PROJECT || row.state === 'watching') return null
  const aim = await stores.capacity.leadAim()
  if (!aim) return null
  const ahead = wokenAhead(snap, row).filter((o) => !snap.owedHosts.has(o.id))
  const gate = {
    target: aim.target,
    running: countsForAim(snap.claims, snap.resting),
    woken: ahead.length,
    wokenLandings: ahead.filter((o) => o.lightLanding).length,
    started: leadStarts(
      snap.claims.filter((claim) => !claim.host),
      snap.assignments.filter((a) => !a.host),
      lightLandings(snap).add(row.id),
    ),
    pace,
  }
  const held = aimRefusal(gate, true) ?? paceRefusal(gate, snap.now)?.message
  return held ? `Issue ${issueNumber(row.id)} waits for ${held}` : null
}

export type ResumeDeps = PlanningDeps &
  Pick<CapacityDeps, 'leadHostCeiling'> & { limits?: Pick<CapacityLimits, 'leadPace'> }

export interface ResumeClaim {
  /** `held`: the Issue had its claim; `taken`: it took one now; `closed`: a closed or unknown Issue, nothing to take */
  result: 'held' | 'taken' | 'closed'
}

/**
 * **The claim on resume.** The machine has no claim wait, so the wait is here, at the one place that matters: a lead
 * whose wait ended (an answer, a verdict, a timer, a wake) takes its repo's claim back before anyone tells it so. The
 * `note_lead` effect that ends the wait calls this first and answers `refused` while the repo is full, or while its machine
 * has no place for one more lead (`wakeHold` on the mini, `hostFull` elsewhere), which the outbox retries, so no lead works in a repo without a place (or
 * beside another lead of a capped lane) and no wake passes the lead aim or a host's ceiling. A resume is never kept out by an account's window:
 * the lead is the same session on the account of its latest assignment and moves only when it is walled (`moveWalled`).
 * Meanwhile admission counts the Issue as owed in the repo's claims, so no new lead takes the place it waits for. Owed leads take a place in the order of their waits, oldest first.
 */
export async function resumeClaim(deps: ResumeDeps, issue: IssueId): Promise<Result<ResumeClaim, PortError>> {
  const landing = await landingWorktrees(deps)
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const snap = await snapshotOf(stores, deps.clock.now(), landing)
    await sweepClaims(stores, snap)
    const row = snap.issues.find((i) => i.id === issue)
    // Not an error: `gone` is what the unit of work answers for a lost database, and that one is retried.
    if (!row) return ok<ResumeClaim>({ result: 'closed' })
    const project = snap.projects.find((p) => p.name === row.project)
    // A quiet window holds a note back from a lead that has its claim too: a note starts a turn.
    const quiet = project ? quietBlock(snap, issue, project) : null
    if (quiet) return err({ ...portError('refused', quiet), retryAfterMs: WAKE_RETRY_MS })
    if (snap.claims.some((s) => s.issue === issue)) return ok<ResumeClaim>({ result: 'held' })
    // A repo that is no project any more has no claim to wait for.
    if (!project) return ok<ResumeClaim>({ result: 'held' })
    const block = resumeBlock(snap, row, project)
    // not the outbox's doubling backoff, up to five minutes: a freed place is taken within a minute
    if (block) return err({ ...portError('refused', block), retryAfterMs: WAKE_RETRY_MS })
    const assignment = await stores.capacity.latestAssignment(issue)
    // the lead aim is the mini's: a lead on another host is held by that host's lead ceiling instead
    const held = assignment?.host
      ? hostFull(snap, row, assignment.host, deps.leadHostCeiling)
      : await wakeHold(stores, snap, row, project, deps.limits?.leadPace)
    if (held) return err({ ...portError('refused', held), retryAfterMs: WAKE_RETRY_MS })
    await stores.capacity.takeClaim({
      issue,
      repo: project.repo,
      urgent: isUrgent(row),
      account: assignment?.account ?? null,
      takenAt: deps.clock.now(),
      host: assignment?.host ?? null,
    })
    return ok<ResumeClaim>({ result: 'taken' })
  })
}

/** The account an attempt was admitted on: `start_lead` of package 4 starts the lead there. */
export async function accountOf(
  deps: PlanningDeps,
  issue: IssueId,
  attempt: number,
): Promise<Result<string | null, PortError>> {
  return deps.uow.run(async ({ capacity }) => ok((await capacity.assignmentOf(issue, attempt))?.account ?? null))
}

/**
 * When an account's window opens again by its newest reading: what a lead that hit the wall at `since` waits for. A
 * reading that closes the account says when (the package's `opens_at`). A reading that takes work but was sampled before the
 * wall has not caught up with it: it names the window nearest its ceiling (`wallResetAt`, from the package), the one the lead
 * ran into, so a lead is never woken into a wall the reading does not show yet. A reading that takes work and was sampled
 * after the wall (or with no `since`) says the account is open. Null when no reset is known, and then the lead is woken at once.
 * A spent account (`isSpent`) is never open: with no reset on the reading it is read again after one poll, so the lead
 * is moved (`moveWalled`) or left waiting, never woken on it.
 */
export async function windowOf(
  deps: PlanningDeps,
  account: string,
  since?: Date,
): Promise<Result<{ resetAt: Date | null }, PortError>> {
  return deps.uow.run(async ({ capacity }) => {
    const reading = (await capacity.latestReadings()).find((r) => r.account === account)
    if (!reading) return ok({ resetAt: null })
    const now = deps.clock.now()
    if (isSpent(reading, now)) return ok({ resetAt: spentUntil(reading, now) })
    if (!reading.open) return ok({ resetAt: reading.opensAt && reading.opensAt > now ? reading.opensAt : null })
    const behind = since !== undefined && reading.sampledAt !== null && reading.sampledAt < since
    const wall = reading.wallResetAt
    return ok({ resetAt: behind && wall && wall > now ? wall : null })
  })
}

/** When a spent account's window opens, as far as its reading says; with none known, after the next poll. */
function spentUntil(reading: AccountReading, now: Date): Date {
  return spentOpensAt(reading, now) ?? new Date(now.getTime() + POLL_EVERY_MS)
}

/**
 * Whether the account's own limit is reached by its newest reading: a rate limit it hit (`exhaustedUntil`) or a window at
 * 100 %. The package closes an account earlier than that (the weekly ceiling, the 5-hour maximum), and Claude Code still takes
 * prompts there: only a spent account refuses one. No reading: not spent.
 */
export async function spentOf(deps: PlanningDeps, account: string): Promise<Result<boolean, PortError>> {
  return deps.uow.run(async ({ capacity }) => {
    const reading = (await capacity.latestReadings()).find((r) => r.account === account)
    return ok(reading !== undefined && isSpent(reading, deps.clock.now()))
  })
}

/** A limit stop older than this when it is recorded (a spool replay after a restart) marks nothing. */
const STALE_STOP_MS = 10 * 60_000

/**
 * **A wall is marked on the account.** A session of the account was refused (a `limit_stop`): the account is limit-hit until
 * the reset of the window it ran into (`hitUntil`), through `exhaust` (`claude-account exhausted`), which the picker honours
 * over any sample that disagrees. Without it a lagging session's low figure reopened an account at 100 % and the next lead
 * started there. Null until: no window to blame, or a stop older than `STALE_STOP_MS` (a replay says nothing of the account
 * now), and nothing is marked.
 */
export async function windowHit(
  deps: PlanningDeps,
  account: string,
  at: Date,
  exhaust: (account: string, until: Date) => Result<void, PortError>,
): Promise<Result<{ until: Date | null }, PortError>> {
  if (deps.clock.now().getTime() - at.getTime() > STALE_STOP_MS) return ok({ until: null })
  const read = await deps.uow.run(async ({ capacity }) =>
    ok((await capacity.latestReadings()).find((r) => r.account === account) ?? null),
  )
  if (!read.ok) return read
  const until = read.value ? hitUntil(read.value, deps.clock.now()) : null
  if (!until) return ok({ until: null })
  const marked = exhaust(account, until)
  return marked.ok ? ok({ until }) : marked
}

export type MoveDeps = PlanningDeps & {
  /** the accounts signed in on a lead host; absent or unknown host: a lead there does not move */
  leadHostAccounts?: (host: string) => readonly string[]
}

export interface AccountMove {
  from: string
  to: string
}

/**
 * **A walled lead moves to another open account.** The lead's account ran out (a `wall` stall of its attempt) and the
 * window is still closed: instead of waiting for it, the attempt is given to the account the picker would give a new
 * lead (`pickAccount`: open by the package's verdict, never the account it left), and its claim goes with it.
 * The lead's session follows when its wake is delivered (`noteLead` starts the same session again under the new account;
 * the transcripts of every account lie in one `projects/` directory, so nothing is copied). The prompt cache is per account,
 * so the resumed session reads its whole context uncached once: cheaper than hours of waiting for a window, which is why
 * nothing else but a spent account (`moveSpent`) moves a lead. A project that lists its accounts keeps its lead inside the list.
 * Null when the Issue no longer waits on a wall of this attempt, or no other (listed) account is open.
 * The caller wakes the Issue afterwards; a pass that dies between the two is found by the next, which sees the new account open.
 */
export async function moveWalled(
  deps: MoveDeps,
  input: { issue: IssueId; attempt: number },
): Promise<Result<AccountMove | { leaveHost: string } | null, PortError>> {
  return deps.uow.run<AccountMove | { leaveHost: string } | null, never>(async (stores) => {
    await stores.capacity.lock()
    const now = deps.clock.now()
    const snap = await snapshotOf(stores, now)
    const row = snap.issues.find((i) => i.id === input.issue)
    if (row?.state !== 'waiting' || row.waitReason !== 'wall') return ok(null)
    const latest = await stores.capacity.latestAssignment(input.issue)
    if (!latest || latest.attempt !== input.attempt) return ok(null)
    const moved = await reassignElsewhere(stores, snap, latest, deps.leadHostAccounts)
    if (moved || !latest.host) return ok(moved)
    return ok(openOffHost(snap, latest) ? { leaveHost: latest.host } : null)
  })
}

/** Whether an account the project allows is open that the walled one is not: the next attempt can start on it elsewhere. */
function openOffHost(snap: Snapshot, latest: Assignment): boolean {
  const project = projectFor(snap, latest.issue)
  return (
    pickAccount({
      readings: snap.readings.filter((r) => r.account !== latest.account),
      allowed: project?.project.accounts ?? null,
      ...accountLoad(snap),
      now: snap.now,
    }).picked !== null
  )
}

const projectFor = (snap: Snapshot, issue: IssueId) => {
  const name = snap.issues.find((i) => i.id === issue)?.project
  return snap.projects.find((p) => p.name === name)
}

/**
 * **A resting lead whose account is spent moves before its session resumes.** The same move as `moveWalled`, asked before a
 * wake or a restart: an account at its own limit (`isSpent`) refuses the first prompt, so the lead would only hit the wall
 * there. An account closed by the factory's ceiling alone keeps its leads. Null when it is not spent, or no other account
 * is open.
 */
export async function moveSpent(
  deps: MoveDeps,
  input: { issue: IssueId; attempt: number },
): Promise<Result<AccountMove | null, PortError>> {
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const snap = await snapshotOf(stores, deps.clock.now())
    const latest = await stores.capacity.latestAssignment(input.issue)
    if (!latest || latest.attempt !== input.attempt) return ok(null)
    const reading = snap.readings.find((r) => r.account === latest.account)
    if (!reading || !isSpent(reading, snap.now)) return ok(null)
    return ok(await reassignElsewhere(stores, snap, latest, deps.leadHostAccounts))
  })
}

/** What the pick weighs besides the readings: every claim and owed lead per account, and the accounts loaded since their sample. */
function accountLoad(snap: Snapshot): { loaded: Set<string>; leads: Map<string, number> } {
  const taken = new Set(snap.claims.map((c) => c.issue))
  const owed = snap.issues.filter((i) => holdsClaim(i.state, i.waitReason) && !taken.has(i.id))
  return { loaded: loadedAccounts(snap), leads: leadsOnAccounts(snap.claims, owed, snap.owedAccounts) }
}

/**
 * The account a team member's fresh session starts on: the one a new lead would get, with no project's list (a member holds
 * no repo claim). Read only. Null: no account is open.
 */
export async function pickFreshAccount(
  deps: PlanningDeps,
  /** never this one: the account whose wall the session sits at, which a reading may still show open */
  except: string | null = null,
): Promise<Result<string | null, PortError>> {
  const picked = await pickNextAccount(deps, except)
  return picked.ok ? ok(picked.value.account) : picked
}

export interface FreshPick {
  account: string | null
  /** with no account open: when the first one opens, null when no reading says */
  opensAt: Date | null
}

export async function pickNextAccount(
  deps: PlanningDeps,
  except: string | null = null,
  /** `owner`: the session is his own (a chat), which the order for short weeks never refuses */
  options: { owner?: boolean } = {},
): Promise<Result<FreshPick, PortError>> {
  return deps.uow.run(async (stores) => {
    const snap = await snapshotOf(stores, deps.clock.now())
    const load = accountLoad(snap)
    const all0 = options.owner ? snap.readings.map(forOwner) : snap.readings
    const readings = all0.filter((r) => r.account !== except)
    const pick = pickAccount({ readings, ...load, now: snap.now })
    if (pick.picked) return ok<FreshPick>({ account: pick.picked.account, opensAt: null })
    // the account left out may still be the first one to open again
    const all = pickAccount({ readings: all0, ...load, now: snap.now })
    return ok({ account: null, opensAt: (all.picked ? null : all.opensAt) ?? pick.opensAt })
  })
}

/** The attempt and its claim go to the account a new lead would get, never the one it is on; null: none takes it. */
async function reassignElsewhere(
  stores: PlanningStores,
  snap: Snapshot,
  latest: Assignment,
  hostAccounts: MoveDeps['leadHostAccounts'],
): Promise<AccountMove | null> {
  const project = projectFor(snap, latest.issue)
  // a lead on a lead host stays within the accounts signed in there
  const onHost = latest.host && project ? accountsOn(project, hostAccounts?.(latest.host) ?? []) : null
  if (latest.host && !onHost?.length) return null
  const pick = pickAccount({
    readings: snap.readings.filter((r) => r.account !== latest.account),
    allowed: onHost ?? project?.project.accounts ?? null,
    ...accountLoad(snap),
    now: snap.now,
  })
  if (!pick.picked) return null
  if (!(await stores.capacity.reassign(latest.issue, latest.attempt, pick.picked.account, snap.now))) return null
  return { from: latest.account, to: pick.picked.account }
}
