import { leadCollector } from './app/lead-saves.ts'
import { REMOTE_TRANSCRIPTS_DIR } from './kernel/lead-layout.ts'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { relayAgwAdapter } from './adapters/agw/relay.ts'
import { checkRoom, followedRefNames, readParityList } from './app/check-room.ts'
import { relayProgram } from './app/relay.ts'
import { consoleCamera } from './adapters/remote/console-camera.ts'
import { relayProgramsAdapter } from './adapters/remote/relay-programs.ts'
import { githubFixedBefore } from './adapters/github/fixed-before.ts'
import type { SQL } from 'bun'
import type { OpenWhen, TickAnswer } from '@software-factory/contract'
import { postgresCapacityStore } from './adapters/postgres/capacity-store.ts'
import { readClaudeShort } from './app/open-seat.ts'
import { gitBranches } from './adapters/git/branches.ts'
import { gitWorktrees } from './adapters/git/worktrees.ts'
import { existsSync } from 'node:fs'
import { githubVisibility } from './adapters/github/visibility.ts'
import { leadRefs } from './app/lead-refs.ts'
import { sshLeadCheckouts } from './adapters/remote/lead-checkout.ts'
import { hcRequestTerminals } from './adapters/hc/request-terminals.ts'
import { leadRequestFiles } from './adapters/leads/request-files.ts'
import { type LeadRequestDeps, leadRequests } from './app/lead-requests.ts'
import { basaltUiSkill } from './adapters/basalt/ui.ts'
import { makefileMergeGuard } from './adapters/git/merge-guard.ts'
import { rootedRepos } from './adapters/git/repos.ts'
import { HcTerminals } from './adapters/hc/terminals.ts'
import { leadContainers } from './adapters/remote/lead-container.ts'
import { leadLines } from './adapters/remote/lead-lines.ts'
import { openRemoteLeadSocket } from './compose-remote-lead.ts'
import { leadPrograms } from './adapters/programs/programs.ts'
import { SpoolReplayer } from './adapters/leads/spool.ts'
import { liveFiles } from './adapters/leads/live-files.ts'
import { composeCharter, draftFolder, memberFolder } from './adapters/leads/member-folder.ts'
import { linewatchOnline } from './adapters/leads/linewatch.ts'
import { fileRoles } from './adapters/leads/roles.ts'
import type { LeadSettings } from './adapters/leads/settings.ts'
import { fileTranscripts, fileTranscriptTails } from './adapters/leads/transcripts.ts'
import { type HookHandlers, listenOnSocket, type SocketListener } from './adapters/socket/listener.ts'
import type { LeadRoutes } from './api/leads.ts'
import { backgroundEnded, blockedUnstarted } from './app/leads-held.ts'
import { LeadGuard } from './app/lead-guard.ts'
import { LeadRevivals } from './app/lead-revivals.ts'
import type { LeadDeps, LeadsUow } from './app/leads.ts'
import { replayLines, recordHook, stopCheck } from './app/leads-hooks.ts'
import { leadChanges } from './app/lead-changes.ts'
import { gitChanges } from './adapters/git/changes.ts'
import { leadLive, sessionScreen } from './app/lead-live.ts'
import { apiErrorMemory, apiErrorPorts } from './app/leads-api-errors.ts'
import { archiveTidyMemory, worktreeSweepMemory } from './app/leads-sweep.ts'
import { leadPorts, leadTick } from './app/leads-tick.ts'
import { hostSilence } from './app/leads-silence.ts'
import { handOverLanding } from './app/landing-handover.ts'
import { blockIssue, closeIssue, deferIssue, toMiniIssue } from './app/leads-verbs.ts'
import type { EffectPorts } from './domains/work/ports.ts'
import { typePacer } from './app/type-pace.ts'
import { defaultLiveDir } from '@software-factory/contract/spool'
import type { Clock } from './kernel/clock.ts'
import type { RemoteLine } from './kernel/transcript-line.ts'
import { freshFor } from './kernel/fresh-for.ts'
import { DEFAULT_SILENCE_MINUTES, type StepHostConfig } from './kernel/step-hosts.ts'
import type { HostLinks } from './kernel/host-link.ts'
import { reportLine } from './kernel/telemetry.ts'
import { issueCosts } from './read/issue-costs.ts'
import { readOpenGate, readTripwire } from './read/kpis-seats.ts'
import { readSpend } from './adapters/leads/spend.ts'
import { type IdSource, issueNumber } from './kernel/ids.ts'
import { hostsByKey } from './app/lead-lines.ts'
import { leadToken, memberToken } from './kernel/member-token.ts'
import { threadToken } from './kernel/thread-token.ts'
import { memberHooks, type TeamUow } from './app/team-hooks.ts'
import { sessionEvents, type SessionEvents, type StoriesUow } from './app/session-events.ts'
import { threadHooks, type ThreadUow } from './app/thread-hooks.ts'
import { threadSessions, type ThreadSessionDeps, type ThreadSessions } from './app/thread-sessions.ts'
import type { Threads } from './app/threads.ts'
import { type ShiftPacket, type TeamShiftDeps, teamShifts, type TeamShifts } from './app/team-shifts.ts'
import type { TeamUses } from './app/team.ts'
import type { TeamWakes } from './app/team-wakes.ts'
import type { ArchiveTidy } from './kernel/transcript-archive.ts'
import { ok, type PortError, type Result } from './kernel/result.ts'

/** linewatch's status on this host (loopback): whether the line is up, which an offline API incident waits for. */
const LINEWATCH_STATUS_URL = 'http://127.0.0.1:7731/api/status'

/** The light seat's gate off one tripwire reading: triage's `small` starts light only while it is met. */
export function lightReaders(sql: SQL, clock: Clock): Pick<LeadDeps, 'lightGate'> {
  const tripwire = freshFor(LIGHT_GATE_FRESH_MS, () => readTripwire(sql, { now: clock.now(), cost: issueCosts(sql) }))
  return { lightGate: async () => (await tripwire()).met === true }
}

/**
 * The open seat's readers: the metered key's rolling 30-day spend from the snapshot the gateway's wallet gate reads, the open
 * seat's gate of each rung over one reading of its figures against the rung's Claude row, and whether the Claude accounts are
 * short (`FACTORY_OPEN_WHEN`), read off the readings admission reads.
 */
export function openReaders(sql: SQL, clock: Clock, when: OpenWhen): Pick<LeadDeps, 'openSeat'> {
  const rungs = ['light', 'lead', 'strong'] as const
  const gates = new Map<(typeof rungs)[number], () => Promise<boolean>>(
    rungs.map((rung) => [
      rung,
      freshFor(LIGHT_GATE_FRESH_MS, () => readOpenGate(sql, { now: clock.now(), cost: issueCosts(sql), rung })),
    ]),
  )
  return {
    openSeat: {
      spend: (now) => readSpend(now),
      gate: (rung) => gates.get(rung)?.() ?? Promise.resolve(true),
      when,
      claudeShort: () => readClaudeShort(postgresCapacityStore(sql), clock.now()),
    },
  }
}

/** The factory's own repo: its main checkout holds the members' charters (`team/<member>.md`) and names their tabs' space. */
export const SELF_REPO = 'software-factory'

/** The `gh` factory sessions run, so what a relayed call spends of GitHub's budget is noted too. */
const GH_SHIM = join(import.meta.dir, '..', '..', '..', 'integrations', 'claude-code', 'bin', 'gh')

/** How long one reading of the light seat's tripwire serves the starts. */
const LIGHT_GATE_FRESH_MS = 10 * 60_000

export interface LeadsComposition {
  routes: LeadRoutes
  /** what a lead or a chat's agent said and did */
  story: SessionEvents['story']
  /** one pass of the lead tick: spool, lost leads, outbox; with `signal` a drain ends it before its next step */
  tick(signal?: AbortSignal): Promise<Result<TickAnswer, PortError>>
  /** types text into a terminal (the note a planning session that holds a repo's marks is sent) */
  type: LeadDeps['terminals']['type']
  /** whether an agent in a terminal would hear typed text (a hold on marks asks before it answers held) */
  hears: LeadDeps['terminals']['hears']
  /** what a remote lead's transcript copy ends on (`app/lead-saves.ts`) */
  remoteLine: (session: string) => RemoteLine | undefined
  /** the stop key of a paused lead's terminal (`issue pause --now`) */
  stopKey: Pick<LeadDeps['terminals'], 'find' | 'interrupt'>
  /** whether a lead's terminal holds text in its input box that was never submitted (the steward's idle rule) */
  holdsDraft(lead: string): Promise<Result<boolean, PortError>>
  /** answers a lead's start question when its screen shows one (the steward, before its idle rule) */
  answerStart(lead: string): Promise<Result<boolean, PortError>>
  /** whether a lead's agent sits blocked in a terminal that saw no turn (the steward, before its idle rule) */
  blockedUnstarted(lead: string): Promise<Result<boolean, PortError>>
  /** ends a lead's session, dormant until its next wake (the steward, for a lead that hears nothing) */
  endSession(lead: string): Promise<Result<void, PortError>>
  /** whether the background work a lead's last turn listed is gone without waking it (the steward's idle rule) */
  backgroundEnded(lead: string): Promise<Result<boolean, PortError>>
  /** one pass over the transcript archive (retention, compression, finished projects); null: one was already running */
  tidyArchive(): Promise<Result<ArchiveTidy | null, PortError>>
  /** the hook socket, bound; stopping it removes the file */
  listen(): Promise<SocketListener>
  /** closes the sockets of the leads on lead hosts; the next server opens them again */
  closeLines(): Promise<void>
  /** the team members' shifts: one pass per member starts its tab on a wake and types the shift (row tm-member-runtime) */
  team: TeamShifts
  /** the chats' agents: one pass starts those a message waits for and types the lines that point at it */
  threads: ThreadSessions
}

/**
 * Wires the leads: adapters behind the domain's ports, the use cases, the routes, the socket and the tick. The ports
 * capacity owns (the account, the repo claim, the window) come in from `compose-planning.ts`.
 */
export function composeLeads(input: {
  sql: SQL
  uow: LeadsUow
  clock: Clock
  ids: IdSource
  settings: LeadSettings
  /** the deployed commit: a stored worktree look holds only for it */
  version: string
  /** the agw a lead on another machine relays to */
  agwBin: string
  /** the step hosts of the settings: the ones that take leads are the lead hosts */
  stepHosts?: readonly StepHostConfig[]
  /** the server's ssh link per lead host (`kernel/host-link.ts`); unset, no host has one */
  hostLinks?: HostLinks
  /** the main checkouts of the followed projects: the lead hosts hold the public ones for their leads to read */
  followedRepos: () => Promise<Result<readonly string[], PortError>>
  /** the API, for the leads on lead hosts: asked at a call, since the app is made after the leads */
  api: (request: Request) => Response | Promise<Response>
  /** the light seat's gate, one reading shared with the badge's planned seat (`lightReaders`) */
  light: Pick<LeadDeps, 'lightGate'>
  /** the open seat's readers (`openReaders`) */
  open: Pick<LeadDeps, 'openSeat'>
  capacity: Pick<LeadDeps, 'seats' | 'claims' | 'windows'> & {
    /** the account a team member's fresh session starts on; null when none is open */
    freshAccount: (except: string | null) => Promise<Result<string | null, PortError>>
    /** the same pick, with when the first account opens when none is */
    nextAccount: (except: string | null) => Promise<Result<{ account: string | null; opensAt: Date | null }, PortError>>
  }
  /** the team record's verbs and wake queue, and the owner's token the members' tokens derive from */
  team: {
    uses: TeamUses
    wakes: TeamWakes
    uow: TeamUow
    clearAboveTokens: number
    clearAboveTokensOf: TeamShiftDeps['clearAboveTokensOf']
    ownerToken: string
    /** the factory's data directory: the members' folders are under it */
    dataDir: string
    packet?: ShiftPacket
  }
  /** the chats, where the hooks of a chat's agent are kept */
  threadUow: ThreadUow
  /** the stories of leads and chats */
  storiesUow: StoriesUow
  /** the chats the runner looks at */
  threadDesk: Threads['desk']
  threadCrowded: NonNullable<ThreadSessionDeps['crowded']>
  /** the project's check tiers (`project.yaml` `checks:`), read from the stored project */
  checks: LeadDeps['checks']
  /** the live Console's address (`FACTORY_CONSOLE_URL`), for the briefs of this repo's own leads */
  consoleUrl: string
  /** the Console listener's port on loopback, where a lead on a lead host has its pictures taken */
  consolePort: number
  /** `RepoPrivacy.read`, the lookup the chats' state shares */
  repoPrivate: NonNullable<LeadDeps['repoPrivate']>
  /** the project's declared `steps:`, read from the stored project */
  steps: NonNullable<LeadRequestDeps['steps']>['declared']
  /** quality's port: opens the Watch after a ship. The one outbox runs it with the leads' ports. */
  startWatch: EffectPorts['start_watch']
  /** `FACTORY_GITHUB_TOKEN` and API base: with no token a merged pull request is not asked about */
  github: { token: string | null; apiUrl: string; fetch?: typeof fetch }
  /** the checkpoints' side of the Errand "log in account X" */
  loginErrands: NonNullable<LeadDeps['apiErrors']>['errands']
  /** the host's processes and the slots granted now: what quiescing looks at before it ends a lead */
  host: Pick<NonNullable<LeadDeps['quiesce']>, 'processes' | 'slotCwds'> & {
    /** the same table read fresh every time: a lead held at the wall must be looked at as it is now (see `holdWalledLeads`) */
    processTable: NonNullable<LeadDeps['processTable']>
  }
}): LeadsComposition {
  const { settings: s } = input
  const programs = leadPrograms(s)
  const live = liveFiles(defaultLiveDir(s.home))
  const consolePictures = { repo: SELF_REPO, camera: consoleCamera({ dataDir: tmpdir(), port: input.consolePort }) }
  const stories = sessionEvents({ uow: input.storiesUow, live, clock: input.clock })
  if (!s.agentToken)
    reportLine(
      'error',
      'leads: FACTORY_AGENT_TOKEN is not set; a lead starts with its own token, but a shell of it that drops that one resolves none',
      'leads.token_missing',
    )
  const transcriptMirror = join(input.team.dataDir, REMOTE_TRANSCRIPTS_DIR)
  const tails = fileTranscriptTails({
    archiveDir: s.archiveDir,
    projectsDirs: async () => [
      ...(await Promise.all(programs.map((program) => program.transcriptDirs()))).flat(),
      transcriptMirror,
    ],
  })
  const links = input.hostLinks ?? (() => null)
  const savesFailed = (error: unknown) =>
    reportLine('error', `leads: collecting a remote lead's saves failed: ${String(error)}`, 'leads.saves')
  const leadHost = (name: string) => input.stepHosts?.find((host) => host.name === name && host.leads) ?? null
  const target = (name: string) => leadHost(name)?.target ?? null
  const repos = rootedRepos(s.repoRoots, s.repoAllow)
  const requestTerminals = hcRequestTerminals({ bin: s.hcBin, ...(s.hcSession ? { session: s.hcSession } : {}) })
  const checkouts = sshLeadCheckouts({
    links,
    target,
    // the two need each other: a fetch asks whether a request runs, a request fetches
    requestRuns: (issue, attempt, what) => requests.runs(issue, attempt, what),
  })
  const containers = leadContainers({ links, docker: (name) => leadHost(name)?.docker ?? null })
  const refs = leadRefs({
    hosts: (input.stepHosts ?? []).filter((host) => host.leads).map((host) => host.name),
    links,
    repos: input.followedRepos,
    sourceRoot: join(s.home, 'SourceRoot'),
    visibility: githubVisibility(input.github),
    refs: checkouts,
    clock: input.clock,
    unread: (names) =>
      reportLine(
        'warn',
        `leads: ref checkouts: GitHub did not say whether these are public, the hosts keep what they hold: ${names.join(', ')}`,
        'leads.refs',
      ),
  })
  const ownBin = join(s.home, '.local', 'bin')
  const bin = join(ownBin, 'factory')
  const requests = leadRequests({
    checkouts,
    steps: { declared: input.steps, stepTwin: checkouts.stepTwin, stepReturns: checkouts.stepReturns },
    terminals: requestTerminals,
    files: leadRequestFiles(join(input.team.dataDir, 'lead-requests')),
    attempt: (issue, attempt) => input.uow.run(async ({ leads }) => ok(await leads.attempt(issue, attempt))),
    agentToken: s.agentToken,
    apiUrl: s.apiUrl,
    factoryBin: existsSync(bin) ? bin : 'factory',
    path: [ownBin, join(s.home, '.bun', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', process.env.PATH ?? ''].join(
      ':',
    ),
    now: () => input.clock.now(),
  })
  const hooks: HookHandlers = {
    event: async (body) => {
      const recorded = await recordHook(deps, body)
      // beside the answer: the hook waits 300 ms, and a fetch and a copy take longer
      if (recorded.ok && body.kind === 'saved') void collector.saved(body.session).catch(savesFailed)
      return recorded
    },
    stopCheck: (session, body) => stopCheck(deps, session, body),
  }
  const lines = leadLines({
    dir: join(dirname(s.socket), 'leads'),
    links,
    listen: ({ issueId, attempt, host, repo, branch }, path) =>
      openRemoteLeadSocket({
        path,
        lead: { issue: issueId, attempt, repo },
        app: { handle: input.api },
        hooks,
        fetchBranch: async () => {
          const located = await repos.locate(repo)
          if (!located.ok) return located
          return checkouts.fetchBranch({ host, repo: located.value, issue: issueNumber(issueId), attempt, branch })
        },
      }),
  })
  const online = linewatchOnline({ url: LINEWATCH_STATUS_URL })
  const deps: LeadDeps = {
    uow: input.uow,
    clock: input.clock,
    ids: input.ids,
    terminals: new HcTerminals({
      bin: s.hcBin,
      ...(s.hcSession ? { session: s.hcSession } : {}),
      programs,
      ...(s.agentToken ? { agentToken: s.agentToken } : {}),
      leadToken: (key) => leadToken(input.team.ownerToken, key),
      ...(s.apiUrl ? { apiUrl: s.apiUrl } : {}),
      hosts: {
        placed: () => hostsByKey(input.uow),
        target,
        containers,
      },
    }),
    guard: new LeadGuard(),
    revivals: new LeadRevivals(),
    live,
    stories,
    worktrees: gitWorktrees({ archiveDir: s.archiveDir }),
    checkouts,
    lines,
    branches: gitBranches(input.github),
    repos,
    checks: input.checks,
    mergeGuard: makefileMergeGuard(),
    basaltUi: basaltUiSkill(),
    consoleUrl: input.consoleUrl,
    repoPrivate: input.repoPrivate,
    fixedBefore: githubFixedBefore(input.github),
    roles: fileRoles(
      s.rolesFile,
      programs.map((program) => program.id),
    ),
    seats: input.capacity.seats,
    claims: input.capacity.claims,
    windows: input.capacity.windows,
    transcripts: fileTranscripts({
      archiveDir: s.archiveDir,
      retentionDays: s.archiveRetentionDays,
      maxBytes: s.archiveMaxGib * 1024 ** 3,
      projectsDirs: async () => [
        ...(await Promise.all(programs.map((program) => program.transcriptDirs()))).flat(),
        transcriptMirror,
      ],
    }),
    saves: checkouts,
    silence: hostSilence({
      links,
      silenceMinutesOf: (name) => leadHost(name)?.leads?.silenceMinutes ?? DEFAULT_SILENCE_MINUTES,
      online,
      requestRuns: (issue, attempt) => requests.runs(issue, attempt, 'branch'),
    }),
    transcriptMirror,
    programTraits: (id) => programs.find((program) => program.id === id),
    programBrief: (id, input) => programs.find((program) => program.id === id)?.brief?.(input) ?? null,
    idleScreenMs: s.idleScreenMs,
    graceMs: s.graceMs,
    typePace: typePacer({ clock: input.clock, gapMs: s.typeGapMs }),
    processTable: input.host.processTable,
    // The tripwire over the last days is a heavy read (it prices attempts): one answer serves every start of the next minutes.
    ...input.light,
    ...input.open,
    quiesce: {
      afterMs: s.quiesceAfterMs,
      maxReviveTries: s.maxReviveTries,
      processes: input.host.processes,
      slotCwds: input.host.slotCwds,
    },
    threadHooks: threadHooks({ uow: input.threadUow, clock: input.clock }),
    memberHook: memberHooks({ uow: input.team.uow, hit: (account, at) => input.capacity.windows.hit(account, at) }),
    apiErrors: apiErrorPorts({
      tails,
      errands: input.loginErrands,
      delaysMs: s.resumeDelaysMs,
      staggerMs: s.resumeStaggerMs,
      detectAfterMs: s.apiErrorDetectMs,
      probeEveryMs: s.apiErrorProbeMs,
      online,
    }),
  }
  const ports: EffectPorts = { ...leadPorts(deps), start_watch: input.startWatch }
  const replayer = new SpoolReplayer({
    dir: s.spoolDir,
    now: () => input.clock.now(),
    sink: async (lines) => {
      await replayLines(deps, lines)
    },
    knownKeys: async (sessions) => {
      const stored = await deps.uow.run(async ({ leads }) => ok(await leads.hookKeys(sessions)))
      if (!stored.ok) throw new Error(`spool keys: ${stored.error.detail}`)
      return stored.value
    },
  })
  const memory = apiErrorMemory()
  const collector = leadCollector(() => deps, tails)
  const sweep = worktreeSweepMemory(input.version)
  const tidy = archiveTidyMemory(input.clock.now())
  let spoolReplayed = false
  const replaySpool = async () => {
    const replayed = await replayer.replay()
    spoolReplayed = true
    return replayed
  }
  const tick = (signal?: AbortSignal) => {
    // a lead that stopped reading still gets its branches written back; beside the pass, which runs no git
    void requests.settleAll().then(
      (problems) => {
        for (const problem of problems) reportLine('error', `leads: ${problem}`, 'leads.requests')
      },
      (error: unknown) =>
        reportLine('error', `leads: settling the requests failed: ${String(error)}`, 'leads.requests'),
    )
    // and what remote leads saved while their host was away
    void collector.sweep().catch(savesFailed)
    // beside the pass too: a push of a large repo takes minutes
    void refs().then(
      (problems) => {
        for (const problem of problems) reportLine('error', `leads: ref checkouts: ${problem}`, 'leads.refs')
      },
      (error: unknown) => reportLine('error', `leads: the ref checkouts failed: ${String(error)}`, 'leads.refs'),
    )
    return leadTick({
      leads: deps,
      ports,
      replaySpool,
      apiErrorMemory: memory,
      worktreeSweep: sweep,
      archiveTidy: tidy,
      ...(signal ? { signal } : {}),
    })
  }

  return {
    routes: {
      relay: (lead, body) =>
        relayProgram(
          {
            uow: deps.uow,
            checkouts,
            agw: relayAgwAdapter({ bin: input.agwBin }),
            programs: relayProgramsAdapter({ gh: GH_SHIM, rollhook: 'rollhook' }),
            console: consolePictures,
          },
          lead,
          body,
        ),
      checkRoom: checkRoom({
        hosts: (name) => {
          const host = leadHost(name)
          return host?.leads ? { name, accounts: host.leads.accounts, docker: host.docker ?? null } : null
        },
        links,
        checkouts,
        containers,
        relay: {
          agw: relayAgwAdapter({ bin: input.agwBin }),
          programs: relayProgramsAdapter({ gh: GH_SHIM, rollhook: 'rollhook' }),
          console: consolePictures,
        },
        refs: async () => {
          const problems = await refs()
          for (const problem of problems) reportLine('error', `leads: ref checkouts: ${problem}`, 'leads.refs')
          return followedRefNames(input.followedRepos, join(s.home, 'SourceRoot'))
        },
        repo: () => repos.locate(SELF_REPO),
        list: () => readParityList(join(import.meta.dir, '../../../config/lead-parity.json')),
        listen: (path, hookHandlers, lead) => listenOnSocket(path, hookHandlers, lead),
        socketDir: join(dirname(s.socket), 'leads'),
        record: (check) => input.uow.run(async ({ capacity }) => ok(await capacity.recordLeadCheck(check))),
        clock: input.clock,
      }),
      close: (issue, body) => closeIssue(deps, issue, body),
      defer: (issue, body) => deferIssue(deps, issue, body),
      block: (issue, body) => blockIssue(deps, issue, body),
      toMini: (issue, body) => toMiniIssue(deps, issue, body),
      handOver: (issue, body) =>
        handOverLanding(
          { ...deps, handsOver: s.landingHandover(deps.clock.now()) },
          { issueId: issue, attempt: body.attempt },
        ),
      live: (session) => leadLive({ uow: deps.uow, live }, session),
      screen: (session) => sessionScreen({ ...deps, threadUow: input.threadUow }, session),
      changes: (session) => leadChanges({ ...deps, changes: gitChanges() }, session),
      requests,
    },
    story: (session, after) => stories.story(session, after),
    tick,
    type: (typing) => deps.terminals.type(typing),
    hears: (terminal) => deps.terminals.hears(terminal),
    remoteLine: (session) => collector.lineOf(session),
    stopKey: {
      find: (key: string) => deps.terminals.find(key),
      interrupt: (terminal: string) => deps.terminals.interrupt(terminal),
    },
    holdsDraft: (lead) => deps.terminals.holdsDraft(lead),
    answerStart: (lead) => deps.terminals.answerStart(lead),
    blockedUnstarted: (lead) => blockedUnstarted(deps, lead),
    endSession: (lead) => deps.terminals.quiesce(lead),
    backgroundEnded: (lead) => backgroundEnded(deps, lead),
    /** One pass over the transcript archive (retention, compression, finished projects), for the boot: the tick starts the later ones. */
    tidyArchive: () => deps.transcripts.tidy(),
    team: teamShifts({
      clock: input.clock,
      wakes: input.team.wakes,
      log: input.team.uses.log,
      terminals: deps.terminals,
      uow: input.team.uow,
      clearAboveTokens: input.team.clearAboveTokens,
      clearAboveTokensOf: input.team.clearAboveTokensOf,
      role: (name) => deps.roles.role(name),
      home: () => deps.repos.locate(SELF_REPO),
      folder: memberFolder(input.team.dataDir),
      account: input.capacity.freshAccount,
      token: (member) => memberToken(input.team.ownerToken, member),
      ...(input.team.packet ? { packet: input.team.packet } : {}),
    }),
    threads: threadSessions({
      clock: input.clock,
      uow: input.threadUow,
      desk: input.threadDesk,
      terminals: deps.terminals,
      role: (name) => deps.roles.role(name),
      locate: (repo) => deps.repos.locate(repo),
      account: input.capacity.nextAccount,
      hit: (account, at) => input.capacity.windows.hit(account, at),
      contextTokens: (path) => tails.contextTokens(path),
      token: (thread) => threadToken(input.team.ownerToken, thread),
      folder: draftFolder,
      charter: composeCharter,
      self: SELF_REPO,
      dataDir: input.team.dataDir,
      spoolReplayed: () => spoolReplayed,
      crowded: input.threadCrowded,
    }),
    listen: () => listenOnSocket(s.socket, hooks),
    closeLines: () => lines.stop(),
  }
}
