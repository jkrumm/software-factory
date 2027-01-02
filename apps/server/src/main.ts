import { postgresCapacityStore } from './adapters/postgres/capacity-store.ts'
import { readBatchRuling, readBatchVerdict } from './read/batch-verdict.ts'
import { connect } from './adapters/postgres/connection.ts'
import { agwAmend } from './adapters/agw/amend.ts'
import { clearStallSwitches } from './adapters/loops/stall-switch.ts'
import { leaveWatchdogExit, takeWatchdogExit } from './adapters/loops/watchdog-exit.ts'
import { agwPort } from './adapters/agw/port.ts'
import { gitRepoWeb } from './adapters/git/repo-web.ts'
import { gitAgentsHead } from './adapters/git/agents-head.ts'
import { gitProjectSource } from './adapters/planning/git-projects.ts'
import { directoryThere } from './adapters/git/directory-there.ts'
import { claudeCode } from './adapters/programs/claude-code.ts'
import { leadPrograms } from './adapters/programs/programs.ts'
import { fileTranscriptTails } from './adapters/leads/transcripts.ts'
import { readSpend } from './adapters/leads/spend.ts'
import { awayCappedAgw } from './app/away-cap.ts'
import { casedAgw } from './app/case-agw.ts'
import { roadmapPlans } from './app/roadmap-plans.ts'
import { readSessionFacts } from './read/artifact-writers.ts'
import { readChatQuestions } from './read/questions.ts'
import { isWorkRepo, loadOpenProjects } from './read/work.ts'
import { shipMember } from './app/quality-member.ts'
import { readCaseFile } from './read/case-file.ts'
import { readSeatCost, seatCostLine } from './read/seat-cost.ts'
import { askQueueDir, queuedAsksIn } from './adapters/checkpoints/queued-asks.ts'
import { shellCheckRunner } from './adapters/shell/check-runner.ts'
import { macbookCheckRunner } from './adapters/shell/macbook-check-runner.ts'
import { fileBlobStore } from './adapters/blobs/filesystem.ts'
import { filePictureCopies } from './adapters/blobs/picture-copies.ts'
import { irisPort } from './adapters/iris/iris.ts'
import { makeNotifier } from './adapters/ntfy/ntfy.ts'
import { DEFAULT_PRODUCTS_FILE } from './api/read-roadmap.ts'
import { letterHeadline } from './read/headline.ts'
import { readPulseModel } from './read/pulse-headline.ts'
import { letterCredit, loginEnds, readLetterIncidents, readLetterShipped } from './read/away-letter.ts'
import { readQueuePauses } from './read/letter.ts'
import { letterPlansOf } from './app/loops/letter.ts'
import { slateOf } from './app/planning-slate.ts'
import { readArtifactPlans } from './read/artifact-plans.ts'
import { readPlanRoadmap } from './read/plan-roadmap.ts'
import { readProjectGroups } from './read/project-groups.ts'
import { loadProjects } from './read/project-page.ts'
import { productsOf } from './read/products.ts'
import { readProductsFile } from './read/roadmap.ts'
import { readDocumentProducts } from './read/library.ts'
import { readNeeds } from './read/needs.ts'
import { laterMatters } from './read/yours.ts'
import { awayDrains, readAwayLetter } from './app/away-letter.ts'
import { shippedOffers } from '@software-factory/accounts'
import { ledgerQuotaReader, ledgerReader } from './adapters/planning/accounts-source.ts'
import { askHumanVerbs } from './adapters/shell/ask-human.ts'
import { issueRowsLine, passIssueRows } from './adapters/postgres/issue-rows.ts'
import { aheadLine, loadMigrations, migrate } from './adapters/postgres/migrate.ts'
import { acquireProcessLock, type ProcessLock } from './adapters/postgres/process-lock.ts'
import { loadLeadSettings } from './adapters/leads/settings.ts'
import { GitCommits } from './adapters/quality/git.ts'
import { githubCi } from './adapters/quality/ci.ts'
import { makefileProjects } from './adapters/quality/projects.ts'
import { MakeAndProbes } from './adapters/quality/proof.ts'
import { AgwReview } from './adapters/quality/review.ts'
import { createApp } from './api/app.ts'
import { apiForward, consoleHandler } from './api/console.ts'
import { loadConsoleSettings } from './console-settings.ts'
import { marksHandler } from './api/marks.ts'
import { fileNewIssue, type NewIssueDeps, type NewIssueInput } from './app/issue-new.ts'
import { marksSend } from './app/marks-send.ts'
import { machineChanges } from './app/machine-changes.ts'
import { queueNext } from './app/queue-next.ts'
import { deployNow } from './app/deploy-now.ts'
import { hostDrains } from './app/host-drain.ts'
import { releaseUrgencyOf } from './app/release-urgency.ts'
import { testsWaitOf } from './app/plan-together.ts'
import { macbookMode } from './app/macbook-mode.ts'
import { sshMacbookControl } from './adapters/remote/runner-mode.ts'
import { runHelper } from './adapters/intake/process.ts'
import { limitHours } from './app/limit-hours.ts'
import { insightVerbs } from './app/insights.ts'
import { threadTraces } from './app/thread-traces.ts'
import { threadWakes } from './app/thread-wakes.ts'
import { threads } from './app/threads.ts'
import { readFaults } from './read/faults.ts'
import { readPlanNews } from './read/plan-news.ts'
import type { QueueReasons } from './read/flow.ts'
import { readWithin, threadFiles } from './adapters/shell/thread-files.ts'
import { stoppingSql } from './read/bounded.ts'
import { readThreadState } from './read/thread-state.ts'
import { marksVerbs } from './app/marks-verbs.ts'
import { marksWire } from './app/marks-wire.ts'
import { loadMarksSettings } from './marks-settings.ts'
import { loadNeedsSettings } from './read/needs-settings.ts'
import { createLifecycle, drainListener } from 'basalt-server/lifecycle'
import { startTelemetry } from 'basalt-server/telemetry'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { availableParallelism, loadavg } from 'node:os'
import { join } from 'node:path'
import { APPROVED_RUN_HANG_GUARD_MS } from './app/checkpoints-approve.ts'
import { MAX_RUN_TRIES } from './app/checkpoints-errands.ts'
import { checkpointUses } from './app/checkpoints-uses.ts'
import { alertsDownOf } from './app/quality-alerts.ts'
import { projectFileProjects } from './app/quality-projects.ts'
import { loadLoopSettings } from './app/loops/settings.ts'
import { reaperProcesses } from './adapters/planning/reaper-processes.ts'
import { githubCiTimes } from './adapters/selfwatch/github.ts'
import { githubMeter } from './adapters/github/meter.ts'
import { githubBatch } from './adapters/github/batch.ts'
import { batchJudge } from './adapters/quality/batch-judge.ts'
import { routeTimer } from './api/route-timer.ts'
import { postgresRefusalSink } from './adapters/postgres/refusal-sink.ts'
import { postgresWordStore } from './adapters/postgres/word-store.ts'
import { irisPostPort } from './adapters/iris/posts.ts'
import { words } from './app/words.ts'
import { MainCheckoutLines } from './app/loops/checkout-lines.ts'
import { createBasaltSources } from './adapters/basalt/sources.ts'
import { packetReader, shiftPacket } from './compose-packet.ts'
import { composeRead } from './compose-read.ts'
import { loadIntakeEnv } from './adapters/intake/settings.ts'
import { closeCoveredBumps, replaceOlderBumps, replaceOpenBumps } from './app/bump-replace.ts'
import { hostMergeLine } from './adapters/selfwatch/merge-line.ts'
import { composeIssues } from './compose-issues.ts'
import { allowOnly, rootedRepos } from './adapters/git/repos.ts'
import { createDoctorReader } from './adapters/doctor/index.ts'
import { reapHygieneDir } from './adapters/hygiene/checkout.ts'
import { fileRoles } from './adapters/leads/roles.ts'
import { composeIntake } from './compose-intake.ts'
import { loadUptimeEnv } from './adapters/uptime/settings.ts'
import { uptimePoller } from './adapters/uptime/poller.ts'
import { loadOtelEnv } from './adapters/otel/settings.ts'
import { otelSink } from './adapters/otel/sink.ts'
import { selfPaced } from './adapters/intake/schedule.ts'
import { installStampedConsole } from './adapters/otel/console.ts'
import { REMOTE_TRANSCRIPTS_DIR } from './kernel/lead-layout.ts'
import { errorAttrs, installTelemetry, kindAttrs, reportLine } from './kernel/telemetry.ts'
import type { SignalFiler } from './app/capacity-slots.ts'
import { testLineOf } from './domains/capacity/slots.ts'
import { composePlanning } from './compose-planning.ts'
import { lentTrees } from './kernel/lent-trees.ts'
import { teamUses } from './app/team.ts'
import { teamWakes } from './app/team-wakes.ts'
import { readTeamSpend } from './read/team-spend.ts'
import { readPlanHolder } from './read/plan-holder.ts'
import { prGatePort } from './app/planning-gates.ts'
import { prReview } from './adapters/reviews/pr.ts'
import { loadTeamConfig } from './adapters/team/config.ts'
import { leadCheckoutOf } from './app/quality-checkout.ts'
import { shipPicture, showQuality } from './app/quality-read.ts'
import { reopenIssue } from './app/quality-reopen.ts'
import { shipIssue } from './app/quality-ship.ts'
import { filePictures } from './adapters/blobs/pictures.ts'
import { threadFileStore } from './adapters/blobs/thread-files.ts'
import { startWatchPort } from './app/quality-watch.ts'
import { factoryDataDir, loadCheckpointSettings } from './checkpoint-settings.ts'
import { storedReadings } from './kernel/stored-readings.ts'
import { readingFiles } from './adapters/files/reading-files.ts'
import { storedChecks, storedShipping, storedSteps } from './app/leads-checks.ts'
import { composeLeads, lightReaders, openReaders, SELF_REPO } from './compose-leads.ts'
import { originPrivacy, repoPrivacy } from './adapters/github/privacy.ts'
import { defaultTools } from './adapters/hygiene/git.ts'
import { heldSlotCwds } from './app/leads-quiesce.ts'
import { plannedSeatTable } from './app/leads-seat-table.ts'
import { loginErrands } from './app/login-errands.ts'
import { type Clock, systemClock } from './kernel/clock.ts'
import type { Environment } from './kernel/env.ts'
import { freshFor } from './kernel/fresh-for.ts'
import { err, ok, portError } from './kernel/result.ts'
import { type IssueId, systemIds } from './kernel/ids.ts'
import { deployingSince } from './read/deploy-window.ts'
import { healthLoops, healthOf, judgeIdle, judgeTick } from './read/health.ts'
import { readIdleFacts } from './read/health-idle.ts'
import { startHealthProbe } from './read/health-probe.ts'
import { hostRule, planningSettings } from './app/planning-settings.ts'
import { queueMovedAt } from './read/queue.ts'
import { readStepHostLines } from './read/host-lines.ts'
import { type LineSources, readHealthLines } from './read/lines.ts'
import { faultSources, queueReasonMap } from './api/read-models.ts'
import { loadEpoch } from './adapters/throughput-epoch.ts'
import { loadSettings, type Settings } from './settings.ts'
import { composeLoops } from './compose-loops.ts'
import { pinReads } from './compose-pin.ts'
import { retroFiling } from './app/retro-findings.ts'
import { RETRO_SUBJECT } from './app/loops/friction.ts'
import { figureOf, readRetro } from './read/retro.ts'
import { readIsFiledUnder } from './read/retro-outcomes.ts'
import { composeUow } from './compose-store.ts'
import { DRAIN_DEADLINE_MS, OPEN_GRACE_MS, onDrainSteps, REQUEST_GRACE_MS } from './shutdown.ts'

/** The API and the Console's listener both bind loopback only; the mini's dev door publishes the Console (dotfiles' Caddyfile, NL26). */
const HOSTNAME = '127.0.0.1'

const THREAD_STATE_TIMEOUT_MS = 30_000

/** A ship call waits for git and agw (up to REVIEW_TIMEOUT_MS, then THREADS_TIMEOUT_MS for the ledger's threads) inside one request; Bun's own idle limit is 10 s, and 255 s is its maximum. */
const IDLE_TIMEOUT_S = 255

/** How long a stop waits for the passes in flight (the loops, the intake pollers, the uptime push) before it goes on. */
const PASS_GRACE_MS = 10_000
/** How often the server looks for a stored reading that is due (`kernel/stored-readings.ts`). */
const READINGS_TICK_MS = 5_000

/** How long the stop waits for the ssh masters of the lead hosts to end. */
const HOST_LINKS_STOP_MS = 8_000

/** How long the stop waits for the hook socket to close. */
const HOOK_SOCKET_STOP_MS = 2_000

/** How long the stop waits for the process lock's release, and then for the pool to close. */
const DATABASE_STOP_MS = 5_000

/** A door source refused within this long is a health line; an older refusal has passed. */
const DOOR_LINES_RECENT_MS = 24 * 3_600_000
/** The dead-man's read of the queue reasons may take this long in the probe before its facts are left unknown. */
const IDLE_READ_TIMEOUT_MS = 15_000

/** The queue view the read routes share is reused this long (`queueReasons`): the admission pass moves it every tick. */
const QUEUE_REASONS_FRESH_MS = 5_000

/** A hang guard on reading a repo's AGENTS.md for a case file, never a budget. */
const CASE_GIT_TIMEOUT_MS = 10_000

/** Set by the watchdog: the stop is the server's own restart. */
let hungExit = false

// Signals, boot failures (its `boot failed at "<step>"` line is a console.error record), crashes, the drain and its deadline are the lifecycle's from here on. The watchdog's restart
// ends 0 however the drain went (a step that failed, the deadline): the heartbeat excuses a marked exit 0 only.
const lifecycle = createLifecycle({
  version: Bun.env.FACTORY_VERSION,
  deadlineMs: DRAIN_DEADLINE_MS,
  exit: (code) => process.exit(hungExit ? 0 : code),
})

/** What the boot holds before the composition. */
interface Booted {
  env: Environment
  settings: Settings
  sql: ReturnType<typeof connect>
  lock: ProcessLock
  /** true once the database no longer lists this server as the lock's holder: the stop then waits for nothing */
  lockLost: () => boolean
  lockedAtS: number
  migratedAtS: number
}

async function main(env: Environment): Promise<void> {
  const { settings, otelEnv } = await lifecycle.boot('environment', () => {
    // Every line the process writes carries an ISO time from here on (the launcher stamps its own few).
    installStampedConsole()
    return { settings: loadSettings(env), otelEnv: loadOtelEnv(env) }
  })
  // Logs, spans and metrics to ClickStack (docs/operations.md "Logs and traces"), started first so a failed
  // boot is recorded too. Without FACTORY_OTEL_ENDPOINT nothing is built.
  await lifecycle.boot('telemetry', () => {
    const telemetry = startTelemetry({
      serviceName: 'software-factory',
      namespace: 'software-factory',
      // production is a release, which runs at a commit; anything else says so and needs no commit
      appEnv: /^[0-9a-f]{7,64}$/i.test(settings.version) ? 'prod' : 'dev',
      gitSha: settings.version,
      hostName: 'mini',
      endpoint: otelEnv.endpoint ?? undefined,
      metricIntervalMs: otelEnv.everyMs,
    })
    // last, so that what the stop itself recorded goes out before the process does, and on a failed boot too
    onDrainSteps(lifecycle, [{ name: 'telemetry.shutdown', last: true, run: () => telemetry.shutdown() }])
    if (otelEnv.endpoint) installTelemetry(otelSink())
  })

  // The process lock comes first: nothing, not even a migration, runs beside another server on this database.
  let lockLost = false
  const { sql, lock } = await lifecycle.boot('lock', async () => {
    const sql = connect(settings.databaseUrl)
    const lock = await acquireProcessLock(sql, {
      waitMs: settings.lockWaitMs,
      // thrown out of any caller, it is the lifecycle's crash: a drain, then exit 1
      onLost: (reason) => {
        lockLost = true
        queueMicrotask(() => {
          throw new Error(`lost the process lock (${reason}); exiting`)
        })
      },
    })
    if (!lock) {
      await sql.close()
      throw new Error(
        `another server holds the process lock on this database (asked for ${settings.lockWaitMs} ms); exiting`,
      )
    }
    return { sql, lock }
  })
  const lockedAtS = process.uptime()

  await lifecycle.boot('migrations', async () => {
    const applied = await migrate(sql, await loadMigrations(), { onAhead: (names) => console.log(aheadLine(names)) })
    if (applied.length) console.log(`migrated: ${applied.join(', ')}`)
  })
  const migratedAtS = process.uptime()

  await lifecycle.boot('composition', () =>
    serve({ env, settings, sql, lock, lockLost: () => lockLost, lockedAtS, migratedAtS }),
  )
}

/** The composition, the listeners, the loops and the drain's steps. */
async function serve(booted: Booted): Promise<void> {
  const { env, settings, sql, lock, lockLost, lockedAtS, migratedAtS } = booted
  // The composition: each domain's store on the transaction's connection, the ports the use cases get.
  const uow = composeUow(sql)
  // A test moves this clock to reach a date a real one would take 30 days to (settings refuse it outside test mode).
  const clock: Clock =
    settings.clockOffsetMs === 0 ? systemClock : { now: () => new Date(Date.now() + settings.clockOffsetMs) }
  if (settings.clockOffsetMs !== 0)
    reportLine(
      'warn',
      `TEST CLOCK: the write clock runs ${settings.clockOffsetMs} ms from real time (FACTORY_TEST_MODE=1)`,
      'boot.test_clock',
    )
  /** A pass over the release bumps that could not run is a warning: the next release or start runs it again. */
  const reportBumps = (pass: 'replace' | 'close' | 'sweep', done: Awaited<ReturnType<typeof replaceOpenBumps>>) => {
    if (!done.ok) reportLine('warn', `bump ${pass} failed`, 'bump.replace_failed', kindAttrs(done.error))
  }
  // No call of an earlier process is running: an open call to agw is taken up again under its own key (a run agw started is joined).
  const lapsed = await uow.run(async ({ loops }) => ok(await loops.lapseOpen(new Date())))
  if (lapsed.ok && lapsed.value > 0)
    console.log(`loops: ${lapsed.value} agw call(s) of an earlier process will be taken up again`)
  // Nor is any other claim held: a killed process gave none back, and each would otherwise wait out its lease.
  const released = await uow.run(async ({ work, quality, checkpoints }) =>
    ok({
      effects: await work.releaseDeadClaims(),
      watches: await quality.releaseDeadClaims(),
      ...(await checkpoints.releaseDeadClaims()),
    }),
  )
  if (released.ok && Object.values(released.value).some((count) => count > 0)) {
    const { effects, watches, pages } = released.value
    console.log(
      `boot: released the claims of an earlier process: effects ${effects}, watches ${watches}, pages ${pages}`,
    )
  }
  // The Issue rows a release before the folded columns wrote, or one rolled back to left behind, are written from their
  // replay; seconds of reads beside the serving process, so nothing waits for it.
  const rowsStarted = performance.now()
  void passIssueRows(sql, { repair: true, kept: false }).then(
    (pass) => {
      if (pass.written + pass.mismatches.length + pass.unreplayable.length > 0)
        console.log(issueRowsLine(pass, performance.now() - rowsStarted))
      for (const line of pass.unreplayable)
        reportLine('error', `issue rows: ${line.id} does not replay: ${line.detail}`, 'issue_rows.unreplayable', {
          issue: line.id,
        })
    },
    (error: unknown) =>
      reportLine(
        'error',
        `issue rows: the pass failed: ${error instanceof Error ? error.message : String(error)}`,
        'issue_rows.pass_failed',
        errorAttrs(error),
      ),
  )
  const startedAt = new Date()
  /** Times the server's own routes: the heartbeat's `routeP95Ms` reads the figure. */
  const routes = routeTimer()
  const leadSettings = loadLeadSettings(env, { agentToken: settings.tokens.agent, port: settings.port })
  const { wakesPerDay, clearAboveTokens, clearAboveTokensOf, weeklyBudgetUsd, dailyBudgetUsd } = await loadTeamConfig()
  const loopSettings = loadLoopSettings(env)
  // The one way to ask agw for a judgment: every workflow in `WORKFLOWS` goes through it.
  // Every judgment request carries the case file: what the factory holds about it, read when the call is made.
  const tails = fileTranscriptTails({
    archiveDir: leadSettings.archiveDir,
    projectsDirs: async () => [
      ...(await claudeCode({ accountsFile: leadSettings.accountsFile, home: leadSettings.home }).transcriptDirs()),
      join(factoryDataDir(env, { home: leadSettings.home }), REMOTE_TRANSCRIPTS_DIR),
    ],
  })
  const wakes = teamWakes({
    uow,
    clock,
    wakesPerDay,
    budget: {
      weeklyUsd: weeklyBudgetUsd,
      dailyUsd: dailyBudgetUsd,
      spend: async (member, now) => (await readTeamSpend(sql, now))?.[member] ?? null,
    },
  })
  const team = teamUses({
    uow,
    clock,
    ids: systemIds,
    wakesPerDay,
    checkBudget: (member) => wakes.checkBudget(member),
    planHolder: async (about) => {
      try {
        return ok(await readPlanHolder(sql, about))
      } catch (error) {
        return err(portError('unreadable', String(error)))
      }
    },
    log: (message) => reportLine('warn', message, 'team.plan_holder_unread'),
    contextTokens: async (transcript) => {
      const read = await tails.contextTokens(transcript)
      return read.ok ? read.value : null
    },
  })
  // While an away record with a credit cap is active, a call that would spend past the cap is refused before it starts (`app/away-cap.ts`).
  const agw = awayCappedAgw(
    casedAgw(agwPort({ bin: settings.agwBin }), {
      read: (subject) => readCaseFile(sql, subject, undefined, undefined, leadSettings.archiveDir),
      agents: gitAgentsHead({ timeoutMs: CASE_GIT_TIMEOUT_MS }),
      directoryThere,
      lastWords: (transcript, max) => tails.lastWords(transcript, max),
    }),
    {
      away: () => uow.run(async ({ capacity }) => ok(await capacity.away())),
      spend: (now) => readSpend(now),
      now: () => clock.now(),
    },
  )
  // The counting epoch: a missing or bad `config/throughput.json` stops the start, so no read quietly counts everything.
  const epoch = loadEpoch(settings.throughputFile)
  const needsSettings = loadNeedsSettings(env)
  const planningEnv = planningSettings(env, {
    repoRoots: leadSettings.repoRoots,
    repoAllow: leadSettings.repoAllow,
  })
  const mergeWindow = hostMergeLine({
    dir: planningEnv.deployLockDir,
    lsofBin: planningEnv.lsofBin,
    psBin: planningEnv.psBin,
  })
  // `standings` lets every look at the lead aim see the lands that wait (`app/landing-leads.ts`)
  const trees = lentTrees()
  const writes = { uow, clock, ids: systemIds, standings: mergeWindow, trees }
  const reaperProcessTable = reaperProcesses({ psBin: planningEnv.psBin, lsofBin: planningEnv.lsofBin })
  // Planning and capacity own the projects and the claims; the leads, intake and the checkpoints take their ports.
  const roles = fileRoles(
    leadSettings.rolesFile,
    leadPrograms(leadSettings).map((program) => program.id),
  )
  const light = lightReaders(sql, systemClock)
  const open = openReaders(sql, systemClock, leadSettings.openWhen)
  // The planned seat is what the lead's start would choose now: the `lead` row, or the `light` row when the light rule names the Issue.
  const seatTable = plannedSeatTable({ roles, light })
  // One reader for admission and hygiene: a reading one took is the other's, and a project's doctor runs once at a time.
  const doctor = createDoctorReader({ now: () => writes.clock.now() })
  const disagreementSignals: { file?: SignalFiler } = {}
  const mac = planningEnv.stepHosts.find((host) => host.kind === 'runner-mode')
  const macbook = mac
    ? macbookMode({
        control: sshMacbookControl({ target: mac.target, run: runHelper }),
        host: mac.name,
        uow: writes.uow,
        sql,
        clock: writes.clock,
      })
    : undefined
  const planning = composePlanning({
    writes,
    linkScope: factoryDataDir(env, { home: leadSettings.home }),
    leadsUow: uow,
    lightGate: light.lightGate,
    roles,
    gates: { pr: prGatePort(prReview({ workGhConfigDir: loopSettings.ghConfigDirWork })) },
    settings: planningEnv,
    release: settings.version,
    npmRegistry: settings.npmRegistry,
    doctor,
    signals: disagreementSignals,
  })
  const checkout = leadCheckoutOf(uow)
  const repos = rootedRepos(leadSettings.repoRoots, leadSettings.repoAllow)
  const mainCheckoutLines = new MainCheckoutLines()
  // The checkouts a killed pass left: no pass of this process exists yet, so they go (in the background), bar the ones a run
  // that is taken up again may still read (a lapse that could not be read counts as one).
  void reapHygieneDir(factoryDataDir(env, { home: leadSettings.home }), { openCalls: !lapsed.ok || lapsed.value > 0 })
  const projects = projectFileProjects({
    uow,
    branchFiles: gitProjectSource({ roots: [], timeoutMs: planningEnv.gitTimeoutMs }),
    fallback: makefileProjects({ windowMs: settings.quality.windowMs }),
  })
  const intakeEnv = loadIntakeEnv(env, { home: leadSettings.home })
  const uptimeEnv = loadUptimeEnv(env)
  const uptime = uptimePoller({ clock, url: uptimeEnv.url, token: uptimeEnv.token })
  // the server's own REST fetches with its token go through one meter, counted by caller, as is what factory sessions'
  // `gh` notes in the spool: it spends the same account's budget
  const githubSpend = githubMeter({
    apiUrl: intakeEnv.github.apiUrl,
    token: intakeEnv.github.token,
    cacheFile: join(factoryDataDir(env, { home: leadSettings.home }), 'github-etags.json'),
    spoolFile: join(factoryDataDir(env, { home: leadSettings.home }), 'gh-calls'),
  })
  const intake = await composeIntake({
    githubMeter: githubSpend,
    sql,
    uow,
    env: intakeEnv,
    clock: systemClock,
    ids: systemIds,
    projects: planning.signals,
    triage: agwAmend(agw),
    replaceBumps: async (issue) => {
      reportBumps('replace', await replaceOlderBumps(writes, issue))
    },
  })
  disagreementSignals.file = (body) => intake.api.file(body, 'agent')
  const checkpointSettings = loadCheckpointSettings(env, { home: leadSettings.home })
  const macbookVerbs = askHumanVerbs({ host: loopSettings.askHumanHost })
  // the copies of the pictures artifacts link: a presigned link ends after seven days, the copy does not
  const copies = filePictureCopies(
    join(factoryDataDir(env, { home: leadSettings.home }), 'pictures'),
    loadConsoleSettings(env).imageHosts,
  )
  const checkpointDeps = {
    // what is his now, as `read yours` groups it: what `matter later` may put off
    matters: async () => {
      try {
        const needs = await readNeeds(sql, clock.now(), {
          seatTable,
          epoch,
          productsFile: await readProductsFile(DEFAULT_PRODUCTS_FILE),
        })
        return ok(laterMatters(needs))
      } catch (cause) {
        return err(portError('refused', `his list could not be read: ${String(cause)}`))
      }
    },
    // a comment of his on a document reaches the agent of its chat
    // bound late: the chats are composed further down, and no request is served before that
    chats: {
      prepare: () => conversations.documents.prepare(),
      kick: () => conversations.documents.kick(),
    },
    copies,
    // the product of a document no plan takes: config/products.json over the projects the factory has read
    productOf: async () => {
      const [file, projects] = await Promise.all([readProductsFile(DEFAULT_PRODUCTS_FILE), loadProjects(sql)])
      const products = productsOf(file, { order: [], of: () => 'Other' }, projects)
      return (repo: string) => products.productOf(repo)
    },
    // the products a document stands under, as the library says them: the search narrows by them
    documentProducts: async () =>
      readDocumentProducts(sql, { now: clock.now(), productsFile: await readProductsFile(DEFAULT_PRODUCTS_FILE) }),
    ...writes,
    // every checkpoints pass first makes the queue's drains follow the away record
    away: writes,
    blobs: fileBlobStore(checkpointSettings.blobDir),
    consoleUrl: checkpointSettings.line.consoleUrl,
    imageHosts: loadConsoleSettings(env).imageHosts,
    // `filing` is defined below; a changed answer is filed only once the server runs
    fileChange: (input: NewIssueInput) => fileNewIssue(filing, input),
    // a check that is one of the MacBook's fixed reports runs there, through the gate; any other runs here
    checks: macbookCheckRunner({ shell: shellCheckRunner(), macbook: macbookVerbs }),
    // an approved Errand's command runs here, on the mini: a hang guard, never a budget (a release takes minutes)
    commands: shellCheckRunner(undefined, APPROVED_RUN_HANG_GUARD_MS),
    queuedAsks: queuedAsksIn(askQueueDir(env, { home: leadSettings.home })),
    alertSubjects: (issueId: IssueId) =>
      uow.run(async ({ intake }) => ok((await intake.alertFacts(issueId)).map((alert) => alert.subject))),
    notifier: makeNotifier(checkpointSettings.line),
    // the owner's questions go to his phone first (Iris), ntfy when it refuses or stays silent; off unless FACTORY_IRIS_URL and IRIS_TOKEN are set
    ...(checkpointSettings.iris && { asks: { iris: irisPort(checkpointSettings.iris), planning: writes } }),
    // The Errand screen is a workflow of the one agw port.
    agw,
    // an Errand that is exactly a report or a pull of the MacBook's fixed verbs runs through them, with no dialog
    macbook: macbookVerbs,
    // any other MacBook command that needs no human is the lead's own, over this alias
    macbookSsh: loopSettings.askHumanHost,
    recheckAfterMs: loopSettings.recheckAfterMs,
    // the owner's away record: no page but an incident's, signed Errands run
    awayRead: () => postgresCapacityStore(sql).away(),
    // the one text while he is away (`app/away-letter.ts`): each figure is a read the factory has, cut to the letter's line
    letter: {
      shipped: (now: Date) =>
        readLetterShipped(sql, now, async () => {
          const { states } = await pulseModelAt(now)
          return { ready: states.ready.count, held: states.held.count }
        }),
      logins: async () => {
        const view = await planning.capacity.accounts()
        if (!view.ok) throw new Error(view.error.detail)
        return loginEnds(view.value)
      },
      incidents: (input: { since: Date; now: Date }) => readLetterIncidents(sql, input),
      credit: async () => {
        const read = await planning.capacity.away({ log: false })
        if (!read.ok) throw new Error(read.error.detail)
        return letterCredit(read.value.credit)
      },
      drains: async (now: Date) => awayDrains(await readQueuePauses(sql, now)),
    },
  }
  const checkpoints = checkpointUses(checkpointDeps)
  // One outbox runs every effect: the leads' tick, with quality's port for the Watch.
  const readProcesses = async () =>
    (await reaperProcessTable.read())?.map(({ pid, ppid, comm, session }) => ({ pid, ppid, comm, session })) ?? null
  // The members' packets, for the route and the shift runner; what it reads of the running process is defined below and
  // asked only when a packet is built.
  const libraries = createBasaltSources({ repos })
  const packet = packetReader({
    sql,
    now: () => clock.now(),
    cap: wakesPerDay,
    weeklyBudgetUsd,
    dailyBudgetUsd,
    queueReasons: () => queueReasons(),
    machine: () => machine(),
    slots: () => slots(),
    capacity: async () => {
      const state = await planning.capacity.state()
      return state.ok ? state.value : null
    },
    stepHostReadings: () => planning.stepHostReadings(),
    miniSlots: planningEnv.slots,
    longWaitMs: needsSettings.longWaitMs,
    seatTable,
    epoch,
    unreleased: (repo, library) => libraries.unreleased(repo, library),
    self: { repo: SELF_REPO, dataDir: factoryDataDir(env, { home: leadSettings.home }) },
  })
  /** where the plans chats hold stand: their news, and what keeps a chat open. `held` asks for the step standing still */
  const planLooks = async (refs: readonly string[], held?: { queue: QueueReasons | null }) =>
    readPlanNews(stoppingSql(sql, AbortSignal.timeout(THREAD_STATE_TIMEOUT_MS)), refs, {
      now: clock.now(),
      productsFile: await readProductsFile(DEFAULT_PRODUCTS_FILE),
      slate: slateOf,
      seatTable,
      held,
    })
  /** who reads each repo, asked of GitHub at most once a day */
  const privacy = repoPrivacy(originPrivacy(defaultTools()))
  const conversations = threads({
    ...writes,
    model: {
      factory: async () => {
        const row = await roles.role('thread')
        return row.ok ? ok({ tier: row.value.tier, effort: row.value.effort }) : row
      },
      account: () => planning.leads.nextAccount(null),
    },
    self: SELF_REPO,
    planLooks,
    listed: settings.threads,
    hasCheckout: (path) => existsSync(join(path, '.git')),
    productsFile: () => readProductsFile(DEFAULT_PRODUCTS_FILE),
    projectGroups: () => readProjectGroups(settings.projectGroupsFile),
    attachments: threadFileStore(factoryDataDir(env, { home: leadSettings.home })),
    agentFiles: {
      dir: (thread) => join(factoryDataDir(env, { home: leadSettings.home }), 'threads', String(thread)),
      self: SELF_REPO,
      checkout: async (repo) => {
        const found = await repos.locate(repo)
        return found.ok ? found.value : null
      },
      read: readWithin,
    },
    locate: (repo) => repos.locate(repo),
    log: (message) => reportLine('error', message, 'threads.off'),
    // the loops are composed further down; no message is stored before the listeners start
    kick: () => void runner.runNow('threads'),
    press: (thread) => leads.threads.press(thread),
    state: {
      consoleUrl: checkpointSettings.line.consoleUrl,
      read: async ({ inProducts, held }) => {
        // one look for the reasons and the order; unread, the page says so
        const entries = await queueView().catch(() => null)
        return readThreadState(stoppingSql(sql, AbortSignal.timeout(THREAD_STATE_TIMEOUT_MS)), {
          now: clock.now(),
          inProducts,
          held,
          productsFile: await readProductsFile(DEFAULT_PRODUCTS_FILE),
          slate: slateOf,
          seatTable,
          queue: entries && queueReasonMap(entries),
          order: entries?.map((entry) => entry.issue) ?? null,
          isPrivate: privacy.cached,
        })
      },
      files: (thread) => threadFiles(join(factoryDataDir(env, { home: leadSettings.home }), 'threads', String(thread))),
      built: (thread, ms, failed) => {
        if (failed !== null) reportLine('warn', `state of chat ${thread} not built: ${failed}`, 'threads.state_failed')
        // one line a build, at most one a minute a chat: its time is what the 1 s bound is read from
        console.log(`threads.state chat=${thread} ms=${Math.round(ms)} ok=${failed === null}`)
      },
    },
  })
  await conversations.check()
  const chatWakes = threadWakes({
    clock: systemClock,
    uow,
    chats: conversations.every,
    news: async (refs) => planLooks(refs, { queue: await queueReasons().catch(() => null) }),
    questions: (threads, since) => readChatQuestions(sql, threads, since),
  })
  const chatTraces = threadTraces({
    clock: systemClock,
    faults: async (now) =>
      (
        await readFaults(
          faultSources({
            sql,
            loops: () => runner.view(),
            productsFile: DEFAULT_PRODUCTS_FILE,
            stepHostReadings: () => planning.stepHostReadings(),
          }),
          now,
        )
      ).faults,
    leave: conversations.leave,
  })
  const leads = composeLeads({
    repoPrivate: privacy.read,
    agwBin: settings.agwBin,
    light,
    open,
    sql,
    uow,
    clock: systemClock,
    ids: systemIds,
    threadUow: uow,
    storiesUow: uow,
    threadDesk: conversations.desk,
    threadCrowded: async (agents) => {
      const load = loadavg()
      const said = await conversations.crowded({
        agents,
        load: `${load.map((one) => one.toFixed(1)).join(', ')} over 1, 5 and 15 minutes, ${availableParallelism()} cores`,
        self: SELF_REPO,
      })
      if (!said.ok)
        reportLine(
          'error',
          `the line about many agents was not stored: ${JSON.stringify(said.error)}`,
          'threads.crowd_failed',
        )
      return said
    },
    settings: leadSettings,
    version: settings.version,
    stepHosts: planningEnv.stepHosts,
    hostLinks: planning.hostLinks.of,
    followedRepos: () =>
      uow.run(async ({ planning }) => ok((await planning.projects()).map((project) => project.repo))),
    api: (request) => app.handle(request),
    capacity: planning.leads,
    checks: {
      ...storedChecks(uow, { workGhConfigDir: loopSettings.ghConfigDirWork }),
      shipping: storedShipping(uow, sql, () => clock.now(), {
        repo: SELF_REPO,
        dataDir: factoryDataDir(env, { home: leadSettings.home }),
      }),
    },
    consoleUrl: checkpointSettings.line.consoleUrl,
    consolePort: loadConsoleSettings(env).port,
    steps: storedSteps(uow),
    startWatch: startWatchPort({ uow, clock, projects, checkout, repos }),
    github: { ...intakeEnv.github, fetch: githubSpend.fetchFor('branches') },
    loginErrands: loginErrands(checkpoints),
    team: {
      uses: team,
      wakes,
      uow,
      clearAboveTokens,
      clearAboveTokensOf,
      ownerToken: settings.tokens.owner,
      dataDir: factoryDataDir(env, { home: leadSettings.home }),
      packet: shiftPacket(packet),
    },
    host: {
      // One read answers a minute of passes (never longer than the threshold itself): `ps -E` and a host-wide `lsof` are too much for every tick of a lead that stays a candidate.
      processes: freshFor(Math.min(60_000, leadSettings.quiesceAfterMs), readProcesses),
      // A lead held at the wall is looked at as it is now: a tool started a few seconds ago must show, which a minute-old read would hide.
      processTable: readProcesses,
      slotCwds: heldSlotCwds(uow),
    },
  })
  // The hook socket comes after the lock and the migrations: a second copy never reaches it.
  const socket = await leads.listen()
  // The archive's first pass (the tick starts the later ones) walks every kept attempt: nothing waits for it.
  void leads.tidyArchive().then((tidied) => {
    if (!tidied.ok) reportLine('error', tidied.error.detail, 'archive.tidy_failed', kindAttrs(tidied.error))
  })

  const ci = githubCi({
    token: intakeEnv.github.token,
    apiUrl: intakeEnv.github.apiUrl,
    fetch: githubSpend.fetchFor('ci'),
    verdictOf: (slug, sha) => readBatchVerdict(sql, slug, sha),
  })
  const draining = new AbortController()
  // apart from the blobs, which are backed up
  const pictures = filePictures(join(factoryDataDir(env, { home: leadSettings.home }), 'ships'))
  const fullRuns = batchJudge({
    forge: githubBatch({
      locate: (repo) => repos.locate(repo),
      token: intakeEnv.github.token,
      apiUrl: intakeEnv.github.apiUrl,
      fetch: githubSpend.fetchFor('batch'),
    }),
    ruling: (slug, sha) => readBatchRuling(sql, slug, sha),
  })
  const shipping = {
    ...writes,
    pictures,
    consoleUrl: checkpointSettings.line.consoleUrl,
    commits: new GitCommits(),
    review: new AgwReview({ bin: settings.agwBin }),
    ci,
    projects,
    checkout,
    repos,
    intoWork: async ({ issueRepo, repo, directory }: { issueRepo: string; repo: string; directory: string }) => {
      const open = await loadOpenProjects(sql)
      return isWorkRepo(repo, open) && isWorkRepo(directory, open) && !isWorkRepo(issueRepo, open)
    },
    member: async (issueRepo: string, repo: string) => {
      const read = await uow.run(async ({ planning }) => ok(await planning.projects()))
      return read.ok ? shipMember(read.value, issueRepo, repo) : null
    },
    proof: new MakeAndProbes({ ci }),
    signal: draining.signal,
    // an alert that cannot be read is not down: the gate never refuses on it
    alertsDown: (issueId: IssueId) => alertsDownOf(uow, issueId),
    urgency: (ship: Parameters<typeof releaseUrgencyOf>[1]) => releaseUrgencyOf(uow, ship),
    testsWait: (ship: Parameters<typeof testsWaitOf>[1]) => testsWaitOf({ uow, judge: fullRuns }, ship),
  }

  const dataDir = factoryDataDir(env, { home: leadSettings.home })
  // after the lock and the migrations: a copy that does not boot leaves it for the one that does
  clearStallSwitches(dataDir)
  const hungPass = takeWatchdogExit(dataDir)
  if (hungPass)
    console.log(
      `boot: the watchdog ended the last process over a ${hungPass.loop} pass in flight since ${hungPass.since}`,
    )
  // What the health lines are read from, for `factory read health` and for the self-watch pass that files work from them.
  const lineSources: LineSources = {
    doorLines: () => intake.doorLines(DOOR_LINES_RECENT_MS),
    loops: () => runner.view(),
    blockedStreak: loopSettings.blockedChecks,
    mainCheckouts: () => mainCheckoutLines.current(),
    macbookProbe: loopSettings.askHumanHost !== null,
    maxRunTries: MAX_RUN_TRIES,
  }
  const ciTimes = githubCiTimes({
    locate: (repo) => repos.locate(repo),
    token: intakeEnv.github.token,
    apiUrl: intakeEnv.github.apiUrl,
    fetch: githubSpend.fetchFor('ci-times'),
  })
  const capacityConstants = {
    loadCeiling: hostRule(planningEnv).loadCeiling,
    loadPerCore: planningEnv.loadPerCore,
    cores: planningEnv.cores,
    slots: planningEnv.slots,
    reaperGraceMs: loopSettings.reaperGraceMs,
    swapoutCeilingMb: planningEnv.memoryCeilings.swapoutMbPer300s,
    swapCeilingPct: planningEnv.memoryCeilings.swapUsedPct,
  }
  // What a closed retro finding is read against a week after it closes: the retro model's figures, read when one is due.
  const retroFigures = async (now: Date, days: number) => {
    const model = await readRetro(sql, {
      now,
      days,
      redact: true,
      capacityConstants,
      epoch,
      archiveDir: leadSettings.archiveDir,
      ciTimes,
      ciCapJobs: planningEnv.ciCapJobs,
    })
    const capacity = model.capacity?.figures ?? model.build.figures
    return (key: string) => figureOf(key, { kpis: model.kpis, capacity, friction: model.friction })
  }
  // The whole Pulse as of `now`: the daily letter reads its headline, the away letter its counts.
  const pulseModelAt = (now: Date) =>
    readPulseModel(
      {
        sql,
        queueReasons,
        machine,
        slots,
        productsFile: DEFAULT_PRODUCTS_FILE,
        seatTable,
      },
      { now, redact: false },
    )
  // the filing path of an Issue: the owner's verbs take it, and so do Send and the marks pass for the marks they file
  const filing: NewIssueDeps = {
    ...writes,
    locate: (repo) => repos.locate(repo),
    setup: {
      allowOnly: allowOnly(leadSettings.repoRoots, leadSettings.repoAllow),
      projectsDir: planningEnv.projectsDir,
    },
    roles,
    blobs: fileBlobStore(checkpointSettings.blobDir),
    copies,
  }
  const send = marksSend({
    ...writes,
    file: (input) => fileNewIssue(filing, input),
    type: leads.type,
    chat: conversations.sendMarks,
  })
  const { runner, pushDesk, pushErrand, deskOnReturn, teamOnReturn, hostTop, reviewRollout } = composeLoops({
    marks: send,
    trees,
    threadWake: async () => {
      const woken = await chatWakes.tick()
      const traced = await chatTraces.tick()
      return woken.ok ? traced : woken
    },
    team: {
      members: settings.team,
      wakesPerDay,
      checkBudget: (member) => wakes.checkBudget(member),
      queueReasons: () => queueReasons(),
    },
    retroFigures,
    letter: {
      notifier: makeNotifier(checkpointSettings.line),
      headline: async (now) => letterHeadline((await pulseModelAt(now)).headline),
      plans: async (now, since) =>
        letterPlansOf(
          await readPlanRoadmap(sql, {
            now,
            queue: await queueReasons().catch(() => null),
            productsFile: await readProductsFile(DEFAULT_PRODUCTS_FILE),
            seatTable,
            slate: slateOf,
          }),
          since,
        ),
      hostLines: async (now) => (await readStepHostLines(sql, now)).map((line) => line.text),
    },
    sql,
    roles,
    uow,
    clock,
    runnerClock: systemClock,
    ids: systemIds,
    settings,
    loopSettings,
    leadSettings,
    planningEnv,
    agw,
    planning,
    leads,
    intake,
    github: intakeEnv.github,
    githubMeter: githubSpend,
    checkpoints,
    checkpointDeps,
    checkpointSettings,
    overview: (surface) => readApi.overview(surface),
    // built after the runner like `readApi`: called only once the pin loop runs
    pinReads: pinReads({
      sql,
      queueReasons: () => queueReasons(),
      seatTable,
      projectGroupsFile: settings.projectGroupsFile,
      longWaitMs: needsSettings.longWaitMs,
      epoch,
      roadmapPlans: () => plansOfRoadmap(),
    }),
    repos,
    projects,
    checkout,
    ci,
    draining: draining.signal,
    epoch,
    doctor,
    mainCheckoutLines,
    hungPass,
    dataDir,
    startedAt,
    reaperProcesses: reaperProcessTable,
    healthLines: () => readHealthLines(sql, { now: clock.now(), accounts: [], sources: lineSources }),
    heartbeat: async () => (await readHealth()).heartbeat,
  })
  const leadsTick = loopSettings.intervalMs.leads

  // a failed planning read throws: the roadmap answers with no open plan
  const plansOfRoadmap = async () => {
    const states = await planning.planning.projects()
    if (!states.ok) throw new Error('the plans were not read')
    return roadmapPlans(states.value)
  }
  // Every read route asks for this, and the view behind it spawns `sysctl` a few times and may poll the account picker:
  // on a loaded host that made `/v1/projects` and its siblings answer in seconds (2026-11-17).
  // A few seconds old is fresh enough for the word on a queued Issue; concurrent requests share one run.
  const queueView = freshFor(QUEUE_REASONS_FRESH_MS, async () => {
    const view = await planning.capacity.queue()
    return view.ok ? view.value.queue : null
  })
  const queueReasons = async () => {
    const queue = await queueView()
    return queue && queueReasonMap(queue)
  }
  // the test slots as the admission reads them (the mini's line): shared for a few seconds like the queue reasons
  const slots = freshFor(QUEUE_REASONS_FRESH_MS, async () => {
    const state = await planning.capacity.state()
    if (!state.ok) return null
    const line = testLineOf(state.value.slots, new Date())
    return {
      total: planning.capacity.limits.slots,
      busy: line.holders,
      waiting: line.waiters,
      medianWaitMs: line.medianWaitMs,
    }
  })
  const machine = async () => {
    const host = await planning.capacity.machine()
    const { limits } = planning.capacity
    return {
      load: host.load,
      loadCeiling: limits.loadCeiling,
      memory: host.memory,
      memoryCeilings: limits.memoryCeilings,
    }
  }
  // The same health `GET /health` answers: the self-watch loop reads its heartbeat from here. Nothing in it waits for the
  // database: the probe reads it in the background, and a request is answered from what the probe and the runner hold.
  const healthProbe = startHealthProbe({
    everyMs: settings.healthProbeMs,
    now: () => new Date(),
    read: async () => {
      await sql`SELECT 1`
      const door = await intake
        .doorLines(DOOR_LINES_RECENT_MS)
        .catch((error: unknown) => [`the door's lines could not be read: ${String(error)}`])
      // the dead-man's facts: a failed or slow read of them is unknown, never a failure of the probe
      const idle = await Promise.race([
        readIdleFacts(sql, { now: new Date(), queue: queueReasons }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), IDLE_READ_TIMEOUT_MS)),
      ]).catch(() => null)
      return {
        queueMovedAt: (await queueMovedAt(sql))?.toISOString() ?? null,
        doorLines: door,
        idle,
      }
    },
  })
  const readHealth = async () => {
    const tickAt = runner.lastOkAt('leads')
    const probed = healthProbe.snapshot()
    const tick = judgeTick({
      tickMs: leadsTick,
      now: new Date(),
      startedAt,
      tickAt,
      deployingSince: deployingSince(dataDir),
      tickError: runner.view().find((loop) => loop.name === 'leads')?.lastError ?? null,
      load: loadavg()[0] ?? null,
      cores: availableParallelism(),
      ...(loopSettings.heartbeatStaleMs === null ? {} : { limitMs: loopSettings.heartbeatStaleMs }),
    })
    const now = new Date()
    const deploying = deployingSince(dataDir)
    return healthOf({
      lines: probed.doorLines.map((text) => ({ source: 'door', text, since: null })),
      loops: healthLoops(runner.view()),
      version: settings.version,
      databaseFailure: probed.databaseFailure,
      tickAt: tickAt?.toISOString() ?? null,
      queueMovedAt: probed.queueMovedAt,
      tickFailure: tick.failure,
      idleFailure: judgeIdle({ tickMs: leadsTick, now, idle: probed.idle ?? null, deployingSince: deploying }),
      notice: tick.notice,
      routes: routes.snapshot(),
    })
  }
  const readApi = composeRead({
    sql,
    clock,
    env,
    ...lineSources,
    queueReasons,
    seatTable,
    uptime: () => uptime.snapshot(),
    archiveDir: leadSettings.archiveDir,
    keptPicture: (name) => pictures.has(name),
  })
  // The Console listener's own token (caller `console`): made at each start, held by this process alone, never logged.
  const consoleToken = randomBytes(32).toString('hex')
  const readings = storedReadings({ store: readingFiles(dataDir) })
  const app = createApp({
    tokens: { ...settings.tokens, console: consoleToken },
    draining: draining.signal,
    intake: {
      ...intake.api,
      // a signal with a subject is the retro lead's finding: it passes the finder gate before intake
      file: retroFiling({
        uow,
        clock,
        projects: planning.signals,
        isRetroIssue: (issue) => readIsFiledUnder(sql, { ...RETRO_SUBJECT, issue }),
        file: intake.api.file,
      }),
    },
    // the factory's own heartbeat body (read outside this repo) with the lifecycle's word on the drain
    health: {
      read: async () => {
        const body = await readHealth()
        const { status, reasons } = lifecycle.health.report()
        return { ...body, ...(status === 'draining' ? { status } : {}), reasons: [...reasons] }
      },
    },
    routes,
    refusals: postgresRefusalSink(sql, (message) => reportLine('error', message, 'refusals.not_counted')),
    planning: planning.planning,
    marks: marksVerbs({ ...writes, hears: leads.hears, fromChat: send.fromChat }),
    threads: conversations,
    consoleUrl: checkpointSettings.line.consoleUrl,
    changes: machineChanges({ uow: writes.uow, sql, clock: writes.clock }),
    queueNext: queueNext(writes),
    deploys: deployNow({ uow: writes.uow, clock: writes.clock }),
    hosts: hostDrains({
      uow: writes.uow,
      clock: writes.clock,
      hosts: planningEnv.stepHosts.map((host) => host.name),
    }),
    words: words({
      // short: a write of Hermes waits for this read
      iris: checkpointSettings.iris ? irisPostPort(checkpointSettings.iris, 4_000) : null,
      devices: settings.irisDevices,
      store: postgresWordStore(sql),
      clock: writes.clock,
    }),
    queuePlaces: planning.queuePlaces,
    macbook,
    limits: limitHours({ uow: writes.uow, sql, clock: writes.clock, ciCapJobs: planningEnv.ciCapJobs }),
    insights: insightVerbs({ uow: writes.uow, clock: writes.clock }),
    team,
    issues: composeIssues({
      terminals: leads.stopKey,
      writes,
      filing,
      checkpoints,
      seatCost: async (tier) => {
        const cost = await readSeatCost(sql, { tier })
        return cost ? seatCostLine(tier, cost) : null
      },
    }),
    capacity: { ...planning.capacity, awayLetter: (input) => readAwayLetter(checkpointDeps, input) },
    quality: {
      ship: async (input) => {
        const answer = await shipIssue(shipping, input)
        // after the ship is stored: a failure here refuses nothing, the waiting bump's own lead finds it done
        if (answer.ok && answer.value.result !== 'refused' && input.result)
          reportBumps('close', await closeCoveredBumps(writes, input.issueId, input.result))
        return answer
      },
      reopen: (input) => reopenIssue(writes, input),
      show: (issueId) => showQuality({ uow }, issueId),
      picture: (issueId) => shipPicture({ uow, pictures }, issueId),
    },
    checkpoints,
    openProjects: () => loadOpenProjects(sql),
    sessionFacts: (sessions) => readSessionFacts(sql, sessions),
    chatOfDocument: async (document) => {
      const chat = await conversations.chatOf(document)
      if (chat.ok) return chat.value
      reportLine('warn', `chat of ${document.id} not read: ${chat.error.kind}`, 'artifact.chat_unread')
      return null
    },
    artifactPlans: (artifactId) =>
      readArtifactPlans(
        sql,
        artifactId,
        async () => ({
          now: clock.now(),
          queue: await queueReasons().catch(() => null),
          productsFile: await readProductsFile(DEFAULT_PRODUCTS_FILE),
          seatTable,
          slate: slateOf,
        }),
        (error) => reportLine('warn', `plans of ${artifactId} not read: ${String(error)}`, 'artifact.plans_unread'),
      ),
    leads: leads.routes,
    story: leads.story,
    loops: Object.assign(runner, { pushDesk, pushErrand }),
    read: readApi,
    roadmap: {
      sql,
      projectGroupsFile: settings.projectGroupsFile,
      queueReasons,
      queueOrder: async () => (await queueView())?.map((entry) => entry.issue) ?? null,
      plans: plansOfRoadmap,
      seatTable,
    },
    done: { sql, projectGroupsFile: settings.projectGroupsFile },
    ended: { sql },
    shipped: { sql, keptPicture: (name) => pictures.has(name) },
    lookAt: { sql, keptPicture: (name) => pictures.has(name) },
    products: { sql },
    readModels: {
      sql,
      readings,
      keptPicture: (name) => pictures.has(name),
      repoWeb: gitRepoWeb(),
      blobs: fileBlobStore(checkpointSettings.blobDir),
      mergeLine: mergeWindow,
      mergeStandings: mergeWindow,
      remoteLine: leads.remoteLine,
      mergeLines: mergeWindow,
      dataDir,
      archiveDir: leadSettings.archiveDir,
      epoch,
      // the owner's Herdr groups, the file the Herdr app reads (`make herdr-app-setup` in dotfiles links it here)
      projectGroupsFile: settings.projectGroupsFile,
      roadmapPlans: plansOfRoadmap,
      tenantBudget: { project: planningEnv.tenantProject, budgetMib: planningEnv.tenantBudgetMib },
      cores: planningEnv.cores,
      stepHosts: planningEnv.stepHosts,
      ciCapJobs: planningEnv.ciCapJobs,
      boxProjects: planningEnv.stepBoxProjects,
      stepHostOffers: () => planning.stepHostOffers(),
      stepHostReadings: () => planning.stepHostReadings(),
      loops: () => runner.view(),
      queueReasons,
      lastLook: () => planning.lastLook(),
      queueLookOldMs: settings.queueLookOldMs,
      teamCap: wakesPerDay,
      teamMembers: settings.team,
      packet,
      slots,
      seatTable,
      queueOrder: async () => (await queueView())?.map((entry) => entry.issue) ?? null,
      openState: async () => ({
        when: leadSettings.openWhen,
        claudeShort: (await open.openSeat?.claudeShort?.().catch(() => null)) ?? null,
      }),
      quotaAtReset: ledgerQuotaReader(),
      resetLedger: ledgerReader(),
      weekOffers: () => shippedOffers().list,
      machine,
      ciTimes,
      capacityConstants,
      visits: uow,
      accounts: () => planning.capacity.accounts(),
      onReturn: deskOnReturn,
      onLongReturn: teamOnReturn,
      longWaitMs: needsSettings.longWaitMs,
      timed: leadSettings.timed,
      host: { version: settings.version, startedAt, top: hostTop },
    },
  }).listen({ hostname: HOSTNAME, port: settings.port, idleTimeout: IDLE_TIMEOUT_S })
  // Where a restart's seconds go after the process exists (`scripts/deploy.sh` prints the whole of it as `started_s`): the lock
  // wait (the old process still holding it), the migrations, the rest of the composition, all counted from the process start.
  const bootS = (seconds: number) => seconds.toFixed(1)
  console.log(
    `listening on http://${HOSTNAME}:${settings.port} (version ${settings.version}; boot ${bootS(process.uptime())}s: ` +
      `lock ${bootS(lockedAtS)}s, migrations ${bootS(migratedAtS - lockedAtS)}s, rest ${bootS(process.uptime() - migratedAtS)}s)`,
  )
  // Registered here, with no await since the listener opened, so a stop never finds the lock and the pool without steps.
  // The drain comes first: every pass in flight sees it and ends at its next step, and the event streams, which never
  // complete on their own, close at once. Then the listeners stop accepting and the requests in flight may answer. The
  // lock is let go before the pool closes, so a copy waiting for it boots as soon as the work is done.
  let consoleServer: ReturnType<typeof Bun.serve> | null = null
  let marksServer: ReturnType<typeof Bun.serve> | null = null
  let stopUptime: ((graceMs: number) => Promise<unknown>) | null = null
  let stopReadings: ((graceMs: number) => Promise<unknown>) | null = null
  onDrainSteps(lifecycle, [
    { name: 'draining', run: () => draining.abort() },
    {
      name: 'server.stop',
      run: () =>
        Promise.all(
          [consoleServer, marksServer, app.server].flatMap((server) =>
            server
              ? [
                  drainListener(
                    server,
                    lockLost() ? 0 : OPEN_GRACE_MS,
                    lockLost() ? 0 : REQUEST_GRACE_MS - OPEN_GRACE_MS,
                  ),
                ]
              : [],
          ),
        ),
    },
    // The loops, the intake pollers and the uptime push wait for their pass in flight side by side, one grace for all of them
    // (a restart measured them one after the other: 10 s of loops, then 17 s of a GitHub pass). A pass in an agw call is
    // taken up again at the next boot under the same key; one cut off is named, so the log says who held the stop.
    {
      name: 'passes.stop',
      run: async () => {
        const grace = lockLost() ? 0 : PASS_GRACE_MS
        await Promise.all([runner.stop(grace), intake.stop(grace), stopUptime?.(grace), stopReadings?.(grace)])
        const cut = runner
          .view()
          .filter((loop) => loop.running)
          .map((loop) => loop.name)
        if (cut.length) console.log(`stop: still running after ${grace / 1000}s: ${cut.join(', ')}`)
      },
    },
    { name: 'host links.close', timeoutMs: HOST_LINKS_STOP_MS, run: () => planning.hostLinks.close() },
    {
      name: 'hook socket.stop',
      timeoutMs: HOOK_SOCKET_STOP_MS,
      run: () => Promise.all([socket.stop(), leads.closeLines()]),
    },
    // a lost lock's connection is not asked for anything more: the process ends and the database closes it
    { name: 'lock.release', timeoutMs: DATABASE_STOP_MS, run: () => (lockLost() ? undefined : lock.release()) },
    { name: 'health.probe.stop', run: () => healthProbe.stop() },
    { name: 'database.close', timeoutMs: DATABASE_STOP_MS, run: () => (lockLost() ? undefined : sql.close()) },
  ])

  // The Console's listener: loopback too, published on the tailnet by the mini's dev door (dotfiles' Caddy); the perimeter is the
  // tailnet ACL, there is no per-request identity. Bar `/marks`, which the marks handler answers, only reads and the owner's write verbs (`WRITES` in console.ts) pass,
  // and it calls the API with its own token, never the owner's (`apiForward`: a write gets it only through that door). It starts whenever the Console is built. It binds before
  // the loops start, so a bad port or a taken one refuses the boot before any pass has run.
  // one handler for the marks listener and for the Console's `/marks`
  const marks = marksHandler({ uses: marksWire(writes), send, signal: draining.signal })
  const consoleSettings = loadConsoleSettings(env)
  const consoleBuilt = await Bun.file(join(consoleSettings.dir, 'index.html')).exists()
  consoleServer = consoleBuilt
    ? Bun.serve({
        hostname: HOSTNAME,
        port: consoleSettings.port,
        idleTimeout: IDLE_TIMEOUT_S,
        fetch: consoleHandler({
          dir: consoleSettings.dir,
          imageHosts: consoleSettings.imageHosts,
          marks,
          forward: apiForward({
            handle: (request) => app.handle(request),
            origin: `http://${HOSTNAME}:${settings.port}`,
            consoleToken,
          }),
        }),
      })
    : null
  if (consoleServer) console.log(`console listening on http://${HOSTNAME}:${consoleServer.port}`)
  else console.log(`console not started: ${join(consoleSettings.dir, 'index.html')} is not built`)
  // The marks listener: loopback, no auth and no CORS, reached through a dev server's own pass-through of `/marks` and through the Console's
  // (docs/operations.md "The marks listener"). Bound before the loops, like the Console's.
  marksServer = Bun.serve({
    hostname: HOSTNAME,
    port: loadMarksSettings(env).port,
    idleTimeout: IDLE_TIMEOUT_S,
    fetch: marks,
  })
  console.log(`marks listening on http://${HOSTNAME}:${marksServer.port}`)
  // beside the boot, never in its way: a release whose replacement did not run leaves two bumps open until this pass
  void replaceOpenBumps(writes).then((swept) => reportBumps('sweep', swept))
  await lifecycle.boot('schedules', async () => {
    planning.hostLinks.start()
    stopReadings = selfPaced('readings', READINGS_TICK_MS, () => readings.renewDue(), {
      firstMs: 0,
      draining: draining.signal,
    })
    intake.start(draining.signal)
    if (uptime.enabled)
      stopUptime = selfPaced('uptime', uptimeEnv.everyMs, () => uptime.pass(), {
        firstMs: 1_000,
        draining: draining.signal,
      })
    await runner.start({
      hangMs: loopSettings.passHangMs,
      deploying: () => deployingSince(dataDir) !== null,
      // The normal stop, then exit 0: launchd's KeepAlive starts the server again, and the heartbeat excuses a marked exit 0.
      onHang: (hung) => {
        reportLine(
          'error',
          `watchdog: a ${hung.loop} pass has been in flight since ${hung.since}: ending the process, launchd starts it again`,
          'loop.pass_hung',
          { loop: hung.loop },
        )
        leaveWatchdogExit({ dataDir, home: leadSettings.home }, hung)
        hungExit = true
        // the lifecycle drains on a signal only, so the watchdog sends the server its own
        process.kill(process.pid, 'SIGTERM')
      },
    })
    // filed at once: a restart before self-watch's next pass would lose it
    if (hungPass && loopSettings.intervalMs.selfwatch > 0) void runner.runNow('selfwatch')
    // a deploy that changed the lead brief, a program or a hook restarted the server: the throughput review looks once at its rollout
    void reviewRollout()
  })
}

await main(Bun.env)
