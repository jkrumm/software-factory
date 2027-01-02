import { join } from 'node:path'
import type { SQL } from 'bun'
import type { agwPort } from './adapters/agw/port.ts'
import { fileBlobStore } from './adapters/blobs/filesystem.ts'
import { filePictures } from './adapters/blobs/pictures.ts'
import { sweepShipPictures } from './app/quality-read.ts'
import { clearEndedThreadBuilds, sweepThreadFiles } from './app/thread-files.ts'
import { removeRebuildable } from './adapters/shell/thread-files.ts'
import { threadFileStore } from './adapters/blobs/thread-files.ts'
import { gitDeploys } from './adapters/git/deploys.ts'
import type { rootedRepos } from './adapters/git/repos.ts'
import { createFixCommitReader } from './adapters/hygiene/fix-commits.ts'
import { createHygieneChecker } from './adapters/hygiene/index.ts'
import type { LeadSettings } from './adapters/leads/settings.ts'
import { stallSwitch } from './adapters/loops/stall-switch.ts'
import { ledgerQuotaReader } from './adapters/planning/accounts-source.ts'
import { duSizer } from './adapters/planning/worktree-sizer.ts'
import { hostReader } from './adapters/planning/host.ts'
import { cpuCounters } from './adapters/planning/cpu.ts'
import { hostWatch } from './adapters/planning/host-watch.ts'
import { textRunner } from './adapters/planning/process.ts'
import { processTable, sharedCwds } from './adapters/planning/processes.ts'
import { processKiller, type reaperProcesses } from './adapters/planning/reaper-processes.ts'
import { hostSnapshot } from './adapters/planning/snapshot.ts'
import { prReview } from './adapters/reviews/pr.ts'
import {
  githubCiAttempt,
  githubCiJobs,
  githubCiLedger,
  githubCiPublished,
  githubCiLive,
  githubCiReds,
} from './adapters/selfwatch/github.ts'
import { hostMergeLine } from './adapters/selfwatch/merge-line.ts'
import { hostOverload } from './adapters/selfwatch/overload.ts'
import { askHumanPush, askHumanSync } from './adapters/shell/ask-human.ts'
import { errandPusher } from './app/errand-push.ts'
import type { githubCi } from './adapters/quality/ci.ts'
import type { GithubMeter } from './adapters/github/meter.ts'
import { gitMainCheckouts } from './adapters/quality/main-checkouts.ts'
import { MakeAndProbes } from './adapters/quality/proof.ts'
import type { loadEpoch } from './adapters/throughput-epoch.ts'
import { shippedOffers } from '@software-factory/accounts'
import { slotAimPass } from './app/capacity-aim.ts'
import { resetErrandsPass } from './app/reset-errands.ts'
import { tellCheckBroken } from './app/checkpoints.ts'
import { type MarksPassDeps, marksPass } from './app/marks-close.ts'
import { browserCrop } from './adapters/marks/crop.ts'
import { MARK_CROPS_LOOP, markCropsLoop } from './app/loops/mark-crops.ts'
import { activeAway } from './app/checkpoints-away.ts'
import { endRequest } from './app/checkpoints-errands.ts'
import type { CheckpointLoopDeps } from './app/checkpoints-loop.ts'
import type { checkpointUses } from './app/checkpoints-uses.ts'
import { resumeRulesOf } from './app/leads-api-errors.ts'
import { createBasaltSources } from './adapters/basalt/sources.ts'
import { loadPageTrialConfig } from './adapters/basalt/trial-config.ts'
import { BASALT_DRIFT_LOOP, basaltDriftLoop } from './app/loops/basalt-drift.ts'
import { gitGreen } from './adapters/git/green.ts'
import { githubBatch } from './adapters/github/batch.ts'
import { batchJudge } from './adapters/quality/batch-judge.ts'
import { readBatchRuling } from './read/batch-verdict.ts'
import { githubCause } from './adapters/github/cause.ts'
import { BATCH_LOOP, batchLoop } from './app/loops/batch.ts'
import { RELEASE_LOOP, releaseLoop } from './app/loops/release.ts'
import { detachedReleases, gitReleaseVersions } from './adapters/quality/release.ts'
import { CI_LEDGER_LOOP, ciLedgerLoop } from './app/loops/ci-ledger.ts'
import { gitPublicRefs } from './adapters/git/product-ref.ts'
import { PRODUCT_LIVE_LOOP, productLiveLoop } from './app/loops/product-live.ts'
import { WORTH_LOOP, worthLoop } from './app/loops/worth.ts'
import { DEFAULT_PRODUCTS_FILE } from './api/read-roadmap.ts'
import { readProductsFile } from './read/roadmap.ts'
import { readWorthFacts } from './read/worth-facts.ts'
import { ASKS_LOOP, asksLoop } from './app/loops/asks.ts'
import { PIN_LOOP, pinLoop } from './app/loops/pin.ts'
import type { PinReads } from './compose-pin.ts'
import { irisPinPort } from './adapters/iris/iris.ts'
import { irisPostPort } from './adapters/iris/posts.ts'
import { CHECKPOINTS_LOOP, LEADS_LOOP, PLANNING_LOOP, SEND_LOOP, WATCH_LOOP } from './app/loops/composed.ts'
import type { MainCheckoutLines } from './app/loops/checkout-lines.ts'
import { DESK_LOOP, deskLoop, dialogOwed } from './app/loops/desk.ts'
import { ERRANDS_LOOP, errandsLoop } from './app/loops/errands.ts'
import { FIX_CAUSES_LOOP, fixCausesLoop } from './app/loops/fix-causes.ts'
import { FRICTION_LOOP, frictionLoop, RETRO_SUBJECT } from './app/loops/friction.ts'
import { HOST_LOOP, freshHostMemory, hostLoop } from './app/loops/host.ts'
import { limitHours } from './app/limit-hours.ts'
import { limitNowLook } from './app/limit-now.ts'
import { nextCure } from './app/next-cure.ts'
import { recordWayTimes } from './app/way-time.ts'
import { HYGIENE_LOOP, hygieneLoop } from './app/loops/hygiene.ts'
import { REAPER_LOOP, reaperLoop } from './app/loops/reaper.ts'
import { REVIEWS_LOOP, reviewsLoop } from './app/loops/reviews.ts'
import {
  createLoopRunner,
  createSaid,
  type LoopDeclaration,
  type LoopRunner,
  type LoopSpec,
  type LoopWiring,
  loopSpec,
  passLoop,
} from './app/loops/runner.ts'
import { SCREEN_LOOP, screenLoop } from './app/loops/screen.ts'
import { SELFWATCH_LOOP, selfwatchLoop } from './app/loops/selfwatch.ts'
import { DEFAULT_STEWARD_RULES, type LoopSettings } from './app/loops/settings.ts'
import { SHIFTS_LOOP, shiftsLoop } from './app/loops/shifts.ts'
import { LETTER_LOOP, type LetterDeps, letterLoop } from './app/loops/letter.ts'
import { readCommentAsks } from './read/comment-asks.ts'
import { CONSOLE_REPO } from './app/quality-ship.ts'
import { restingIds } from './app/matters-later.ts'
import { readNight, readQueuePauses } from './read/letter.ts'
import { STEWARD_LOOP, stewardLoop } from './app/loops/steward.ts'
import { readThroughputFacts, returnWakePass, TEAM_LOOP, type TeamLoopDeps, teamLoop } from './app/loops/team.ts'
import { planText } from './adapters/planning/git-projects.ts'
import { TELEMETRY_REVIEW_LOOP, telemetryReviewLoop } from './app/loops/telemetry-review.ts'
import { THREADS_LOOP, threadsLoop } from './app/loops/threads.ts'
import { CHAT_POSTS_LOOP, chatPostsLoop } from './app/loops/chat-posts.ts'
import {
  THROUGHPUT_LOOP,
  projectBudgets as readProjectBudgets,
  filableProjects,
  filingProblem,
  ledgerRepos,
  type ThroughputDeps,
  throughputLoop,
  throughputReview,
} from './app/loops/throughput.ts'
import { TRIAGE_LOOP, triageLoop } from './app/loops/triage.ts'
import type { planningSettings } from './app/planning-settings.ts'
import type { SeatRoles } from './app/seat.ts'
import { hostRule } from './app/planning-settings.ts'
import type { projectFileProjects } from './app/quality-projects.ts'
import { isTogether, togetherReads } from './app/plan-together.ts'
import { alertStatesOf } from './app/quality-alerts.ts'
import { checkWatches, DEFAULT_TIMING } from './app/quality-watch.ts'
import type { loadCheckpointSettings } from './checkpoint-settings.ts'
import type { composeIntake } from './compose-intake.ts'
import { factoryCli } from './factory-cli.ts'
import type { composeLeads } from './compose-leads.ts'
import type { composePlanning } from './compose-planning.ts'
import type { LentTrees } from './kernel/lent-trees.ts'
import type { ServerUow } from './compose-store.ts'
import { type ReadHealthLine, type ReadOverview, THRESHOLDS } from '@software-factory/contract'
import { ERRAND_REPEAT_DAYS } from './domains/improve/errand-repeats.ts'
import { FRICTION_WINDOW_DAYS } from './domains/improve/friction.ts'
import { confirmedHeartbeat, DEFAULT_PROCESS_CAP } from './domains/improve/selfwatch.ts'
import type { HungPass } from './domains/improve/selfwatch-model.ts'
import type { Clock } from './kernel/clock.ts'
import type { IdSource } from './kernel/ids.ts'
import { pause } from './kernel/pass-stop.ts'
import { err, ok, type PortError, portError, type Result } from './kernel/result.ts'
import type { MemberName } from './kernel/events.ts'
import { WORKFLOWS } from './kernel/workflows.ts'
import { alreadyOwned } from './read/lines.ts'
import { readHandedBack } from './read/errand-handed-back.ts'
import { readReachedErrands } from './read/errand-repeats.ts'
import type { QueueReasons } from './read/flow.ts'
import { countYours } from './read/needs.ts'
import { readStaleWaits } from './read/stale-waits.ts'
import { readLastReadyAt, readLookFacts } from './read/team-wake-facts.ts'
import { readFriction, readFrictionRefusalNewest } from './read/friction.ts'
import { readJudgments } from './read/judgments.ts'
import { kpisOfWindow } from './read/kpis.ts'
import { readFrictionEvidence } from './read/friction-evidence.ts'
import { postgresOpenIssues } from './read/open-issues.ts'
import { readClosedSince, readLastFiled, readRetroOutcomes } from './read/retro-outcomes.ts'
import { readBudgetFacts, readIssueFates, readWindowFacts } from './read/throughput-loop.ts'
import type { Settings } from './settings.ts'
import type { createDoctorReader } from './adapters/doctor/index.ts'
import type { leadCheckoutOf } from './app/quality-checkout.ts'

/** What the loops are composed from: the server's stores, ports and settings, built once in `main.ts`. */
export interface LoopContext {
  /** what the plans and clocks of the chats say (`app/thread-wakes.ts`) */
  threadWake: () => Promise<Result<unknown, PortError>>
  /** the team: the members to run (`FACTORY_TEAM`, none by default) and what their wake check needs */
  team: {
    members: readonly MemberName[]
    wakesPerDay: number
    checkBudget: (member: MemberName) => Promise<unknown>
    queueReasons: () => Promise<QueueReasons | null>
  }
  /** what the daily letter reads besides the record: the Pulse's headline line and the plans */
  letter: Pick<LetterDeps, 'headline' | 'notifier' | 'plans' | 'hostLines'>
  /** the figures a retro finding names, read again (`readRetro`): built only when a closed retro finding is due */
  retroFigures: Parameters<typeof frictionLoop>[1]['retroFigures']
  sql: SQL
  /** the role table: the plan steward seats an Issue as the owner's seat verb does */
  roles: SeatRoles
  uow: ServerUow
  clock: Clock
  /** the runner's own clock: the passes' last times are recorded on it */
  runnerClock: Clock
  ids: IdSource
  settings: Settings
  loopSettings: LoopSettings
  leadSettings: LeadSettings
  planningEnv: ReturnType<typeof planningSettings>
  agw: ReturnType<typeof agwPort>
  planning: ReturnType<typeof composePlanning>
  /** the one registry of lent checkouts, shared with the slot verbs */
  trees: LentTrees
  leads: Awaited<ReturnType<typeof composeLeads>>
  intake: Awaited<ReturnType<typeof composeIntake>>
  github: { token: string | null; apiUrl: string }
  /** what the server's GitHub requests cost the shared budget, and when its polls wait */
  githubMeter: GithubMeter
  checkpoints: ReturnType<typeof checkpointUses>
  /** what the checkpoints pass does with the owner's marks: the same uses the marks listener sends through */
  marks: MarksPassDeps['send']
  checkpointDeps: CheckpointLoopDeps
  checkpointSettings: ReturnType<typeof loadCheckpointSettings>
  repos: ReturnType<typeof rootedRepos>
  projects: ReturnType<typeof projectFileProjects>
  checkout: ReturnType<typeof leadCheckoutOf>
  ci: ReturnType<typeof githubCi>
  /** aborted when the server drains: a pass in flight stops what it can */
  draining: AbortSignal
  epoch: ReturnType<typeof loadEpoch>
  doctor: ReturnType<typeof createDoctorReader>
  mainCheckoutLines: MainCheckoutLines
  dataDir: string
  /** the pass the watchdog ended the last process over: self-watch files it */
  hungPass: HungPass | null
  startedAt: Date
  reaperProcesses: ReturnType<typeof reaperProcesses>
  /** the lines of `factory read health`, account lines aside: self-watch files work from the ones that stand */
  healthLines: () => Promise<ReadHealthLine[]>
  /** `read overview`, the pin's board reads: built after the runner (main.ts), called only once the runner starts */
  overview: (surface: { redact: boolean }) => Promise<ReadOverview>
  /** `read needs`, `runway` and `plan-roadmap`, redacted: the rest of what the pin reads (`compose-pin.ts`) */
  pinReads: PinReads
  /** the heartbeat `GET /health` answers, read when the self-watch pass asks (the health read is built after the runner) */
  heartbeat: Parameters<typeof confirmedHeartbeat>[0]
}

/** The one repo the self-watch loop watches: the factory itself. */
const SELFWATCH_REPO = 'software-factory'

/**
 * Every recurring job of the server is one named loop on the runner, each with its interval (`FACTORY_TICK_MS` the default),
 * its trigger and its single-flight pass. A loop module (`app/loops/*.ts`) owns the spec, this wires its ports. Intake's
 * pollers, the uptime and OTel pushes and the health probe keep their own schedules: they have no place in `loop list`, and
 * a loop would record their last pass and start them at another time after a restart (the pushes start 1 s and 15 s after boot).
 */
export function composeLoops(ctx: LoopContext) {
  const { uow, sql, loopSettings, leadSettings, planningEnv, planning, leads, intake, checkpoints, checkpointDeps } =
    ctx
  const { repos, projects, checkout, ci, settings } = ctx
  const mergeLine = hostMergeLine({
    dir: planningEnv.deployLockDir,
    lsofBin: planningEnv.lsofBin,
    psBin: planningEnv.psBin,
  })
  const writes = { uow, clock: ctx.clock, ids: ctx.ids, standings: mergeLine }
  const quotaAtReset = ledgerQuotaReader()
  const said = createSaid()
  const wiring = (loop: LoopDeclaration): LoopWiring => ({
    intervalMs: loopSettings.intervalMs[loop.name],
    said,
  })
  const changedBy = (loop: LoopDeclaration) => () => runner.changed(loop.name)
  const file: Parameters<typeof frictionLoop>[1]['file'] = (body, finding) => intake.api.file(body, 'agent', finding)
  const github = { token: ctx.github.token, apiUrl: ctx.github.apiUrl }
  const locate = (repo: string) => repos.locate(repo)
  /** what the full runs say of a landed commit: the Watch's `ci` check, and the wait for a plan's one run */
  const fullRuns = batchJudge({
    forge: githubBatch({ locate, ...github, fetch: ctx.githubMeter.fetchFor('batch') }),
    ruling: (slug, sha) => readBatchRuling(sql, slug, sha),
  })
  const projectBudgets = () => readProjectBudgets(uow)
  const hygieneChecker = createHygieneChecker({
    repos,
    trees: ctx.trees,
    workDir: ctx.dataDir,
    workGhConfigDir: loopSettings.ghConfigDirWork,
    repoRoots: leadSettings.repoRoots,
    hostServices: join(leadSettings.home, 'SourceRoot', 'dotfiles', 'config', 'mini', 'services.yaml'),
  })
  const throughputDeps: ThroughputDeps = {
    ...writes,
    tenants: { project: planningEnv.tenantProject, budgetMib: planningEnv.tenantBudgetMib },
    epoch: ctx.epoch,
    projects: async () => filableProjects(await projectBudgets()),
    facts: (window, options) => readWindowFacts(sql, { ...window, ...options, epoch: ctx.epoch }),
    fates: (ids) => readIssueFates(sql, ids),
    file,
    review: {
      agw: ctx.agw,
      checker: hygieneChecker,
      factory: SELFWATCH_REPO,
      deploys: gitDeploys({
        locate: () => repos.locate(SELFWATCH_REPO),
        ref: settings.version,
        timeoutMs: planningEnv.gitTimeoutMs,
      }),
      retryMs: WORKFLOWS.throughputReview.retry.backoffMs,
    },
  }
  const passOf = async (run: () => Promise<{ ok: boolean; error?: unknown }>, what: string) => {
    const result = await run()
    return result.ok ? ok(`${what} ran`) : err(portError('refused', JSON.stringify(result.error)))
  }
  const ciLive = githubCiLive({ locate, ...github, fetch: ctx.githubMeter.fetchFor('ci-live') })
  const resumeRules = resumeRulesOf({
    delaysMs: leadSettings.resumeDelaysMs,
    staggerMs: leadSettings.resumeStaggerMs,
  })
  const slots = () => uow.run(async ({ capacity }) => ok(await capacity.slots()))

  // The host loop's readers: one metered runner for every helper, so the CPU they take is the collector's cost, stored each minute.
  const hostRunner = textRunner(5_000)
  const { lsofBin, psBin } = planningEnv
  // Its own reader: the swapout rate of a minute sample counts from the last sample, not from an admission's reading
  // (no `minRateWindowMs`: a baseline older than the last sample would overlap the sample before it in the 5-minute sum).
  const hostSamples = hostWatch({
    host: hostReader({ sysctlBin: planningEnv.sysctlBin, minSampleMs: 0 }),
    sysctlBin: planningEnv.sysctlBin,
    psBin,
    topBin: planningEnv.topBin,
    vmStatBin: planningEnv.vmStatBin,
    cacheMs: planningEnv.psCacheMs,
    runner: hostRunner,
  })
  const hostCwds = sharedCwds({ runner: hostRunner, lsofBin })

  const push = askHumanPush({ bin: loopSettings.askHumanBin, home: leadSettings.home, host: loopSettings.askHumanHost })
  // one dialog per Errand: the desk pass and his Run share what is open
  const dialogs = new Set<string>()
  const pushErrand = errandPusher({ checkpoints: checkpointDeps, desk: uow, push, dialogs })

  const desk = deskLoop(wiring(DESK_LOOP), {
    checkpoints: checkpointDeps,
    desk: uow,
    push,
    dialogs,
    sync: askHumanSync({ host: loopSettings.askHumanHost }),
  })

  const specs: LoopSpec[] = [
    passLoop(wiring(LEADS_LOOP), {
      loop: LEADS_LOOP,
      pass: () => leads.tick(ctx.draining),
      active: (t) => t.replayed > 0 || t.lost > 0 || t.outbox.ran > 0,
      summary: (t) =>
        `spool ${t.replayed} lines, ${t.lost} lead(s) lost, outbox ${JSON.stringify(t.outbox)}, api errors ${JSON.stringify(t.apiErrors)}`,
    }),
    passLoop(wiring(PLANNING_LOOP), {
      loop: PLANNING_LOOP,
      pass: async () => ok(await planning.pass()),
      problems: (problems) => problems,
      summary: (problems) =>
        problems.length ? `${problems.length} problem(s): ${problems.slice(0, 3).join(' | ')}` : 'planned and admitted',
    }),
    // The Watch's checks run on a loop of their own, so a `make verify` of minutes never holds the leads' tick.
    passLoop(wiring(WATCH_LOOP), {
      loop: WATCH_LOOP,
      active: (w) => w.checked > 0,
      pass: () =>
        checkWatches({
          ...writes,
          projects,
          checkout,
          repos,
          proof: new MakeAndProbes({
            ci,
            batches: fullRuns,
          }),
          deploys: mergeLine,
          timing: { ...DEFAULT_TIMING, retryMs: settings.quality.retryMs, recheckMs: settings.quality.recheckMs },
          checksFrom: new Date(ctx.startedAt.getTime() + settings.quality.graceMs),
          signal: ctx.draining,
          together: (issueId) => isTogether(uow, issueId),
          alerts: (issueId) => alertStatesOf(uow, issueId, (repo) => ctx.intake.unreadChecks(repo)),
        }),
      summary: (w) => `checked ${w.checked}, passed ${w.passed}, regressed ${w.regressed}`,
    }),
    loopSpec(wiring(CHECKPOINTS_LOOP), CHECKPOINTS_LOOP, async () => {
      const looked = await passOf(() => checkpoints.look(), 'the checkpoints pass')
      await marksPass({ uow, clock: ctx.clock, send: ctx.marks })
      const resets = await resetErrandsPass({
        clock: ctx.clock,
        offers: () => shippedOffers().list,
        accounts: () => planning.capacity.accounts(),
        uses: checkpoints,
      })
      // an incident's command this pass let through opens its dialog now; no other command opens one by itself
      // a resting one is pushed by no desk pass, so it makes none due
      const open = await checkpointDeps.uow.run(async ({ errands: store, later }) => {
        const now = ctx.clock.now()
        const resting = await restingIds({ later, errands: store }, now)
        return ok((await store.openErrands(500)).filter((errand) => !resting.has(errand.id)))
      })
      if (open.ok && (await dialogOwed(checkpointDeps, open.value, ctx.clock.now()))) deskOnReturn()
      return resets.ok ? looked : err(resets.error)
    }),
    passLoop(wiring(SEND_LOOP), {
      loop: SEND_LOOP,
      pass: async () => {
        const sent = await checkpoints.send()
        return sent.ok ? ok(sent.value) : err(portError('refused', JSON.stringify(sent.error)))
      },
      // a page that failed (Iris silent, ntfy down) is said once while it stands, with its reason
      problems: (sent) => sent.failed.map((page) => `${page.key}: ${page.error}`),
      summary: (sent) => `${sent.sent.length} sent, ${sent.failed.length} failed`,
    }),
    pinLoop(wiring(PIN_LOOP), {
      clock: ctx.clock,
      overview: ctx.overview,
      ...ctx.pinReads,
      pins: ctx.checkpointSettings.iris ? irisPinPort(ctx.checkpointSettings.iris) : null,
    }),
    asksLoop(wiring(ASKS_LOOP), async () => {
      const asked = await checkpoints.asks()
      return asked.ok ? ok(asked.value) : err(portError('refused', JSON.stringify(asked.error)))
    }),
    stewardLoop(wiring(STEWARD_LOOP), {
      ...writes,
      agw: ctx.agw,
      seats: planning.leads.seats,
      windows: planning.leads.windows,
      checkpoints: {
        ...writes,
        blobs: fileBlobStore(ctx.checkpointSettings.blobDir),
        consoleUrl: ctx.checkpointSettings.line.consoleUrl,
        checks: checkpointDeps.checks,
      },
      planning: writes,
      file,
      claimQueued: planning.claimQueued,
      claimStalled: planning.claimStalled,
      quietParked: async (issue) => (await planning.leads.claims.quiet?.(issue)) === true,
      claimStallMs: loopSettings.claimStallMs,
      claimSeenFree: new Map(),
      slots,
      ciLive,
      mergeLine,
      holdsDraft: (lead) => leads.holdsDraft(lead),
      backgroundEnded: (lead) => leads.backgroundEnded(lead),
      answerStart: (lead) => leads.answerStart(lead),
      blockedUnstarted: (lead) => leads.blockedUnstarted(lead),
      endSession: (lead) => leads.endSession(lead),
      rules: {
        ...DEFAULT_STEWARD_RULES,
        minStallMs: loopSettings.minStallMs,
        idleLeadMs: loopSettings.idleLeadMs,
        idleBackgroundMs: loopSettings.idleBackgroundMs,
      },
      retryMs: loopSettings.retryMs,
      settleTimeoutMs: loopSettings.settleTimeoutMs,
      blockedChecks: loopSettings.blockedChecks,
      checkouts: gitMainCheckouts(repos, ctx.clock, { keepMs: loopSettings.checkoutKeepMs }),
      findings: ctx.mainCheckoutLines,
      resume: resumeRules,
      changed: changedBy(STEWARD_LOOP),
    }),
    triageLoop(wiring(TRIAGE_LOOP), {
      ...writes,
      agw: ctx.agw,
      planning: writes,
      retryMs: loopSettings.triageRetryMs,
      changed: changedBy(TRIAGE_LOOP),
    }),
    frictionLoop(wiring(FRICTION_LOOP), {
      ...writes,
      friction: (now) => readFriction(sql, { now, days: FRICTION_WINDOW_DAYS, epoch: ctx.epoch }),
      refusalsNewest: (now) => readFrictionRefusalNewest(sql, { now, days: FRICTION_WINDOW_DAYS, epoch: ctx.epoch }),
      // the KPIs over the pass's window, judged against their targets; the accounts' reset ledger gives the quota figure beside queue_wait_p90
      kpis: (window) => kpisOfWindow(sql, window, { now: window.to, quotaAtReset }),
      judgments: (now) => readJudgments(sql, { now, days: THRESHOLDS.judges.windowDays, epoch: ctx.epoch }),
      errands: (now) => readReachedErrands(sql, { now, days: ERRAND_REPEAT_DAYS }),
      evidence: (now, keys) => readFrictionEvidence(sql, { now, days: FRICTION_WINDOW_DAYS, epoch: ctx.epoch }, keys),
      closedSince: (since, now) => readClosedSince(sql, { since, now }),
      retroFiledAt: () => readLastFiled(sql, RETRO_SUBJECT),
      retroOutcomes: (now, days) => readRetroOutcomes(sql, { now, days }),
      retroFigures: ctx.retroFigures,
      file,
    }),
    hygieneLoop(wiring(HYGIENE_LOOP), {
      ...writes,
      checker: hygieneChecker,
      doctor: ctx.doctor,
      agw: ctx.agw,
      file,
      everyMs: loopSettings.hygieneEveryMs,
      dailyMs: loopSettings.hygieneDailyMs,
      fixes: true,
      retryMs: loopSettings.hygieneRetryMs,
      repos: null,
    }),
    selfwatchLoop(wiring(SELFWATCH_LOOP), {
      ...writes,
      repo: SELFWATCH_REPO,
      graceMs: loopSettings.selfwatchGraceMs,
      resume: resumeRules,
      processCap: DEFAULT_PROCESS_CAP,
      memoryCeilings: planningEnv.memoryCeilings,
      serverPid: process.pid,
      cores: planningEnv.cores,
      overload: hostOverload({ dataDir: ctx.dataDir }),
      budgets: async (now) => readBudgetFacts(sql, { now, budgets: await projectBudgets(), epoch: ctx.epoch }),
      hungPass: ctx.hungPass,
      hostProject: planningEnv.tenantProject,
      heartbeat: () => confirmedHeartbeat(ctx.heartbeat, pause),
      health: async () => ({
        lines: (await ctx.healthLines()).filter((line) => !alreadyOwned(line)),
        loops: runner.view(),
        cleanCheckouts: ctx.mainCheckoutLines.clean(),
      }),
      doctor: ctx.doctor,
      file,
    }),
    ciLedgerLoop(wiring(CI_LEDGER_LOOP), {
      ...writes,
      projects: async () => ledgerRepos(await projectBudgets()),
      always: [SELFWATCH_REPO],
      refused: new Map<string, number>(),
      ledger: githubCiLedger({ locate, ...github, fetch: ctx.githubMeter.fetchFor('ci-ledger') }),
      attempt: githubCiAttempt({ locate, ...github, fetch: ctx.githubMeter.fetchFor('ci-ledger') }),
      jobs: githubCiJobs({ locate, ...github, fetch: ctx.githubMeter.fetchFor('ci-ledger') }),
      reds: githubCiReds({ locate, ...github, fetch: ctx.githubMeter.fetchFor('ci-ledger') }),
      published: githubCiPublished({ locate, ...github, fetch: ctx.githubMeter.fetchFor('ci-ledger') }),
      low: () => ctx.githubMeter.low(),
    }),
    batchLoop(wiring(BATCH_LOOP), {
      uow,
      clock: ctx.clock,
      cause: {
        uow,
        clock: ctx.clock,
        cause: githubCause({ locate, ...github, fetch: ctx.githubMeter.fetchFor('batch') }),
        file: async (body, finding) => {
          const filed = await file(body, finding)
          return filed.ok ? filed : err(portError('refused', `intake: ${filed.error.kind}`))
        },
        note: (cause) => intake.noteCause(cause),
        takeBack: (ask) => intake.noteTakeBack(ask),
      },
      forge: githubBatch({ locate, ...github, fetch: ctx.githubMeter.fetchFor('batch') }),
      low: () => ctx.githubMeter.low(),
      inert: new Map<string, boolean>(),
      green: gitGreen({ locate }),
      greenAt: new Map<string, string>(),
      together: togetherReads(uow),
    }),
    releaseLoop(wiring(RELEASE_LOOP), {
      uow,
      clock: ctx.clock,
      ids: ctx.ids,
      locate,
      projects,
      together: { plans: togetherReads(uow), judge: fullRuns },
      versions: gitReleaseVersions({ proof: new MakeAndProbes() }),
      runner: detachedReleases({
        dir: join(ctx.dataDir, 'releases'),
        ...factoryCli(leadSettings.home),
        lockDir: planningEnv.deployLockDir,
      }),
      file: async (body, finding) => {
        const filed = await file(body, finding)
        return filed.ok ? filed : err(portError('refused', `intake: ${filed.error.kind}`))
      },
    }),
    throughputLoop(wiring(THROUGHPUT_LOOP), throughputDeps),
    basaltDriftLoop(wiring(BASALT_DRIFT_LOOP), {
      uow,
      clock: ctx.clock,
      wakesPerDay: ctx.team.wakesPerDay,
      sources: createBasaltSources({ repos }),
      filing: { ...writes, locate, roles: ctx.roles, blobs: fileBlobStore(ctx.checkpointSettings.blobDir) },
      trialConfig: () => loadPageTrialConfig(),
    }),
    productLiveLoop(wiring(PRODUCT_LIVE_LOOP), {
      uow,
      clock: ctx.clock,
      refs: gitPublicRefs(repos, { timeoutMs: planningEnv.gitTimeoutMs }),
    }),
    worthLoop(wiring(WORTH_LOOP), {
      uow,
      clock: ctx.clock,
      read: async (now, days) =>
        readWorthFacts(sql, { now, days, productsFile: await readProductsFile(DEFAULT_PRODUCTS_FILE) }),
    }),
    telemetryReviewLoop(wiring(TELEMETRY_REVIEW_LOOP), {
      ...writes,
      agw: ctx.agw,
      checker: hygieneChecker,
      projects: async () => (await projectBudgets()).map((b) => ({ project: b.project, repo: b.repo })),
      planText: planText({ timeoutMs: planningEnv.gitTimeoutMs, storeDir: join(ctx.dataDir, 'plan-store') }),
      file,
      retryMs: WORKFLOWS.telemetryReview.retry.backoffMs,
    }),
    screenLoop(wiring(SCREEN_LOOP), {
      ...writes,
      agw: ctx.agw,
      openIssues: postgresOpenIssues(sql),
      projects: planning.signals,
      promote: intake.api.promote,
      dismiss: intake.api.turnAway,
      join: intake.api.join,
    }),
    fixCausesLoop(wiring(FIX_CAUSES_LOOP), {
      ...writes,
      reader: createFixCommitReader({ repos }),
      repos: null,
    }),
    hostLoop(
      wiring(HOST_LOOP),
      {
        ...writes,
        sampler: hostSamples,
        github: () => ctx.githubMeter.sample(),
        processes: processTable({
          rows: () => hostSamples.rows(),
          footprints: () => hostSamples.footprints(),
          lsofBin,
          cwds: hostCwds,
        }),
        snapshot: hostSnapshot({
          top: () => hostSamples.topSnapshot(),
          cwds: hostCwds,
          runner: hostRunner,
          psBin,
          launchctlBin: planningEnv.launchctlBin,
          lsofBin,
          sysctlBin: planningEnv.sysctlBin,
          vmVolume: planningEnv.vmVolume,
          cpu: cpuCounters(),
          selfPid: process.pid,
        }),
        memory: freshHostMemory(),
        pictures: {
          sweep: async (now) => {
            const ships = await sweepShipPictures({ uow, pictures: filePictures(join(ctx.dataDir, 'ships')) }, now)
            if (!ships.ok) return ships
            const chats = await sweepThreadFiles({ uow, files: threadFileStore(ctx.dataDir).files }, now)
            if (!chats.ok) return chats
            const builds = await clearEndedThreadBuilds(
              { uow, clear: (thread) => removeRebuildable(join(ctx.dataDir, 'threads', String(thread))) },
              now,
            )
            // the pass's line counts pictures, so the cleared directories are not added to it
            return builds.ok ? ok(ships.value + chats.value) : builds
          },
          sweptAt: { current: null },
        },
        // What each attempt's worktree takes on disk, measured by this loop; the times it was last measured live here between passes.
        sizer: { reader: duSizer(), measuredAt: new Map<string, number>() },
        self: { pid: process.pid, dirs: [process.cwd()] },
        judgeHours: () => limitHours({ uow, sql, clock: ctx.clock, ciCapJobs: planningEnv.ciCapJobs }).judgeDue(),
        limitNow: () => limitNowLook({ uow, sql, clock: ctx.clock, mergeLines: mergeLine }),
        nextCure: () => nextCure({ ...writes, sql, freeButForCapacity: planning.freeButForCapacity }),
        recordWayTimes: () => recordWayTimes({ uow, sql, clock: ctx.clock }),
        facts: planning.capacityFacts,
        stepHosts: planning.stepHostSamples,
      },
      () =>
        slotAimPass({
          ...writes,
          slots: planningEnv.slots,
          loadCeiling: hostRule(planningEnv).loadCeiling,
          swapoutCeilingMb: planningEnv.memoryCeilings.swapoutMbPer300s,
          leadWaiters: async () => {
            const view = await planning.capacity.queue()
            // the woken leads waiting for a place wait for the aim as the queued ones do
            return view.ok ? view.value.queue.filter((e) => e.reason?.kind === 'aim').length + view.value.woken : null
          },
        }),
    ),
    errandsLoop(wiring(ERRANDS_LOOP), {
      ...writes,
      checks: checkpointDeps.checks,
      agw: ctx.agw,
      // a request an Issue joined ends for that Issue too
      end: async (errand, how) => {
        const ended = await endRequest(checkpointDeps, errand.id, how)
        return ended.ok && ended.value
      },
      broken: async (errand, line) => {
        await tellCheckBroken(checkpointDeps, errand, line)
      },
    }),
    reviewsLoop(wiring(REVIEWS_LOOP), {
      ...writes,
      port: prReview({ workGhConfigDir: loopSettings.ghConfigDirWork }),
    }),
    desk.spec,
    reaperLoop(wiring(REAPER_LOOP), {
      ...writes,
      processes: ctx.reaperProcesses,
      killer: processKiller({ psBin }),
      graceMs: loopSettings.reaperGraceMs,
      protect: [1, process.pid],
    }),
    markCropsLoop(wiring(MARK_CROPS_LOOP), {
      uow,
      camera: browserCrop({ dataDir: ctx.dataDir }),
      dir: join(ctx.dataDir, 'marks'),
      signal: ctx.draining,
    }),
    ...teamSpecs(),
    // runs with `FACTORY_THREADS` empty too: the agent of a chat that went off is still closed
    threadsLoop(wiring(THREADS_LOOP), { wake: ctx.threadWake, pass: () => leads.threads.pass() }),
    chatPostsLoop(wiring(CHAT_POSTS_LOOP), {
      uow,
      clock: ctx.clock,
      iris: ctx.checkpointSettings.iris ? irisPostPort(ctx.checkpointSettings.iris) : null,
      consoleUrl: ctx.checkpointSettings.line.consoleUrl,
    }),
    letterLoop(wiring(LETTER_LOOP), {
      uow,
      clock: ctx.clock,
      notifier: ctx.letter.notifier,
      link: ctx.checkpointSettings.line.consoleUrl,
      headline: ctx.letter.headline,
      plans: ctx.letter.plans,
      hostLines: ctx.letter.hostLines,
      queuePauses: (now) => readQueuePauses(sql, now),
      night: (now) => readNight(sql, now),
      // a document he put off is not named until it is back
      commentAsks: async () => {
        const resting = await uow.run(async ({ errands, later }) =>
          ok(await restingIds({ errands, later }, ctx.clock.now())),
        )
        if (!resting.ok) throw new Error(`the matters he put off could not be read: ${resting.error.detail}`)
        return (await readCommentAsks(sql)).filter((ask) => !resting.value.has(ask.artifact))
      },
      // while he is away the page queue sends the away letter instead
      awayActive: async () => (await activeAway(checkpointDeps)) !== null,
    }),
  ]

  // a function: `teamSpecs` is called above, before a `const` here would exist
  function teamWakeDeps(): TeamLoopDeps {
    return {
      members: ctx.team.members,
      uow,
      clock: ctx.clock,
      standings: mergeLine,
      wakesPerDay: ctx.team.wakesPerDay,
      checkBudget: ctx.team.checkBudget,
      errands: (now) => readReachedErrands(sql, { now, days: ERRAND_REPEAT_DAYS }),
      handedBack: (now) => readHandedBack(sql, now),
      lastReadyAt: (now) => readLastReadyAt(sql, now),
      staleWaits: async (now) =>
        (await readStaleWaits(sql, { now, queue: await ctx.team.queueReasons(), redact: false })).entries,
      openMatters: () => countYours(sql, ctx.clock.now()),
      throughputFacts: (now) => readThroughputFacts(sql, now, { repo: CONSOLE_REPO, dataDir: ctx.dataDir }),
      lookFacts: (now) => readLookFacts(sql, now),
    }
  }

  // The team is off until `FACTORY_TEAM` names a member: no loop, so no wake and no tab. The wake check covers the Queue
  // and the Throughput Manager.
  function teamSpecs(): LoopSpec[] {
    const { members } = ctx.team
    if (members.length === 0) return []
    const shifts = shiftsLoop(wiring(SHIFTS_LOOP), { members, pass: (member) => leads.team.pass(member) })
    if (!members.includes('queue-manager') && !members.includes('throughput-manager')) return [shifts]
    const wakeCheck = teamLoop(wiring(TEAM_LOOP), teamWakeDeps())
    return [wakeCheck, shifts]
  }

  const runner: LoopRunner = createLoopRunner({
    loops: specs,
    clock: ctx.runnerClock,
    stall: stallSwitch(ctx.dataDir),
    draining: ctx.draining,
    passes: {
      load: async () => {
        const passes = await uow.run(async ({ loops }) => ok(await loops.passes()))
        if (!passes.ok) throw new Error(`${passes.error.kind}: ${passes.error.detail}`)
        return passes.value
      },
      record: async (name, at, worked) => {
        const recorded = await uow.run(async ({ loops }) => ok(await loops.recordPass(name, at, worked)))
        if (!recorded.ok) throw new Error(`${recorded.error.kind}: ${recorded.error.detail}`)
      },
    },
  })
  const deskRunning = () => runner.view().some((loop) => loop.name === DESK_LOOP.name && loop.running)
  /** a desk pass in flight is not started again: the dialogs it pushes are the ones he gets */
  const pushDesk = (): { started: boolean } => {
    if (deskRunning()) return { started: false }
    desk.force()
    void runner.runNow(DESK_LOOP.name)
    return { started: true }
  }
  const deskOnReturn = () => {
    if (!deskRunning()) void runner.runNow(DESK_LOOP.name)
  }
  /**
   * After a start, the one place a rollout shows: a deploy that changed the lead brief, a program or a hook restarts the server, and
   * the review asks once for the newest such commit. Not a loop of its own: the call is claimed under that commit, so a start
   * with nothing new asks nothing.
   */
  const reviewRollout = async (): Promise<void> => {
    if (loopSettings.intervalMs.throughput <= 0) return
    try {
      const rolled = await throughputReview(throughputDeps, 'rollout')
      const problems = rolled.ok
        ? [...rolled.value.notes, ...rolled.value.failed.map(filingProblem)]
        : [`${rolled.error.kind}: ${rolled.error.detail}`]
      said('throughput-rollout', problems)
    } catch (error) {
      said('throughput-rollout', [error instanceof Error ? error.message : String(error)])
    }
  }
  const teamOnReturn = () => {
    if (!ctx.team.members.includes('queue-manager')) return
    void returnWakePass(teamWakeDeps()).then(
      (woke) => said('team-return', woke.ok ? [] : [woke.error.detail]),
      (error: unknown) => said('team-return', [error instanceof Error ? error.message : String(error)]),
    )
  }
  return { runner, pushDesk, pushErrand, deskOnReturn, teamOnReturn, hostTop: () => hostSamples.top(), reviewRollout }
}
