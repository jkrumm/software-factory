import { type DepsThresholds, HYGIENE_DEFAULTS, type SignalRequest } from '@software-factory/contract'
import {
  figureNow,
  heldJudgments,
  isBusy,
  type LifecycleStep,
  planLifecycle,
} from '../../domains/hygiene/hygiene-lifecycle.ts'
import {
  againstDir,
  batchSignalText,
  batchSubject,
  batchTitle,
  checkAnswer,
  claimedProjects,
  judgmentBudget,
  judgmentKey,
  judgmentSection,
  nothingToRead,
  planHygiene,
  probeBudget,
  probeFiledCount,
  probeSection,
  rankProbeFindings,
  requestOf,
  resolveOwners,
  type OwnerRef,
  skipped,
  withClaims,
  NO_REF,
  type Section,
  type Swept,
} from '../../domains/hygiene/hygiene.ts'
import { applyFixes, FIX_CUT_WINDOW_MS, fixable, fixCut } from '../../domains/hygiene/hygiene-fixes.ts'
import { LEFT_OUT_MS, parkedSection, roundDue, type ParkedInput } from '../../domains/hygiene/hygiene-parked.ts'
import { REREAD_PROBES } from '../../domains/hygiene/hygiene-model.ts'
import { recurs } from '../../kernel/recurring-findings.ts'
import type {
  Checkout,
  DeclaredProbe,
  FixedReport,
  FixOptions,
  HygieneChecker,
  Landing,
  PlanRowsRead,
  Probe,
  Scope,
  SkippedProbe,
  SweepOptions,
  SweepReport,
} from '../../domains/hygiene/hygiene-model.ts'
import type { HygieneJudgment, HygienePassRecord } from '../../domains/hygiene/ports.ts'
import type { LoopReads, LoopStore } from './stores.ts'
import type { LoopFinding, Triaged } from '../../domains/intake/model.ts'
import { type DoctorReader, doctorMessage } from '../../domains/capacity/doctor.ts'
import type { CapacityStore } from '../../domains/capacity/ports.ts'
import { blockingHolds, unneededDoneRows } from '../../domains/planning/plan.ts'
import type { IssueReads, PlanningStore } from '../../domains/planning/ports.ts'
import type { WorkStore } from '../../domains/work/ports.ts'
import { isWork, watchOwnsRed } from '../../domains/planning/signals.ts'
import { repoTextOf, type StoredProject } from '../../domains/planning/sync.ts'
import type { DependencyHold, HygienePage, ProjectMember } from '@software-factory/contract/project'
import type { Clock } from '../../kernel/clock.ts'
import type { IdSource, IssueId } from '../../kernel/ids.ts'
import { key } from '../../kernel/keys.ts'
import { throwIfStopping, unlessStopped } from '../../kernel/pass-stop.ts'
import type { AgwPort } from '../../kernel/agw.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { recordIn } from '../issues.ts'
import { planViews } from '../planning-row-states.ts'
import { servedPlans } from '../served-plans.ts'
import type { IntakeError } from '../intake.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { readGate, type FinderGate } from './gate.ts'
import { type Ledger, settleClosed } from './ledger.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'
import { nameFrom } from '../../kernel/name.ts'

export interface HygieneDeps {
  uow: UnitOfWork<{
    loops: LoopStore
    loopReads: LoopReads
    planning: PlanningStore
    capacity: Pick<CapacityStore, 'queueStates'>
    work: WorkStore
    reads: IssueReads
  }>
  clock: Clock
  ids: IdSource
  checker: HygieneChecker
  /** the projects' own doctors: a red one skips the project's `check` probe with its lines as the reason; absent: none is asked */
  doctor?: DoctorReader
  agw: AgwPort
  /** intake's entry for a loop (`intake.api.file` with the finding): the finding's key decides a repeat, never its words */
  file(body: SignalRequest, finding: LoopFinding): Promise<Result<Triaged, IntakeError>>
  /** a project is swept in full (every probe, the document judgment) when its newest full pass is older than this */
  everyMs: number
  /** the cheap probes run again when the newest pass of any scope is older than this; 0 is off */
  dailyMs?: number
  /** writes one lifecycle step to its Issue; absent, the machine's events (`applyStep`). A seam for tests of the decisions. */
  apply?: (step: LifecycleStep, now: Date, reopens: number) => Promise<HygienePassRecord['lifecycle'][number] | null>
  /** the scripted fixes run (main.ts turns them on); absent or false: every finding is filed as before */
  fixes?: boolean
  /** a failed judgment is asked again this long on */
  retryMs: number
  /** only these projects (names or repo texts); null is every project with a `project.yaml` */
  repos: readonly string[] | null
}

export type HygienePass =
  | { due: false }
  | {
      due: true
      mode: 'full' | 'steady' | 'daily' | 'retry'
      record: HygienePassRecord
      filedNow: number
      overNow: number
    }

/** Why the `check` probe is skipped where the intake's check watch files the project's red default branch. */
const CHECKS_OWN_RED = "its red default branch is filed by the intake's check watch (an incident, healed when green)"
const BATCH_OWNS_RED =
  'its batch runs every test on the default branch and the checks watch files its red (project.yaml `batch`)'

const reasonOf = (error: IntakeError): string => ('detail' in error ? `${error.kind}: ${error.detail}` : error.kind)

/** What one tick adds to a record. */
interface Added {
  filed: HygienePassRecord['filed']
  overBudget: HygienePassRecord['overBudget']
  failed: HygienePassRecord['failed']
}

const nothingAdded = (): Added => ({ filed: [], overBudget: [], failed: [] })

/**
 * Applies one step of the lifecycle to its Issue and says what came of it (null: nothing to record). Every call is keyed by
 * what it does to which Issue, so a replayed pass changes nothing twice; the machine's own refusal (a lead has worked
 * on the Issue) turns a heal into a note, and anything else it refuses is named, never retried.
 */
async function applyStep(
  deps: HygieneDeps,
  step: LifecycleStep,
  now: Date,
  reopens: number,
): Promise<HygienePassRecord['lifecycle'][number] | null> {
  const issueId = step.issue as IssueId
  const done = (action: LifecycleStep['action'], why: string) => ({
    key: step.key,
    issue: step.issue,
    action,
    why,
    at: now,
  })
  // the keys are part of a note's identity: the keys that turn green on a later pass are a note of their own
  const record = (eventKey: string, event: Parameters<typeof recordIn>[2]['event']) =>
    deps.uow.run(({ work }) =>
      recordIn(work, deps, {
        issueId,
        key: key('hygiene', eventKey, step.issue, reopens, ...(eventKey === 'green' ? [step.keys.join(',')] : [])),
        event,
      }),
    )
  if (step.action === 'kept') return done('kept', step.why)
  if (step.action === 'reopened') {
    const reopened = await deps.uow.run(({ work }) =>
      recordIn(work, deps, {
        issueId,
        key: key('hygiene', 'reopened', step.issue, reopens + 1),
        event: { kind: 'reopened', payload: { reason: step.why.slice(0, 2000) }, actor: 'factory' },
      }),
    )
    if (!reopened.ok) return done('kept', `could not reopen: ${JSON.stringify(reopened.error).slice(0, 200)}`)
    // a replay answers with the stored event, whatever the machine decided then: only an applied one reopened it
    return reopened.value.event.result !== 'applied'
      ? done('kept', `the machine did not reopen it: ${reopened.value.event.detail ?? reopened.value.event.result}`)
      : done('reopened', step.why.split('\n')[0] ?? step.why)
  }
  const note = async () => {
    const noted = await record('green', {
      kind: 'noted',
      payload: { text: `Hygiene: ${step.why}`.slice(0, 2000) },
      actor: 'factory',
    })
    if (!noted.ok) return done('kept', `could not note: ${JSON.stringify(noted.error).slice(0, 200)}`)
    // the lead of this cycle was told on an earlier pass: nothing new reached it, so nothing is recorded
    return noted.value.result === 'replayed' ? null : done('noted', step.why)
  }
  if (step.action === 'noted') return note()
  const healed = await record('healed', {
    kind: 'closed',
    payload: { attempt: null, outcome: 'healed', reason: `Hygiene: ${step.why}`.slice(0, 2000) },
    actor: 'factory',
  })
  if (!healed.ok) return done('kept', `could not heal: ${JSON.stringify(healed.error).slice(0, 200)}`)
  // a lead has worked on it, or started between the read and the write: note it instead
  return healed.value.event.result === 'applied' ? done('healed', step.why) : note()
}

/**
 * File a pass's findings of one repo as one signal, one Issue, a section per finding. A filed, amended or repeat-dropped
 * outcome stands (an Issue carries it); any other drop is a failure of every key in it. Each key gets its own ledger row
 * (its class, its figure), so each is judged, healed and reopened by itself.
 */
async function fileBatch(
  deps: HygieneDeps,
  gate: FinderGate,
  input: { repoText: string; name: string; ref: string; sections: readonly Section[]; via?: string },
  added: Added,
): Promise<void> {
  const { sections } = input
  if (sections.length === 0) return
  // A security finding is an Issue of its own: a paused product starts it, and nothing beside it may ride along
  const secure = sections.filter((section) => section.security)
  if (secure.length > 0 && secure.length < sections.length) {
    await fileBatch(deps, gate, { ...input, sections: secure }, added)
    await fileBatch(deps, gate, { ...input, sections: sections.filter((section) => !section.security) }, added)
    return
  }
  // `via`: the project whose probe measured these findings, filed in the project that owns them (`name`, `repoText`)
  const swept: Swept = { repo: input.via ?? input.name, ref: input.ref }
  const title = batchTitle(sections, { repo: input.name, ref: input.ref })
  const filed = await deps.file(
    {
      from: `agent:${swept.repo}`,
      kind: 'request',
      title,
      name: sections.length === 1 ? nameFrom(title) : `${sections.length} hygiene findings`,
      text: batchSignalText(sections, swept),
      repo: input.repoText,
      probe: false,
    },
    { loop: 'hygiene', class: 'batch', subject: batchSubject(sections) },
  )
  if (!filed.ok) {
    const reason = reasonOf(filed.error).slice(0, 300)
    for (const section of sections) added.failed.push({ key: section.key, reason })
    return
  }
  const { outcome, detail } = filed.value
  const stands = outcome === 'filed' || outcome === 'amended' || (outcome === 'dropped' && detail === 'repeat')
  if (!stands) {
    const reason = `${outcome}: ${detail}`.slice(0, 300)
    for (const section of sections) added.failed.push({ key: section.key, reason })
    return
  }
  for (const section of sections) {
    added.filed.push({ key: section.key, title: section.title })
    const lost = await gate.record(filed.value.issue, section.key, input.repoText, {
      figure: section.figure,
      signal: filed.value.signal,
      at: deps.clock.now(),
      ...(section.security ? { security: true } : {}),
    })
    if (lost) added.failed.push({ key: section.key, reason: `finder not recorded: ${lost}`.slice(0, 300) })
  }
}

interface Target {
  /** the repo text intake and the checker know the project by */
  repoText: string
  name: string
  passId: string
  /** the project's reason for not running `make check` here (`hygiene.check: false`); absent runs it */
  skipCheck?: string
  /** the probes the project declares (`hygiene.probes`) */
  probes?: readonly DeclaredProbe[]
  /** the opt-in probes the project is swept for and nothing else (`hygiene.only`): no check, no judgment, no document read; absent is the whole catalogue */
  only?: readonly Probe[]
  /** a work repo: its `gh` calls run as the work account */
  work?: boolean
  /** every project a declared probe's finding line may name, by its name and by its repo text */
  owners?: ReadonlyMap<string, OwnerRef>
  /** the pages the judgment reads beside the Markdown documents (`hygiene.pages`) */
  pages?: readonly HygienePage[]
  /** the projects a page may be judged `against`, name to repo text: those with a project.yaml that are not work */
  readable: ReadonlyMap<string, string>
  /** the built-in probes the project opts out of (`hygiene.skip`) */
  skip?: readonly SkippedProbe[]
  /** the bar the `deps` refresh must clear: the catalogue's defaults, with the project's own keys over them */
  deps?: DepsThresholds
  /** the versions the project records as not taken (`hygiene.holds`) */
  holds?: readonly DependencyHold[]
  /** the finding keys the project keeps as they are (`hygiene.waive`); absent: none */
  waived?: ReadonlySet<string>
  /** the project's own `hygiene.idleAfterDays`; absent is the catalogue's */
  idleAfterDays?: number
  /** `hygiene.readme`: the repo sells, so its README is asked for a picture before the first command */
  readme?: 'sells'
  /** the member repos of a home project (`members`), read by the `dependabot` probe */
  members?: readonly ProjectMember[]
  /** the row states of the project's stored plan, for the `project` probe (`SweepOptions.plan`) */
  plan?: PlanRowsRead
  /** how the project's changes land (`ship`): a scripted fix pushes where the repo ships by push and merges a pull request where it ships by pull request */
  landing?: Landing
  /** the project's CI workflow file (`ciWorkflow`), the one the merge guard of a pull request judges */
  ciWorkflow: string
}

/**
 * Puts the trees of the projects the documents make claims about into the checkout and returns the documents to ask about
 * (`withClaims`); a project that cannot be exported is a failure of the pass record.
 */
async function claimedDocuments(
  deps: HygieneDeps,
  target: Target,
  checkout: Checkout,
  report: SweepReport,
  added: Added,
): Promise<Pick<SweepReport, 'stale' | 'slop'>> {
  const exported = new Set<string>()
  for (const project of claimedProjects(report)) {
    const repo = target.readable.get(project)
    const done =
      repo === undefined
        ? err(portError('refused', 'no project of that name may be read'))
        : await deps.checker.exportTree(checkout, repo, againstDir(project))
    throwIfStopping()
    if (done.ok) exported.add(project)
    else
      added.failed.push({
        key: 'against',
        reason: `${project}: ${done.error.kind}: ${done.error.detail}`.slice(0, 300),
      })
  }
  return withClaims(report, exported)
}

/**
 * The judgment over one checkout: asks `factory-hygiene` for the candidates the report names (none, or no budget left, is
 * `skipped`, final), checks the answer again and returns the findings that stand as sections for the pass's one Issue
 * (`sections`). Runs inside the checkout and never inside a transaction.
 */
async function judge(
  deps: HygieneDeps,
  gate: FinderGate,
  target: Target,
  checkout: Checkout,
  report: SweepReport,
  input: { probeFiled: number; attempt: number; held: ReadonlySet<string> },
  added: Added,
  sections: Section[],
): Promise<HygieneJudgment> {
  const documents = await claimedDocuments(deps, target, checkout, report, added)
  const request = requestOf({
    repo: target.repoText,
    cwd: checkout.path,
    ref: checkout.ref,
    report: documents,
    max: judgmentBudget(input.probeFiled),
  })
  if (!request) {
    const unread = added.failed.find((entry) => entry.key === 'against')
    // every document waited for another project's tree: asked again, not settled as "nothing to read"
    return unread
      ? { outcome: 'failed', attempts: input.attempt, judgedAt: deps.clock.now(), reason: unread.reason, findings: [] }
      : skipped(nothingToRead(report))
  }

  // No call starts after the stop, and at one the pass gives up the wait: the next boot sweeps again.
  throwIfStopping()
  const asked = await unlessStopped(
    deps.agw.run('hygiene', request, WORKFLOWS.hygiene.key(target.repoText, target.passId, input.attempt)),
  )
  const judgedAt = deps.clock.now()
  if (!asked.ok) {
    return {
      outcome: 'failed',
      attempts: input.attempt,
      judgedAt,
      reason: `${asked.error.kind}: ${asked.error.detail}`.slice(0, 300),
      findings: [],
    }
  }
  const checked = checkAnswer(asked.value, request)
  const swept: Swept = { repo: target.name, ref: checkout.ref }
  for (const finding of checked.findings) {
    // A document whose finding is an open Issue (or closed lately) is that Issue's life: not filed again.
    if (input.held.has(judgmentKey(finding)) || target.waived?.has(judgmentKey(finding))) continue
    // The model was asked already; a finding of a muted finder is named, not filed.
    if (!gate.allows(judgmentKey(finding), target.repoText)) {
      added.overBudget.push({ key: judgmentKey(finding), title: finding.title })
      continue
    }
    sections.push(judgmentSection(finding, swept))
  }
  for (const finding of checked.overBudget) {
    if (target.waived?.has(judgmentKey(finding))) continue
    added.overBudget.push({ key: judgmentKey(finding), title: finding.title })
  }
  for (const dropped of checked.rejected) {
    added.failed.push({ key: 'judgment', reason: `dropped "${dropped.title}": ${dropped.why}`.slice(0, 300) })
  }
  return {
    outcome: 'answered',
    attempts: input.attempt,
    judgedAt,
    reason: asked.value.reason,
    findings: checked.findings.filter((finding) => !target.waived?.has(judgmentKey(finding))),
  }
}

/**
 * A project's scripted fix, run once its start is stored: the start is stored before its check runs and its end after the fix
 * returned with no stop raised, so a fix the server's stop cut stays open and counts. A fix cut `fixCut` times in the last day
 * is not run: its keys are recorded as skipped with why, and their findings are filed as they stand.
 */
async function fixOnce(
  deps: HygieneDeps,
  input: {
    id: string
    repo: string
    checker: HygieneChecker
    checkout: Checkout
    report: SweepReport
    options: FixOptions
    now: Date
  },
): Promise<FixedReport> {
  const { checker } = input
  if (!checker.fix) return { report: input.report, fixes: [] }
  const keys = [...new Set(fixable(input.report.findings).map((finding) => finding.key))]
  if (!keys.length) return checker.fix(input.checkout, input.report, input.options)
  const unrun = (outcome: 'skipped' | 'failed', detail: string): FixedReport => ({
    report: input.report,
    fixes: keys.map((key) => ({ key, outcome, detail })),
  })
  const since = new Date(input.now.getTime() - FIX_CUT_WINDOW_MS)
  const open = await deps.uow.run(async ({ loops }) => ok(await loops.openFixStarts(input.repo, since)))
  if (!open.ok) return unrun('failed', 'not run: its starts of the last day could not be read')
  if (fixCut(open.value))
    return unrun(
      'skipped',
      `cut by the server's stop ${open.value} times in the last day with no fix returned since: not run again, filed as it stands`,
    )
  const started = await deps.uow.run(async ({ loops }) => {
    await loops.startFix(input.repo, input.id, input.now)
    return ok(undefined)
  })
  if (!started.ok) return unrun('failed', 'not run: its start could not be recorded')
  const fixed = await checker.fix(input.checkout, input.report, input.options)
  // the stop can answer a script as a failure: a pass the stop ended has not seen its fix end, so its start stays open
  throwIfStopping()
  // an end that is not recorded leaves the start open: the next pass counts it as a cut, never runs more than the limit
  await deps.uow.run(async ({ loops }) => {
    await loops.endFix(input.id, deps.clock.now())
    return ok(undefined)
  })
  return fixed
}

/**
 * Just before anything is filed: a sweep and its fixes can take minutes, and the default branch moves meanwhile (a lead that
 * picked up an Issue found its finding already gone: 2026-11-17 `agentsmd:imports`). When origin's default branch is no longer
 * the commit swept, the red findings of the cheap file-reading probes (`REREAD_PROBES`: `agentsmd` among them) are read again at
 * the new head and only what it still raises is filed; what it no longer raises reads green for the lifecycle. A checkout that
 * cannot be made keeps the first reading.
 */
async function readAgain(
  deps: HygieneDeps,
  target: Target,
  options: SweepOptions,
  checkout: Checkout,
  report: SweepReport,
): Promise<SweepReport> {
  const probes = REREAD_PROBES.filter((probe) => report.findings.some((finding) => finding.probe === probe))
  if (!probes.length) return report
  const head = await deps.checker.withCheckout(target.repoText, null, async (now) =>
    now.ref === checkout.ref ? null : deps.checker.sweep(now, { ...options, only: probes }),
  )
  if (!head.ok || !head.value) return report
  // the merge rule of a scripted fix's second run: a probe that did not end with a verdict keeps its first reading
  const merged = applyFixes({ report, rerun: head.value, fixes: [] })
  const keysOf = (from: SweepReport, probe: string): string =>
    from.findings
      .filter((finding) => finding.probe === probe)
      .map((finding) => finding.key)
      .sort()
      .join('\n')
  const sha = head.value.ref.slice(0, 7)
  // a re-read finding has no plan: the note a scripted fix put on the first reading's finding of that key goes with it
  const plans = new Map(report.findings.filter((finding) => finding.plan).map((finding) => [finding.key, finding.plan]))
  return {
    ...merged,
    findings: merged.findings.map((finding) =>
      !finding.plan && plans.get(finding.key) ? { ...finding, plan: plans.get(finding.key) } : finding,
    ),
    runs: merged.runs.map((run) =>
      probes.includes(run.probe) && keysOf(report, run.probe) !== keysOf(merged, run.probe)
        ? { ...run, detail: `${run.detail}; read again at ${sha} before filing` }
        : run,
    ),
  }
}

/** The report less the findings of the keys the project waives. */
const withoutWaived = (report: SweepReport, waived: ReadonlySet<string> | undefined): SweepReport =>
  waived?.size ? { ...report, findings: report.findings.filter((finding) => !waived.has(finding.key)) } : report

/** Files the weekly round of the repo (`hygiene-parked.ts`) when one is due and something is left over. */
async function fileRound(
  deps: HygieneDeps,
  gate: FinderGate,
  target: Target,
  ref: string,
  input: Omit<ParkedInput, 'leftOutSince'>,
  added: Added,
): Promise<void> {
  const now = deps.clock.now()
  if (!roundDue(input.issues, now)) return
  const read = await deps.uow.run(async ({ loops }) =>
    ok(
      input.overBudget.length
        ? await loops.leftOutSince(target.repoText, new Date(now.getTime() - LEFT_OUT_MS))
        : new Map<string, Date>(),
    ),
  )
  // a history that could not be read costs the left-out keys of this round, never the kept ones
  if (!read.ok) added.failed.push({ key: 'parked', reason: `${read.error.kind}: ${read.error.detail}`.slice(0, 300) })
  const section = parkedSection({ ...input, leftOutSince: read.ok ? read.value : new Map() })
  if (section && !gate.paused(target.repoText))
    await fileBatch(deps, gate, { ...target, ref, sections: [section] }, added)
}

/**
 * One sweep of one project: `planned` is how much of the catalogue the clock asks for, and a daily pass becomes a full one when
 * the repo is busy (`isBusy`). The findings already filed are looked at first (`planLifecycle`): a probe that ran green closes
 * or tells the Issue of a finding it no longer raises, a still-red finding of an Issue closed done reopens that Issue instead of
 * filing a second. The rest is filed through intake as before, then the document judgment (full passes only).
 */
async function sweepPass(
  deps: HygieneDeps,
  target: Target,
  now: Date,
  planned: { scope: Scope; lastFull: HygienePassRecord | null },
): Promise<Result<HygienePass, PortError>> {
  // One repo per tick: the class's verdict spans every repo, so a class held by other repos' Issues holds here too.
  const gated = await readGate(deps, { loop: 'hygiene', now })
  if (!gated.ok) return gated
  const gate = gated.value
  // The repo's own findings, and the keys its declared probes filed in the repos that own them: one lifecycle for both.
  const known = await deps.uow.run(async ({ loopReads }) => {
    const byKey = new Map((await loopReads.findingIssues(target.repoText)).map((entry) => [entry.key, entry]))
    for (const probe of target.probes ?? []) {
      const filedElsewhere = await loopReads.findingIssues(target.repoText, { keyPrefix: `probe:${probe.name}:` })
      for (const entry of filedElsewhere) byKey.set(entry.key, entry)
    }
    return ok([...byKey.values()])
  })
  if (!known.ok) return known
  const added = nothingAdded()
  const lifecycle: HygienePassRecord['lifecycle'] = []
  const fixes: HygienePassRecord['fixes'] = []
  const swept = await deps.checker.withCheckout(target.repoText, null, async (checkout) => {
    let { scope } = planned
    if (scope === 'daily' && planned.lastFull && planned.lastFull.ref !== NO_REF) {
      const commits = await deps.checker.commitsSince(checkout, planned.lastFull.ref)
      if (isBusy({ commits, lastFullAt: planned.lastFull.at, now })) scope = 'full'
    }
    const sweepOptions: SweepOptions = {
      skipCheck: target.skipCheck,
      probes: target.probes,
      skip: target.skip,
      ...(target.only ? { only: target.only } : {}),
      work: target.work,
      scope,
      deps: target.deps,
      holds: target.holds,
      idleAfterDays: target.idleAfterDays,
      readme: target.readme,
      pages: target.pages,
      plan: target.plan,
      ...(target.members ? { members: target.members } : {}),
    }
    let report = await deps.checker.sweep(checkout, sweepOptions)
    // A sweep or a fix the stop ended says nothing of the branch: nothing is healed, filed or recorded from it.
    throwIfStopping()
    // A finding with a script is fixed before anything is filed; the probe, run again, says what is still red.
    // none in a paused project: a script's fix is work started there
    if (deps.fixes && deps.checker.fix && !gate.paused(target.repoText)) {
      // no script acts on a waived finding; it is put back afterwards, so the lifecycle still reads it as red
      const kept = report.findings.filter((finding) => target.waived?.has(finding.key))
      const fixed = await fixOnce(deps, {
        id: target.passId,
        repo: target.repoText,
        checker: deps.checker,
        checkout,
        report: withoutWaived(report, target.waived),
        options: {
          sweep: sweepOptions,
          landing: target.landing ?? 'push',
          project: target.name,
          ciWorkflow: target.ciWorkflow,
        },
        now,
      })
      report = { ...fixed.report, findings: [...withoutWaived(fixed.report, target.waived).findings, ...kept] }
      fixes.push(...fixed.fixes.map((entry) => ({ ...entry, at: now })))
    }
    report = await readAgain(deps, target, sweepOptions, checkout, report)
    throwIfStopping()
    // whose each declared probe's finding is: its owner's, or this project's own when the owner is unknown
    report = {
      ...report,
      findings: resolveOwners({ findings: report.findings, owners: target.owners ?? new Map(), self: target.repoText }),
    }
    // In a paused product an advisory on an Issue that carries other findings is filed anew, on its own: that Issue stays held
    const sharedSecurity = new Set(
      report.findings
        .filter((finding) => finding.security && gate.paused(target.repoText))
        .map((finding) => finding.key),
    )
    const issues = known.value.filter(
      (entry) =>
        !sharedSecurity.has(entry.key) ||
        !known.value.some((other) => other.issue === entry.issue && other.key !== entry.key),
    )
    const plan = planLifecycle({
      red: report.findings,
      runs: report.runs,
      issues,
      now,
      swept: `${target.name} @ ${checkout.ref.slice(0, 7)}`,
      waived: target.waived,
    })
    // An advisory may reach an Issue filed before it (the key is not filed anew while one is open): the ledger row learns it
    const advised = report.findings.find((finding) => finding.security !== undefined)
    if (advised) {
      const marked = await deps.uow.run(async ({ loops }) =>
        ok(await loops.setFindingSecurity(target.repoText, advised.key, advised.security === true)),
      )
      if (!marked.ok)
        added.failed.push({ key: advised.key, reason: `security not recorded: ${marked.error.detail}`.slice(0, 300) })
    }
    // A fix that could not start now (no test slot in time) holds its finding back one pass: the next pass asks again. Its key
    // stays red for the lifecycle (green would heal its Issue), but a closed Issue is not reopened for a lead meanwhile.
    const deferred = new Set(fixes.filter((entry) => entry.outcome === 'deferred').map((entry) => entry.key))
    const isDeferred = (step: LifecycleStep): boolean => step.keys.some((stepKey) => deferred.has(stepKey))
    // what the Issues of earlier findings of this repo did: a key a run judged and did not raise is at 0. An Issue the lifecycle
    // reopens below is not judged: it is open again, and its verdict is the one of the close that ends it
    // (one whose fix is deferred is reopened or healed on a later pass: no verdict yet either)
    const reopened = new Set(plan.steps.filter((step) => step.action === 'reopened').flatMap((step) => step.keys))
    const settled = await settleClosed(deps, {
      loop: 'hygiene',
      repo: target.repoText,
      now,
      // a waived finding gets no verdict: the repo keeps it on purpose, which says nothing of the finder
      read: (row) =>
        reopened.has(row.key) || target.waived?.has(row.key)
          ? undefined
          : recurs(row.key)
            ? null
            : figureNow(report, row.key),
      // a finding with no figure (a document judgment) waits for the next full pass: its verdict is settled after the judgment below
      again: () => undefined,
    })
    // a ledger that could not be read costs the "last time" line and the verdicts of this pass, never the filing
    if (!settled.ok)
      added.failed.push({ key: 'ledger', reason: `${settled.error.kind}: ${settled.error.detail}`.slice(0, 300) })
    // the repos that own findings of this project's probes: their closed findings of those keys are judged by this run too
    const owning = new Set(
      [...known.value.map((entry) => entry.repo), ...report.findings.map((finding) => finding.owner)].filter(
        (repo): repo is string => repo !== undefined && repo !== target.repoText,
      ),
    )
    const elsewhereLedgers: Ledger[] = []
    for (const repo of owning) {
      const owned = await settleClosed(deps, {
        loop: 'hygiene',
        repo,
        now,
        read: (row) =>
          row.key.startsWith('probe:') && !target.waived?.has(row.key) ? figureNow(report, row.key) : undefined,
        // a judgment finding of that repo is settled by its own full pass
        again: () => undefined,
      })
      if (owned.ok) elsewhereLedgers.push(owned.value)
    }
    const lastTime = (key: string, figure: number): string | null =>
      settled.ok
        ? (settled.value.lastTime(key, figure) ??
          elsewhereLedgers.map((ledger) => ledger.lastTime(key, figure)).find((line) => line !== null) ??
          null)
        : null
    for (const step of plan.steps.filter((entry) => !isDeferred(entry))) {
      const reopens = known.value.find((entry) => entry.key === step.key)?.reopens ?? 0
      const applied = await (deps.apply ?? ((s, n, r) => applyStep(deps, s, n, r)))(step, now, reopens)
      // one Issue, one step: the record keeps a row per key, as the project page reads it
      if (applied) lifecycle.push(...step.keys.map((stepKey) => ({ ...applied, key: stepKey })))
    }
    // A muted finder is named before the budget counts: it does not use up a slot.
    const ranked = rankProbeFindings(
      report.findings.filter((finding) => !plan.suppress.has(finding.key) && !deferred.has(finding.key)),
    )
    const allowed = ranked.filter((finding) => {
      const repo = finding.owner ?? target.repoText
      if (gate.paused(repo) && !finding.security) return false
      return recurs(finding.key) || gate.allows(finding.key, repo, finding.security)
    })
    const { file } = probeBudget(allowed)
    const sections: Section[] = []
    const elsewhere = new Map<string, Section[]>()
    for (const finding of file) {
      const section = probeSection(finding, lastTime(finding.key, finding.count), finding.owner && target.name)
      if (finding.owner === undefined) sections.push(section)
      else elsewhere.set(finding.owner, [...(elsewhere.get(finding.owner) ?? []), section])
    }
    for (const finding of ranked) {
      if (!file.includes(finding)) added.overBudget.push({ key: finding.key, title: finding.title })
    }
    // the sweep promotes a steady pass to a full one when the repo has a fresh commit: what ran is what it recorded
    const judgment =
      (report.scope ?? scope) === 'full' && !target.only
        ? await judge(
            deps,
            gate,
            target,
            checkout,
            report,
            { probeFiled: file.length, attempt: 1, held: plan.suppress },
            added,
            sections,
          )
        : skipped(
            target.only
              ? 'the project is swept for its named probes only (hygiene.only)'
              : `a ${report.scope ?? scope} pass: the document judgment runs in the full pass`,
          )
    // A judgment finding has no figure: it is flat when the next full pass finds its key again, moved when it does not.
    if (judgment.outcome === 'answered') {
      // every document the answer raised: the findings filed, and the ones over the budget or held by the gate (named, not filed)
      const found = new Set([
        ...judgment.findings.map((finding) => judgmentKey(finding)),
        ...added.overBudget.map((entry) => entry.key).filter((key) => key.startsWith('judgment:')),
      ])
      const judged = await settleClosed(deps, {
        loop: 'hygiene',
        repo: target.repoText,
        now,
        read: () => undefined,
        again: (row) =>
          row.key.startsWith('judgment:') && !target.waived?.has(row.key) ? found.has(row.key) : undefined,
      })
      if (!judged.ok)
        added.failed.push({ key: 'ledger', reason: `${judged.error.kind}: ${judged.error.detail}`.slice(0, 300) })
    }
    // every finding of the pass, probe and judgment, is one signal and one Issue
    await fileBatch(deps, gate, { ...target, ref: report.ref, sections }, added)
    // a finding of a probe is filed in the project that owns it: one signal and one Issue per owner
    for (const [repoText, owned] of elsewhere) {
      const name = target.owners?.get(repoText)?.name ?? repoText
      await fileBatch(deps, gate, { repoText, name, via: target.name, ref: report.ref, sections: owned }, added)
    }
    if ((report.scope ?? scope) === 'full') {
      const judged = judgment.findings.map((finding) => ({ ...finding, key: judgmentKey(finding) }))
      const left = {
        steps: plan.steps,
        issues: known.value,
        overBudget: added.overBudget,
        red: report.findings,
        judged,
        waived: target.waived,
      }
      await fileRound(deps, gate, target, report.ref, left, added)
    }
    // the record holds nothing of a waived finding: it is not listed either
    return { report: withoutWaived(report, target.waived), judgment }
  })
  // A failure at a stop is the stop's: only a pass that finished is recorded.
  if (!swept.ok) throwIfStopping()
  // A checkout that cannot be made is recorded as a sweep that ran nothing: the project is asked again after `retryMs`, and
  // the projects behind it are not starved by one that fails on every tick.
  const record: HygienePassRecord = swept.ok
    ? {
        id: target.passId,
        repo: target.repoText,
        at: now,
        ref: swept.value.report.ref,
        report: swept.value.report,
        judgment: swept.value.judgment,
        ...added,
        lifecycle,
        fixes,
      }
    : {
        id: target.passId,
        repo: target.repoText,
        at: now,
        ref: NO_REF,
        report: { ref: NO_REF, scope: planned.scope, runs: [], findings: [], stale: [], slop: [] },
        judgment: skipped('no checkout'),
        filed: [],
        overBudget: [],
        failed: [{ key: 'checkout', reason: `${swept.error.kind}: ${swept.error.detail}`.slice(0, 300) }],
        lifecycle: [],
        fixes: [],
      }
  const recorded = await deps.uow.run(async ({ loops }) => {
    await loops.recordHygienePass(record)
    return ok(undefined)
  })
  if (!recorded.ok) return recorded
  const mode = swept.ok ? (swept.value.report.scope ?? planned.scope) : planned.scope
  return ok({ due: true, mode, record, filedNow: added.filed.length, overNow: added.overBudget.length })
}

async function retryPass(
  deps: HygieneDeps,
  target: Target,
  row: HygienePassRecord,
): Promise<Result<HygienePass, PortError>> {
  const gated = await readGate(deps, { loop: 'hygiene', now: deps.clock.now() })
  if (!gated.ok) return gated
  const gate = gated.value
  const known = await deps.uow.run(async ({ loopReads }) => ok(await loopReads.findingIssues(target.repoText)))
  if (!known.ok) return known
  const held = heldJudgments(known.value, deps.clock.now())
  const added = nothingAdded()
  const attempt = row.judgment.attempts + 1
  const sections: Section[] = []
  const probeFiled = probeFiledCount(row)
  const noRequest = !requestOf({
    repo: target.repoText,
    cwd: '-',
    ref: row.ref,
    report: row.report,
    max: judgmentBudget(probeFiled),
  })

  let judgment: HygieneJudgment
  if (noRequest) {
    judgment = skipped(nothingToRead(row.report))
  } else {
    const retried = await deps.checker.withCheckout(target.repoText, row.report.ref, (checkout) =>
      judge(deps, gate, target, checkout, row.report, { probeFiled, attempt, held }, added, sections),
    )
    if (!retried.ok) throwIfStopping()
    // A checkout that cannot be made counts as an attempt, or the same project would be retried every tick.
    judgment = retried.ok
      ? retried.value
      : {
          outcome: 'failed',
          attempts: attempt,
          judgedAt: deps.clock.now(),
          reason: `${retried.error.kind}: ${retried.error.detail}`.slice(0, 300),
          findings: [],
        }
    // the retry's findings are one Issue of their own
    await fileBatch(deps, gate, { ...target, ref: row.report.ref, sections }, added)
  }
  const record: HygienePassRecord = {
    ...row,
    judgment,
    filed: [...row.filed, ...added.filed],
    overBudget: [...row.overBudget, ...added.overBudget],
    failed: [...row.failed, ...added.failed],
  }
  const recorded = await deps.uow.run(async ({ loops }) => {
    await loops.updateHygieneJudgment(row.id, record)
    return ok(undefined)
  })
  if (!recorded.ok) return recorded
  return ok({ due: true, mode: 'retry', record, filedNow: added.filed.length, overNow: added.overBudget.length })
}

/** Plans a row of their own moves into folders, so no split is filed for them: the factory's takes rows from every track while it moves (plan row `ch-migrate-sf`). */
const SPLIT_BY_ITS_OWN_ROW: ReadonlySet<string> = new Set(['software-factory'])

/** The other projects whose `docs/plan.yaml` is the same file: an arena clone repeats its original's byte for byte. */
const twinsOf = (project: StoredProject, projects: readonly StoredProject[]): string[] =>
  projects
    .filter((p) => p.name !== project.name && !p.project.work && p.planSha !== null && p.planSha === project.planSha)
    .filter((p) => p.plan?.rows.length)
    .map((p) => p.name)
    .sort()

/** Whether the split of the project's plan file is filed (`PlanRowsRead.split`). A drain is the hold: a plan file is no slate plan, so it is never made later. */
async function splitOf(
  stores: Parameters<Parameters<HygieneDeps['uow']['run']>[0]>[0],
  project: StoredProject,
  all: readonly StoredProject[],
  now: Date,
): Promise<NonNullable<PlanRowsRead['split']>> {
  if (SPLIT_BY_ITS_OWN_ROW.has(project.name)) return { held: 'a plan row of its own splits it' }
  const { projects } = await stores.capacity.queueStates(now)
  if ((projects.get(repoTextOf(project)) ?? projects.get(project.name)) === 'drain')
    return { held: 'the project is drained' }
  return { twins: twinsOf(project, all) }
}

/**
 * The row states of the project's stored plan: the done rows nothing waits for and the held rows, over every project's plan
 * (an `after` may name another's), and the folder rows whose Issue closed. Undefined, and the plan is not judged: none is stored, or some project's plan does not parse, so its rows' `after` as they
 * stand are unknown and a row they wait for could read as unneeded.
 */
async function planRows(
  deps: HygieneDeps,
  project: StoredProject,
): Promise<Result<PlanRowsRead | undefined, PortError>> {
  return deps.uow.run(async (stores) => {
    const projects = await stores.planning.projects()
    if (projects.some((p) => p.planError)) return ok(undefined)
    const plans = await servedPlans(stores.planning)
    const own = plans.find((plan) => plan.project === project.name)
    if (!own) return ok(undefined)
    const views = await planViews(stores, deps.clock.now())
    const statuses = views.flatMap((view) => view.rows)
    const folder = new Set(own.written.flatMap((served) => (served.plan === null ? [] : [served.row.key])))
    return ok({
      project: project.name,
      split: await splitOf(stores, own.stored, projects, deps.clock.now()),
      closed: statuses
        .filter((s) => s.project === project.name && s.state === 'done' && folder.has(s.key))
        .map((s) => s.key),
      unneededDone: unneededDoneRows(project.name, plans, statuses),
      held: blockingHolds(project.name, plans, statuses),
    })
  })
}

/** Why the project's doctor says this host cannot run it, so its `check` probe is skipped instead of switched off; undefined: green, no doctor, or no reading. */
async function redDoctor(deps: HygieneDeps, project: StoredProject): Promise<string | undefined> {
  const command = project.project.doctor
  if (!deps.doctor || !command) return undefined
  const reading = await deps.doctor.read({ project: project.name, repo: project.repo, command })
  return reading && !reading.ok ? doctorMessage(project.name, reading) : undefined
}

/** The keys of the waivers that still hold: one with an `until` ends after that day by itself. */
const waivedKeys = (project: StoredProject, now: Date): ReadonlySet<string> => {
  const today = now.toISOString().slice(0, 10)
  return new Set(
    (project.project.hygiene.waive ?? [])
      .filter((entry) => entry.until === undefined || entry.until >= today)
      .map((entry) => entry.key),
  )
}

/**
 * Whether the pass sweeps a project: a committed one that is not work, as before, and any project whose file names probes under
 * `hygiene.only` (NL78). That file is the owner's own, so it is the signal that admits a work or host-local repo, for those
 * probes alone. A project on the defaults has no file and is never swept.
 */
const sweptProject = (project: StoredProject): boolean =>
  project.source !== 'defaults' &&
  (project.project.hygiene.only.length > 0 || (project.source === 'file' && !project.project.work))

/**
 * One tick of the hygiene loop: at most one project. A project with no pass in the last `everyMs` is swept (probes in a
 * throwaway checkout, then `factory-hygiene` over the documents the sweep picked); otherwise a project whose judgment failed
 * is judged again at the stored commit. Both file through intake, at most `MAX_SIGNALS_PER_PASS` findings a project and pass (one signal, a section each),
 * the rest named in the record. A checkout that fails on a full pass is recorded as a sweep with no runs, retried after `retryMs`.
 * A crash between filing and recording replays safely: intake's finding key turns a repeat into a note or a drop.
 */
export async function hygienePass(deps: HygieneDeps): Promise<Result<HygienePass, PortError>> {
  const now = deps.clock.now()
  const read = await deps.uow.run(async ({ loops, planning }) =>
    ok({ rows: await loops.hygienePasses(), projects: await planning.projects() }),
  )
  if (!read.ok) return read
  const projects = read.value.projects.filter(sweptProject)
  const owners = new Map<string, OwnerRef>(
    read.value.projects.flatMap((p) => {
      const ref = { repoText: repoTextOf(p), name: p.name }
      return [
        [p.name, ref],
        [ref.repoText, ref],
      ] as const
    }),
  )
  const byText = new Map(projects.map((p) => [repoTextOf(p), p]))
  // a page may be judged `against` a project that is not work: the ones swept for named probes alone are not offered
  const readable = new Map(projects.filter((p) => !isWork(p)).map((p) => [p.name, repoTextOf(p)]))
  const allowed =
    deps.repos === null
      ? null
      : projects.filter((p) => deps.repos?.includes(p.name) || deps.repos?.includes(repoTextOf(p))).map(repoTextOf)
  const work = planHygiene({
    projects: [...byText.keys()],
    rows: read.value.rows,
    now,
    everyMs: deps.everyMs,
    dailyMs: deps.dailyMs,
    retryMs: deps.retryMs,
    allow: allowed,
    idleAfterDays: (repo) => byText.get(repo)?.project.hygiene.idleAfterDays,
  })
  if (work.kind === 'none') return ok({ due: false })
  const project = byText.get(work.repo)
  if (!project) return err(portError('unreadable', `the project ${work.repo} is gone`))
  if (work.kind === 'retry') {
    return retryPass(
      deps,
      {
        repoText: work.repo,
        name: project.name,
        passId: work.row.id,
        ciWorkflow: project.project.ciWorkflow,
        readable,
        waived: waivedKeys(project, now),
      },
      work.row,
    )
  }
  const { hygiene } = project.project
  // A project that names probes under `hygiene.only` is swept for those alone: no check (so no doctor), no plan, no judgment.
  const only = hygiene.only.length > 0 ? hygiene.only : undefined
  // A red default branch is filed by one detector: the intake's check watch where CI can turn it red, the watch's batch read where a batch runs, this probe elsewhere.
  const skipCheck = !hygiene.check
    ? hygiene.reason
    : watchOwnsRed(project)
      ? project.project.batch !== undefined
        ? BATCH_OWNS_RED
        : CHECKS_OWN_RED
      : only
        ? undefined
        : await redDoctor(deps, project)
  const rows = only ? ok(undefined) : await planRows(deps, project)
  if (!rows.ok) return rows
  return sweepPass(
    deps,
    {
      repoText: work.repo,
      name: project.name,
      passId: deps.ids.next('hygiene'),
      skipCheck,
      probes: only ? undefined : hygiene.probes,
      only,
      work: isWork(project),
      owners,
      readable,
      pages: hygiene.pages,
      members: project.project.members,
      skip: hygiene.skip,
      holds: hygiene.holds,
      waived: waivedKeys(project, now),
      deps: {
        runtimeStaleDays: hygiene.deps?.runtimeStaleDays ?? HYGIENE_DEFAULTS.deps.runtimeStaleDays,
        behindRows: hygiene.deps?.behindRows ?? HYGIENE_DEFAULTS.deps.behindRows,
      },
      idleAfterDays: hygiene.idleAfterDays,
      readme: hygiene.readme,
      plan: rows.value,
      landing: project.project.ship.some((rule) => rule.via === 'pr') ? 'pr' : 'push',
      ciWorkflow: project.project.ciWorkflow,
    },
    now,
    {
      scope: work.kind === 'daily' || work.kind === 'steady' ? work.kind : 'full',
      lastFull: work.kind === 'daily' ? work.lastFull : null,
    },
  )
}

export const hygieneSummary = (pass: HygienePass): string => {
  if (!pass.due) return 'not due'
  const { record } = pass
  const what =
    pass.mode === 'retry'
      ? 'judged again'
      : pass.mode === 'daily'
        ? 'swept daily'
        : pass.mode === 'steady'
          ? 'swept steady'
          : 'swept'
  const lifecycle = ['healed', 'noted', 'reopened', 'kept']
    .map((action) => [action, record.lifecycle.filter((entry) => entry.action === action).length] as const)
    .filter(([, count]) => count > 0)
    .map(([action, count]) => `${action} ${count}`)
  const fixed = ['fixed', 'failed', 'skipped', 'deferred']
    .map((outcome) => [outcome, record.fixes.filter((entry) => entry.outcome === outcome).length] as const)
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => `fix ${outcome} ${count}`)
  return [
    `${what} ${record.repo} @${record.ref.slice(0, 7)}: filed ${pass.filedNow} finding(s) as one signal, ${pass.overNow} over budget; judgment ${record.judgment.outcome}`,
    ...lifecycle,
    ...fixed,
  ].join('; ')
}

/**
 * The watchdog's limit for a hygiene pass, above the sum of its own steps' limits: the sweep's probes (a `make check` of
 * 45 minutes among them), a scripted fix's check (100) and its landing (up to 135: 30 waiting for the window, 45 for CI, 60 with its checks only queued for a runner).
 */
const HYGIENE_HANG_MS = 5 * 3_600_000

/** The hygiene loop: its cadence, whether a change kicks it, and its limit for one pass. */
export const HYGIENE_LOOP = declareLoop({
  name: 'hygiene',
  leastMs: 15 * 60_000,
  hangMs: HYGIENE_HANG_MS,
})

/** Deterministic sweep of one project a tick (probes in a throwaway checkout), `factory-hygiene` over the documents it picks. */
export const hygieneLoop = (wiring: LoopWiring, deps: HygieneDeps): LoopSpec =>
  passLoop(wiring, {
    loop: HYGIENE_LOOP,
    pass: () => hygienePass(deps),
    problems: (pass) => (pass.due ? pass.record.failed.map((f) => `${f.key}: ${f.reason}`) : null),
    summary: hygieneSummary,
  })
