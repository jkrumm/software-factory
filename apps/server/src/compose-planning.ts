import { rootedRepos } from './adapters/git/repos.ts'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { npmRegistry } from './adapters/npm/registry.ts'
import { deskAccountSource, packageAccountDesk } from './adapters/planning/accounts-source.ts'
import { gitProjectSource, planStorePath } from './adapters/planning/git-projects.ts'
import { hostReader } from './adapters/planning/host.ts'
import { boxReaper } from './adapters/remote/boxes.ts'
import { instaboxApi } from './adapters/remote/instabox-api.ts'
import { rentedAccess } from './adapters/remote/instabox-ssh.ts'
import { rentedProbe } from './adapters/remote/rented.ts'
import { linkCut } from './adapters/loops/stall-switch.ts'
import { controlPathOf, type SshHostLink, sshHostLink } from './adapters/remote/link.ts'
import type { HostLinks } from './kernel/host-link.ts'
import { type LeadEnd, sshProbe } from './adapters/remote/probe.ts'
import { gitIn } from './adapters/process.ts'
import { LEAD_HOST_ROOT, leadLateRef } from './kernel/lead-layout.ts'
import { pressureThreshold } from './kernel/remote-pressure.ts'
import type { StepHostSample } from './kernel/host-lines.ts'
import { DISK_FULL_REASON, MAC_DISK_REASON } from './kernel/host-lines.ts'
import {
  diskFullWhy,
  macDiskWhy,
  hostLabel,
  LEGACY_HOST,
  REMOTE_READING_MAX_AGE_MS,
  type RemoteOffer,
  STEP_ROOT,
  stepRootOf,
  type HostLeads,
} from './kernel/step-hosts.ts'
import {
  giveLeadSlotBack,
  LEAD_GREEN,
  recordLeadStepCost,
  recordLeadStepStart,
  touchLeadSlot,
} from './app/lead-slots.ts'
import { loadOf, type StepHostReading } from './read/machines.ts'
import type { CapacityApi } from './api/capacity.ts'
import type { PlanningApi } from './api/planning.ts'
import {
  admissionPass,
  capacityFacts,
  type CapacityDeps,
  claimQueued,
  claimStalled,
  freeButForCapacity,
  queueView,
  readMachine,
} from './app/capacity-admit.ts'
import { type QueueLook, queueLooks } from './app/queue-look.ts'
import { runsAwayReader } from './app/capacity-runs-away.ts'
import { capacityForLeads } from './app/capacity-leads.ts'
import { seatRolesOf } from './app/capacity-seats.ts'
import { readSpend } from './adapters/leads/spend.ts'
import { type AwayDeps, endAway, getAway, setAway } from './app/away.ts'
import type { QueuePlacesApi } from './api/queue-places.ts'
import { clearPlaces, setLending, setPlaces } from './app/queue-places.ts'
import { getQueueStates, setProjectPrio, setQueueState, setQuietWindow, switchesFor } from './app/capacity-queue.ts'
import { type QuietDeps, watchQuiet } from './app/capacity-quiet.ts'
import { slotHomeReader } from './adapters/host/slot-home.ts'
import { hostMergeLine, keptLines } from './adapters/selfwatch/merge-line.ts'
import {
  giveSlotBack,
  greenStep,
  recordMergeWindow,
  recordStepAnswer,
  slotHomeView,
  recordStepCost,
  recordStepStart,
  type SignalFiler,
  touchSlot,
} from './app/capacity-slots.ts'
import { accountLines, accountsView, clearAccountMode, setAccountMode, setShortOrder } from './app/accounts-view.ts'
import { capacityState, refreshState } from './app/capacity-view.ts'
import {
  addAfter,
  linkIssue,
  removeAfter,
  settleIssue,
  setPrio,
  supersedeIssue,
  unlinkIssue,
} from './app/planning-chain.ts'
import type { PlanningDeps } from './app/planning-deps.ts'
import { answerGate, releaseGatePort } from './app/planning-gates.ts'
import { planningPass } from './app/planning-pass.ts'
import { rankPlan, setPlanStatus } from './app/planning-slate.ts'
import type { SeatRoles } from './app/seat.ts'
import { hostRule, type PlanningSettings } from './app/planning-settings.ts'
import { projectSignals } from './app/planning-signals.ts'
import { syncProjects } from './app/planning-sync.ts'
import { projectStates } from './app/planning-views.ts'
import { sayCure } from './app/limit-cures.ts'
import { applyReplan, fileReplan } from './app/planning-replan.ts'
import type { GatePorts } from './domains/planning/gates.ts'
import { projectOf } from './domains/planning/sync.ts'
import { endedLeadsAmong, loadIssue } from './app/leads.ts'
import { type IssueId, issueId, issueNumber } from './kernel/ids.ts'
import { throwIfStopping } from './kernel/pass-stop.ts'
import { localLine, reportLine } from './kernel/telemetry.ts'
import { key } from './kernel/keys.ts'
import { err, ok, type PortError, type Result } from './kernel/result.ts'

/** The remote is asked for new commits this often; every other pass reads the default branch as last fetched. */
const FETCH_EVERY_MS = 10 * 60_000
/** how long one read of the merge lines serves the admission looks and the reads of the queue */
const LINES_KEPT_MS = 10_000

export interface PlanningComposition {
  planning: PlanningApi
  /** the capacity API; the away letter's preview is added where the checkpoints are composed (`main.ts`) */
  capacity: Omit<CapacityApi, 'awayLetter'>
  queuePlaces: QueuePlacesApi
  /** admission's newest look, null before the first one */
  lastLook: () => QueueLook | null
  /** capacity's side of the leads' ports: the account, the repo claim, the window */
  leads: ReturnType<typeof capacityForLeads>
  /** the host loop's port: the claims, the queue and the load ceiling of this minute */
  capacityFacts: () => ReturnType<typeof capacityFacts>
  /** the steward's port: the Issues queued for lack of a claim, read without polling or sampling the host */
  claimQueued: () => ReturnType<typeof claimQueued>
  /** the cure rule's port: the queued Issues nothing but capacity holds */
  freeButForCapacity: () => ReturnType<typeof freeButForCapacity>
  /** the steward's port: of given Issues refused for a claim, those a claim would be granted to now */
  claimStalled: (issues: readonly IssueId[]) => ReturnType<typeof claimStalled>
  /** planning's side of intake's `ProjectSignals` */
  signals: ReturnType<typeof projectSignals>
  /** what each step host that says so offers now, by name (the newest probe answer; none before the first or for an always-on host) */
  stepHostOffers: () => ReadonlyMap<string, RemoteOffer>
  stepHostReadings: () => Promise<readonly StepHostReading[]>
  /** the link to each host that takes leads; `start` at the boot's schedules, `close` in the drain */
  hostLinks: { of: HostLinks; start(): void; close(): Promise<void> }
  /** the host loop's port: what each step host gives now */
  stepHostSamples: () => Promise<readonly StepHostSample[]>
  /** One pass of the planning loop: the planning pass, then admission. The loop runner schedules it. Answers what stands in the way. */
  pass(): Promise<string[]>
}

/**
 * Wires planning and capacity: the real adapters behind their ports, the use cases the routes call, the ports the other
 * packages take, and the loop that runs the planning pass and then the admission pass.
 */
export function composePlanning(input: {
  writes: PlanningDeps
  /** the unit of work with the lead store: what the quiet window reads turns from */
  leadsUow: QuietDeps['uow']
  roles: SeatRoles
  /** the light seat's gate (`lightReaders`), for the role a queued Issue's lead would start on */
  lightGate?: (() => Promise<boolean>) | undefined
  /** the ports of the gates the planning pass reads beside the ones wired here (`pr`) */
  gates?: GatePorts
  settings: PlanningSettings
  /** the commit the server was built from (`FACTORY_VERSION`) */
  release: string
  /** a scenario's fake package registry (`FACTORY_TEST_NPM_REGISTRY`); undefined: npm's */
  npmRegistry?: string | undefined
  /** this server's data directory: it sets its ssh control paths apart from another server's, and holds the drill's cuts */
  linkScope: string
  /** the projects' own doctors (`doctor:` of a `project.yaml`); absent, no project is asked whether this host can run it */
  doctor?: CapacityDeps['doctor']
  /** where a test that disagreed twice is filed; `file` is set once intake is composed (it is composed after planning) */
  signals?: { file?: SignalFiler }
}): PlanningComposition {
  const { writes, roles, settings, release, doctor, gates } = input
  // The away verbs also read the metered key's spend: the baseline of a cap, and the cap against it.
  const awayDeps: AwayDeps = { ...writes, spend: (now) => readSpend(now) }
  const planStoreDir = join(input.linkScope, 'plan-store')
  const sync = {
    ...writes,
    roles,
    gates: { release: releaseGatePort(npmRegistry({ url: input.npmRegistry }), writes.clock), ...gates },
    source: gitProjectSource({
      roots: settings.repoRoots,
      allow: settings.repoAllow,
      projectsDir: settings.projectsDir,
      planStoreDir,
      release,
      timeoutMs: settings.gitTimeoutMs,
    }),
  }
  const limits = {
    ...hostRule(settings),
    memoryCeilings: settings.memoryCeilings,
    leadPace: settings.leadPace,
  }
  const desk = packageAccountDesk()
  const host = hostReader({
    sysctlBin: settings.sysctlBin,
    minSampleMs: settings.memorySampleMs,
    minRateWindowMs: settings.memoryRateWindowMs,
    loadKeepMs: 1_000,
  })
  const looks = queueLooks()
  const leadHostCeiling = (host: string) => settings.stepHosts.find((entry) => entry.name === host)?.leads?.atMost ?? 0
  const mergeLine = hostMergeLine({ dir: settings.deployLockDir, lsofBin: settings.lsofBin, psBin: settings.psBin })
  const capacity = {
    ...writes,
    looks,
    mergeLines: keptLines(mergeLine, writes.clock, LINES_KEPT_MS),
    limits,
    host,
    ...(doctor ? { doctor } : {}),
    accounts: deskAccountSource(desk),
    desk,
    runsAway: runsAwayReader(),
    stepHosts: () =>
      slots.remote.map((entry) => ({
        name: entry.name ?? LEGACY_HOST,
        projects: entry.projects,
        answer: entry.probe.peek?.() ?? null,
      })),
    leadHosts: () =>
      Promise.all(
        slots.remote.flatMap((entry) =>
          entry.leads === null
            ? []
            : [
                (async () => ({
                  name: entry.name,
                  leads: entry.leads as HostLeads,
                  linkUp: links.get(entry.name)?.state().up ?? false,
                  answer: (await entry.probe.look?.()) ?? null,
                }))(),
              ],
        ),
      ),
    leadHostCeiling,
    seatRoles: (issues: readonly IssueId[]) => seatRolesOf({ uow: input.leadsUow, lightGate: input.lightGate }, issues),
  }
  /** The memory line of each server step host as `GET /v1/machines` reads it, re-read at most every 5 minutes. */
  const memoryLines = new Map<string, { at: number; value: number }>()
  const memoryLineOf = async (host: string): Promise<number> => {
    const now = writes.clock.now()
    const kept = memoryLines.get(host)
    if (kept && now.getTime() - kept.at < 5 * 60_000) return kept.value
    const baseline = await writes.uow.run(async ({ capacity }) => ok(await capacity.pressureBaseline(now, host)))
    const value = pressureThreshold(baseline.ok ? baseline.value : null).memory
    if (baseline.ok) memoryLines.set(host, { at: now.getTime(), value })
    return value
  }
  /** Of these Issue numbers, those that are closed: the step host's sweep removes their scratch directories. */
  async function closedIssues(numbers: readonly number[]): Promise<readonly number[]> {
    if (numbers.length === 0) return []
    const states = await writes.uow.run(async ({ reads }) => ok(await reads.statesOf(numbers.map(issueId))))
    if (!states.ok) return []
    return [...states.value].flatMap(([id, state]) => (state === 'closed' ? [issueNumber(id)] : []))
  }
  // a lead checkout whose attempt has ended: its Issue is closed, or the Issue is on a later attempt; an unreadable one is kept
  async function endedLeads(keys: readonly string[]): Promise<readonly LeadEnd[]> {
    const ended = await writes.uow.run(async ({ work }) => ok(await endedLeadsAmong(keys, (id) => loadIssue(work, id))))
    if (!ended.ok) throw new Error(String(ended.error))
    return ended.value
  }
  /** The mini fetches the host's save of a checkout into the repo's refs/factory/late; the failed step when it could not. */
  async function holdLeadSave(host: string, end: LeadEnd): Promise<string | null> {
    const link = links.get(host)
    if (!link) return 'no link to the host'
    const located = await repos.locate(end.repo)
    if (!located.ok) return `repo not located: ${located.error.detail}`
    const dir = await mkdtemp(join(tmpdir(), 'factory-late-'))
    try {
      const copied = await link.copy(`${LEAD_HOST_ROOT}/late/${end.key}`, dir, 'from_host', LATE_SAVE_TIMEOUT_MS)
      if (!copied.ok) return `copy from the host failed: ${copied.error.detail}`
      const ref = leadLateRef(end.key)
      const fetched = await gitIn(
        located.value,
        [
          'fetch',
          '-q',
          '--no-tags',
          join(dir, 'save.bundle'),
          `+${ref}:${ref}`,
          `+refs/*:refs/factory/late-all/${end.key}/*`,
        ],
        {
          timeoutMs: LATE_SAVE_TIMEOUT_MS,
        },
      )
      if (fetched.exitCode === 0) return null
      return `git fetch failed (exit ${fetched.exitCode}): ${fetched.stderr?.trim().split('\n').at(-1) ?? ''}`
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  const LATE_SAVE_TIMEOUT_MS = 5 * 60_000
  const slots = {
    ...writes,
    slots: settings.slots,
    slotsMax: settings.slotsMax,
    slotPassMs: settings.slotPassMs,
    slotHome: slotHomeReader(settings.deployLockDir, () => writes.clock.now()),
    swapoutCeilingMb: settings.memoryCeilings.swapoutMbPer300s,
    cores: settings.cores,
    loadCeiling: limits.loadCeiling,
    host,
    mergeWindows: mergeLine,
    boxProjects: settings.stepBoxProjects,
    remote: settings.stepHosts.map((entry) => {
      const log = (line: string) => reportLine('error', `steps: ${line}`, 'steps.probe_failed', { ref: entry.name })
      const state = (line: string) => reportLine('warn', `steps: ${line}`, 'steps.state', { ref: entry.name })
      const inner = sshProbe({
        name: entry.name,
        target: entry.target,
        docker: entry.docker,
        // the rented machine is asked over ssh as a server is, without the passes that are the VPS's own
        kind: entry.kind === 'rented' ? 'server' : entry.kind,
        smallDisk: entry.kind === 'rented',
        log,
        removed: (line) => localLine('warn', `steps: ${line}`),
        state,
        ...(entry.kind === 'rented'
          ? {}
          : {
              closedOf: closedIssues,
              endedLeadsOf: endedLeads,
              holdLeadSave: (end: LeadEnd) => holdLeadSave(entry.name, end),
            }),
      })
      if (entry.kind !== 'rented') return { ...entry, probe: inner }
      const probe = rentedProbe({
        name: entry.name,
        inner,
        api: settings.instaboxKey === null ? null : instaboxApi({ key: settings.instaboxKey }),
        access: rentedAccess({ home: settings.home, alias: entry.target }),
        log,
        state,
      })
      return { ...entry, probe }
    }),
  }

  const links = new Map<string, SshHostLink>()
  for (const { name, target, leads } of settings.stepHosts) {
    if (leads === null) continue
    const say = (line: string) => reportLine('warn', `hosts: ${name}: ${line}`, 'hosts.link', { ref: name })
    const link = sshHostLink({
      target,
      controlPath: controlPathOf(input.linkScope, name, target),
      clock: writes.clock,
      cut: linkCut(input.linkScope, name),
      log: say,
    })
    if (link.ok) links.set(name, link.value)
    else say(link.error.detail)
  }

  // a rented host takes no warm box: reaping one would keep it from pausing
  const boxes = slots.remote
    .filter((entry) => entry.kind !== 'rented')
    .map((entry) =>
      boxReaper({
        name: entry.name ?? LEGACY_HOST,
        target: entry.target,
        root: entry.kind === 'runner-mode' ? stepRootOf(entry.kind) : STEP_ROOT,
        kind: entry.kind ?? 'server',
        docker: () => entry.probe.peek?.()?.docker ?? entry.docker,
        memoryLine: () => memoryLineOf(entry.name ?? LEGACY_HOST),
        worktreeExists: existsSync,
        log: (line) => localLine('warn', `steps: ${line}`),
        warn: (line) => reportLine('warn', `steps: ${line}`, 'steps.box', { ref: entry.name }),
      }),
    )

  /**
   * A project by its name, or by a path inside a source root (realpath, the trust boundary): the name the queue keeps its
   * states under. A path outside the roots is `refused`.
   */
  const repos = rootedRepos(settings.repoRoots, settings.repoAllow)
  async function projectName(text: string): Promise<Result<string, PortError>> {
    if (!text.includes('/')) return ok(text)
    const located = await repos.locate(text)
    if (!located.ok) return located
    const known = await writes.uow.run(async ({ planning }) => ok(projectOf(await planning.projects(), located.value)))
    if (!known.ok) return known
    return ok(known.value?.name ?? basename(located.value))
  }

  /** The name, of a project the factory has read. */
  async function knownProject(text: string) {
    const name = await projectName(text)
    if (!name.ok) return name
    const known = await writes.uow.run(async ({ planning }) =>
      ok((await planning.projects()).some((p) => p.name === name.value)),
    )
    if (!known.ok) return known
    if (known.value) return name
    return err({
      kind: 'unknown_project' as const,
      detail: `no project named ${name.value}: the factory has not read its project.yaml`,
    })
  }

  let fetchedAt = Number.NEGATIVE_INFINITY
  /** One pass: the planning pass, then admission, which decides again at every claim. */
  async function pass(): Promise<string[]> {
    const problems: string[] = []
    const fetch = writes.clock.now().getTime() - fetchedAt >= FETCH_EVERY_MS
    const planned = await planningPass(sync, { fetch })
    if (!planned.ok) problems.push(`planning pass: ${planned.error.detail}`)
    else {
      if (fetch) fetchedAt = writes.clock.now().getTime()
      problems.push(...planned.value.errors.map((e) => `planning pass: ${e}`))
    }
    // not awaited: a slow or gone step host holds no pass
    for (const reaper of boxes)
      void reaper.tend().catch((error: unknown) => reportLine('error', `steps: ${String(error)}`, 'steps.box_failed'))
    throwIfStopping()
    const watched = await watchQuiet({ uow: input.leadsUow, clock: writes.clock, host })
    if (!watched.ok) problems.push(`quiet window: ${watched.error.detail}`)
    const admitted = await admissionPass(capacity)
    if (!admitted.ok) problems.push(`admission pass: ${admitted.error.detail}`)
    else {
      problems.push(...admitted.value.notes.map((n) => `admission pass: ${n}`))
      for (const { issue, beside } of admitted.value.admitted)
        if (beside)
          localLine('warn', `admission: ${issue}: Started beside a full mini: its tests run on ${hostLabel(beside)}`)
    }
    return problems
  }

  return {
    planning: {
      projects: (signal) => projectStates(writes, signal),
      planStore: (project) => planStorePath(planStoreDir, project),
      closedPlans: (project) =>
        writes.uow.run(async ({ planning }) => {
          const events = await planning.planEvents()
          const closed = events.filter((event) => event.kind === 'closed' && event.plan.startsWith(`${project}/`))
          return ok([...new Set(closed.map((event) => event.plan))])
        }),
      sync: async ({ landed, ...options }) => {
        if (landed) {
          const kept = await writes.uow.run(async ({ planning }) =>
            ok(await planning.addPlanLanding({ ...landed, at: writes.clock.now() })),
          )
          if (!kept.ok) return kept
        }
        return syncProjects(sync, options)
      },
      pass: (options) => planningPass(sync, options),
      answerGate: (request) => answerGate(writes, request),
      rankPlan: (request) => rankPlan(writes, request),
      setPlanStatus: (request) => setPlanStatus(writes, request),
      settle: (request) => settleIssue(writes, request),
      after: (request) => addAfter(writes, { ...request, running: true }),
      unafter: (request) => removeAfter(writes, request),
      link: (request) => linkIssue(writes, request),
      unlink: (request) => unlinkIssue(writes, request),
      supersede: (request) => supersedeIssue(writes, request),
      replan: (request) => fileReplan(writes, request),
      applyReplan: (request) => applyReplan(writes, request),
      cures: (request) => sayCure(writes, request),
      prio: (request) =>
        setPrio(writes, {
          issue: request.issue,
          value: request.value,
          actor: request.actor,
          key: key('prio', request.key ?? writes.ids.next('prio')),
        }),
    },
    lastLook: looks.get,
    queuePlaces: {
      set: async (request) => {
        const name = await knownProject(request.project)
        return name.ok ? setPlaces(writes, { ...request, project: name.value }) : name
      },
      clear: async (request) => {
        const name = await knownProject(request.project)
        return name.ok ? clearPlaces(writes, { project: name.value }) : name
      },
      lend: async (request) => {
        if (request.project === null) return setLending(writes, request)
        const name = await knownProject(request.project)
        return name.ok ? setLending(writes, { ...request, project: name.value }) : name
      },
    },
    capacity: {
      limits: { ...limits, slots: settings.slots },
      state: () => capacityState(capacity),
      machine: () => readMachine(capacity),
      refresh: () => refreshState(capacity),
      accounts: () => accountsView(capacity),
      accountLines: async () => accountLines(capacity),
      setAccountMode: (account, body) => setAccountMode(capacity, account, body),
      clearAccountMode: (account) => clearAccountMode(capacity, account),
      setShortOrder: (change) => setShortOrder(capacity, change),
      admit: () => admissionPass(capacity),
      away: (request) => getAway(awayDeps, request),
      setAway: (request) => setAway(awayDeps, request),
      endAway: (request) => endAway(awayDeps, request),
      queue: () => queueView(capacity),
      queueStates: async (project) => {
        const states = await getQueueStates(writes)
        if (!states.ok) return states
        const known = await writes.uow.run(async ({ planning }) => ok((await planning.projects()).map((p) => p.name)))
        if (!known.ok) return known
        // every known project shows its priority, 0 when none was set
        const prios = (names: readonly string[]) =>
          new Map(names.map((n) => [n, states.value.prios.get(n) ?? 0] as const))
        if (project === undefined) return ok({ ...states.value, prios: prios(known.value) })
        const name = await projectName(project)
        if (!name.ok) return name
        const own = states.value.projects.get(name.value)
        return ok({
          global: states.value.global,
          projects: new Map(own ? [[name.value, own]] : []),
          switches: switchesFor(states.value, name.value),
          prios: prios([name.value]),
          quiet: states.value.quiet,
        })
      },
      setProjectPrio: async (request) => {
        const name = await projectName(request.project)
        if (!name.ok) return name
        const known = await writes.uow.run(async ({ planning }) =>
          ok((await planning.projects()).some((p) => p.name === name.value)),
        )
        if (!known.ok) return known
        if (!known.value)
          return err({
            kind: 'unknown_project' as const,
            detail: `no project named ${name.value}: the factory has not read its project.yaml`,
          })
        return setProjectPrio(writes, { ...request, project: name.value })
      },
      setQuietWindow: async (request) => {
        if (request.window === null) return setQuietWindow(writes, request)
        const name = await projectName(request.window.project)
        if (!name.ok) return name
        const known = await writes.uow.run(async ({ planning }) =>
          ok((await planning.projects()).some((p) => p.name === name.value)),
        )
        if (!known.ok) return known
        if (!known.value)
          return err({
            kind: 'unknown_project' as const,
            detail: `no project named ${name.value}: the factory has not read its project.yaml`,
          })
        return setQuietWindow(writes, { ...request, window: { ...request.window, project: name.value } })
      },
      setQueueState: async (request) => {
        if (request.project === null) return setQueueState(writes, request)
        const name = await projectName(request.project)
        return name.ok ? setQueueState(writes, { ...request, project: name.value }) : name
      },
      touchSlot: (request, lead) => (lead ? touchLeadSlot(slots, request, lead) : touchSlot(slots, request)),
      giveSlotBack: (id, lead) => (lead ? giveLeadSlotBack(writes, id, lead) : giveSlotBack(writes, id)),
      greenStep: async (request, lead) => (lead ? ok(LEAD_GREEN) : greenStep(writes, request)),
      recordStepAnswer: async (run, lead) => (lead ? ok(false) : recordStepAnswer(writes, run)),
      slotHome: () => slotHomeView(slots),
      recordStepStart: (run, lead) => {
        // a remote lead's run says nothing about a step host's disk
        if (lead) return recordLeadStepStart(writes, run, lead)
        // a step found that host's disk full: its retention runs now, not at the next hour
        if (run.diskFull) slots.remote.find((entry) => entry.name === run.host)?.probe.trim?.()
        return recordStepStart(writes, run)
      },
      recordStepCost: (cost, lead) => {
        // a remote lead's run files no signal
        if (lead) return recordLeadStepCost(writes, cost, lead)
        return recordStepCost(
          writes,
          cost,
          input.signals ? (body) => input.signals?.file?.(body) ?? Promise.resolve({ ok: false }) : undefined,
        )
      },
      recordMergeWindow: (window) => recordMergeWindow(writes, window),
    },
    leads: capacityForLeads(
      {
        ...writes,
        limits,
        leadHostCeiling,
        leadHostAccounts: (host) => settings.stepHosts.find((entry) => entry.name === host)?.leads?.accounts ?? [],
      },
      (account, until) => desk.exhaust(account, until),
    ),
    capacityFacts: () => capacityFacts(capacity),
    claimQueued: () => claimQueued(capacity),
    freeButForCapacity: () => freeButForCapacity(capacity),
    claimStalled: (issues) => claimStalled(capacity, issues),
    signals: projectSignals(writes),
    /** what each step host that says so offers now, by name (the newest probe answer; none before the first or for an always-on host) */
    stepHostOffers: (): ReadonlyMap<string, RemoteOffer> =>
      new Map(
        slots.remote.flatMap((entry) => {
          const answer = entry.probe.peek?.()
          if (answer?.offer === undefined) return []
          // an answer older than the placement takes grants nothing, so the read says so, not what it last offered
          const stale = writes.clock.now().getTime() - answer.reading.at.getTime() > REMOTE_READING_MAX_AGE_MS
          const offer: RemoteOffer = stale
            ? { serving: false, offered: 0, why: 'its probe has not answered lately' }
            : answer.offer
          return [[entry.name, offer] as const]
        }),
      ),
    /** each step host as `GET /v1/machines` shows it: asks the host again, waiting only when what it has is old */
    stepHostReadings: () =>
      Promise.all(
        slots.remote.map(async (entry): Promise<StepHostReading> => {
          const answer = (await entry.probe.look?.()) ?? null
          // the MacBook's pressure is 0 or 100: it has no line of its own
          const memoryPressureLine = entry.kind === 'runner-mode' ? 0 : await memoryLineOf(entry.name)
          const link = links.get(entry.name)?.state() ?? null
          return { name: entry.name, kind: entry.kind, answer, memoryPressureLine, leads: entry.leads, link }
        }),
      ),
    stepHostSamples: () =>
      Promise.all(
        slots.remote.map(async (entry): Promise<StepHostSample> => {
          const answer = (await entry.probe.look?.()) ?? null
          const answered =
            answer !== null && writes.clock.now().getTime() - answer.reading.at.getTime() <= REMOTE_READING_MAX_AGE_MS
          const offer = answered ? answer.offer : undefined
          const full = answered && diskFullWhy(answer.reading) !== null
          const macFull = answered && macDiskWhy(answer.reading) !== null
          return {
            host: entry.name,
            offering: !full && answered && (offer === undefined || (offer.serving && offer.offered > 0)),
            answered,
            offered: offer?.offered,
            // a host that says it does not serve gives a placeholder reading of its load
            ...(answered && (offer === undefined || offer.serving) ? loadOf(answer.reading) : {}),
            reasons: [...(offer?.reasons ?? []), ...(full ? [macFull ? MAC_DISK_REASON : DISK_FULL_REASON] : [])],
          }
        }),
      ),
    hostLinks: {
      of: (host) => links.get(host) ?? null,
      start: () => {
        for (const link of links.values()) link.start()
      },
      close: async () => {
        await Promise.all([...links.values()].map((link) => link.close()))
      },
    },
    pass,
  }
}
