import { type Signal } from '@software-factory/contract'
import {
  type Alert,
  type ClosedIssue,
  type KeyedFinding,
  type OpenIssue,
  type Received,
  type RepoSignals,
  type Triaged,
} from '../domains/intake/model.ts'
import { quietUntil } from '../domains/intake/quiet.ts'
import {
  drillCaseOf,
  gate,
  groupOf,
  matchOpen,
  overlap,
  sameVersions,
  type Topology,
  workflowGroupOf,
} from '../domains/intake/rules.ts'
import { type IssueId } from '../kernel/ids.ts'
import { type Key } from '../kernel/keys.ts'
import { ok, type Result } from '../kernel/result.ts'
import { kindAttrs, reportLine } from '../kernel/telemetry.ts'
import { bumpNotBefore } from './bump-hold.ts'
import {
  type Decision,
  dropped,
  eventKeyOf,
  type IntakeError,
  isOpen,
  joinableIncident,
  loadIssue,
  openOfWorkflow,
  type Out,
  type IntakeDeps,
} from './intake-kit.ts'
import { type Alerts } from './intake-alerts.ts'
import { createEvidence } from './intake-evidence.ts'
import { type Signals } from './intake-signals.ts'
import { type Quarantine } from './intake-quarantine.ts'

/** The workflow sees the Issues closed this recently, so a restated ask can be answered "already covered". */
const SETTLED_WINDOW_MS = 24 * 60 * 60_000
const MAX_SETTLED = 20
const MAX_OPEN_SHOWN = 40

/** Taking a signal in: the gates, then the road its kind takes; the triage workflow decides amend or new for a person's ask and a `down`. */
export function createReceive(d: { deps: IntakeDeps; alerts: Alerts; signals: Signals; quarantine: Quarantine }) {
  const { deps } = d
  const { uow, clock, settings } = d.deps
  const { downIn, upIn, causeOwner } = d.alerts
  const { evidenceOf } = createEvidence(d.deps)
  const { eventIn, humanIn, findingIn, withoutFindings, coveringRun } = d.signals
  const { probeIn, outsideIn, fingerprintKnown } = d.quarantine

  /** The answer, or null when it is not there after `ms`: the call is not cancelled, only no longer waited for. */
  async function withinWait<T>(call: Promise<T>, ms: number): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms)
    })
    try {
      return await Promise.race([call, late])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * The workflow's call, outside any transaction: the open Issues and, for a `request`, those closed in the last day; null when
   * it did not answer. An `alert` is shown none: a red that comes after a close is its own fault until a lead has looked.
   * A cancelled Issue is never shown (`closedSince`), and a settled verdict naming an Issue that was not shown files anew.
   */
  async function askTriage(
    signal: Signal,
    open: readonly OpenIssue[],
    asked: 'request' | 'alert',
  ): Promise<Decision | null> {
    const closed =
      asked === 'request' && signal.repo
        ? await deps.openIssues.closedSince(
            signal.repo,
            new Date(clock.now().getTime() - SETTLED_WINDOW_MS),
            MAX_SETTLED,
          )
        : ok<ClosedIssue[]>([])
    // A closed bump of another version covers nothing: the ask names a version the closed Issue does not.
    const settled = closed.ok ? closed.value.filter((issue) => sameVersions(signal.title, issue.title)) : []
    // An open one of another version is no candidate either, whichever road asked.
    const candidates = open.filter((issue) => sameVersions(signal.title, issue.title))
    if (candidates.length === 0 && settled.length === 0) return null
    const answer = await withinWait(deps.triage.amendOrNew({ signal, candidates, settled }), settings.triageWaitMs)
    if (!answer?.ok) return null
    const { settled: covers, ...rest } = answer.value
    // An answer that names an Issue it was not shown files anew, as the adapter does for the same refusal.
    return covers && !settled.some((issue) => issue.id === covers) ? { ...rest, amend: null } : answer.value
  }

  /**
   * A `down` that no fingerprint-free road already handles (a replayed event, a subject with an open Issue or one
   * quiet after a close without a change, an open incident of its host, an open Issue of its check's workflow) goes to
   * the triage workflow, which may amend an open Issue; a closed one never covers it.
   */
  async function decideDown(
    r: Received,
    alert: Alert,
    info: RepoSignals,
    topology: Topology,
  ): Promise<Result<Decision | undefined, IntakeError>> {
    const { signal } = r
    const evKey = eventKeyOf(r) as Key
    const handled = await uow.run(async (s) => {
      if ((await s.intake.signalByKey(evKey)) || (await s.intake.seen(evKey))) return ok(true)
      const latest = await s.intake.latestSubject(signal.source, alert.subject)
      const issue = latest ? await loadIssue(s.work, latest.issueId) : null
      // quiet, or fired again after an `up` inside the quiet: a rule decides both
      if (issue && (isOpen(issue) || quietUntil(issue, clock.now()))) return ok(true)
      const workflowKey = workflowGroupOf(alert)
      if (workflowKey && (await openOfWorkflow(s, signal.source, workflowKey))) return ok(true)
      const groupKey = groupOf(topology, r, signal.repo as string, info.host)
      if (!groupKey) return ok(false)
      return ok((await joinableIncident(s, groupKey, clock.now(), settings.incidentWindowMs)) !== null)
    })
    if (!handled.ok) return handled
    if (handled.value) return ok(undefined)
    const open = await deps.openIssues.inRepo(signal.repo as string)
    if (!open.ok) return open
    // The version filter runs before the cap, so the cap counts only the open Issues that agree on the version.
    const agreeing = open.value.filter((issue) => sameVersions(signal.title, issue.title))
    return ok((await askTriage(signal, agreeing.slice(0, MAX_OPEN_SHOWN), 'alert')) ?? undefined)
  }

  /** Whether an agent's signal comes from the lead of an Issue of a project the factory knows: the Issue's own repo is its source. */
  async function sentByLead(signal: Signal, filer: IssueId | null): Promise<boolean> {
    if (signal.trust !== 'agent' || filer === null) return false
    const issue = await uow.run(async (s) => ok(await loadIssue(s.work, filer)))
    if (!issue.ok || !issue.value || signal.source !== `agent:${issue.value.repo}`) return false
    const home = await deps.projects.find(issue.value.repo)
    return home.ok && home.value !== null
  }

  /** A release's bump waits for its day; a read that fails files it unheld, as a filing is never lost to this. */
  async function holdOf(signal: Signal): Promise<Date | null> {
    if (!deps.bumps) return null
    const held = await bumpNotBefore({ bumps: deps.bumps, openIssues: deps.openIssues, clock }, signal)
    if (held.ok) return held.value
    reportLine('warn', `bump hold of ${signal.repo} failed`, 'bump.hold_failed', kindAttrs(held.error))
    return null
  }

  async function receive(r: Received, filer: IssueId | null = null, finding: KeyedFinding | null = null): Out<Triaged> {
    const { signal, alert } = r
    if (signal.trust === 'outside') {
      const where = signal.repo ? await deps.projects.find(signal.repo) : ok(null)
      if (!where.ok) return where
      if (where.value?.work) return ok(dropped('work_repo', `${signal.repo} is a work repo: it hears the owner only`))
      if (signal.probe) return uow.run(async (s) => probeIn(s, r))
      return uow.run(async (s) => outsideIn(s, r))
    }

    const found = signal.repo ? await deps.projects.find(signal.repo) : ok(null)
    if (!found.ok) return found
    // A work repo hears the owner, and the lead of an Issue speaks for him: its finding is filed or joined like any agent's.
    const byLead = found.value?.work === true && (await sentByLead(signal, filer))
    // The owner's project file opts a work repo into the hygiene loop's `hygiene.only` probes: the sweep of that repo itself
    // (`agent:<repo>`) is his signal (NL78). Another project's declared probe that names the repo as an owner is not.
    const optedIn =
      found.value?.work === true &&
      found.value.hygieneOnly === true &&
      finding?.loop === 'hygiene' &&
      signal.source === `agent:${found.value.name ?? found.value.repo}`
    const verdict = gate(signal, found.value, byLead, optedIn)
    if (!verdict.pass) return ok(dropped(verdict.detail, verdict.reason))
    if (signal.probe) return uow.run(async (s) => probeIn(s, r))
    if (finding && !alert) {
      return uow.run(async (s) => {
        await s.intake.lock(finding.key)
        return findingIn(s, r, finding, filer)
      })
    }
    const info = found.value as RepoSignals

    if (alert?.status === 'down' || alert?.status === 'up') {
      const topology = await deps.topology.load()
      if (!topology.ok) return topology
      const name = `subject:${signal.source}:${alert.subject}`
      const decided = alert.status === 'down' ? await decideDown(r, alert, info, topology.value) : ok(undefined)
      if (!decided.ok) return decided
      const decision = decided.value
      const owner = alert.status === 'down' ? await causeOwner(signal.source, alert.subject) : ok(null)
      if (!owner.ok) return owner
      const evidence = alert.status === 'down' ? await evidenceOf(signal.source, alert.subject) : undefined
      return uow.run(async (s) => {
        await s.intake.lock(name)
        return alert.status === 'down'
          ? downIn(s, r, alert, { info, topology: topology.value, decision, causeOwner: owner.value, evidence })
          : upIn(s, r, alert)
      })
    }
    if (alert) {
      return uow.run(async (s) => {
        await s.intake.lock(`subject:${signal.source}:${alert.subject}`)
        return eventIn(s, r, alert)
      })
    }

    // A person's or an agent's signal: amend an open Issue when the title clearly says so; otherwise the workflow sees
    // the open Issues and the ones closed in the last day, unless the fingerprint already settles it.
    // The Issue whose lead files this is never a candidate: its follow-up is work for others, not a note on itself.
    const inRepo = signal.repo ? await deps.openIssues.inRepo(signal.repo) : ok<OpenIssue[]>([])
    if (!inRepo.ok) return inRepo
    const others = inRepo.value.filter((issue) => issue.id !== filer)
    // An agent's words never land on an Issue a loop's finding filed: that Issue answers its own key.
    const kept = signal.trust === 'agent' ? await withoutFindings(others) : ok(others)
    if (!kept.ok) return kept
    // A drill's failure joins only an open Issue of its own case, and the workflow is never asked about it: with none, it files its own.
    const drill = drillCaseOf(signal.title)
    const ofCase = drill === null ? kept.value : kept.value.filter((issue) => drillCaseOf(issue.title) === drill)
    // An open bump of another version is no match and no candidate, as for a closed one: a side naming no version agrees.
    const open = ofCase.filter((issue) => sameVersions(signal.title, issue.title))
    const match = matchOpen(signal.title, open)
    let decision: Decision = { amend: match.kind === 'match' ? match.issue.id : null }
    // An agent that names the CI run an open checks Issue already fixes adds a note there, whatever its title or acceptance says.
    if (drill === null && signal.trust === 'agent') {
      const covering = await coveringRun(signal, kept.value)
      if (!covering.ok) return covering
      if (covering.value) decision = { amend: covering.value, fold: true }
    }
    if (drill === null && !decision.fold && match.kind !== 'match') {
      const known = await uow.run(async (s) => ok(await fingerprintKnown(s, r)))
      if (!known.ok) return known
      if (!known.value) {
        const ordered = open
          .map((issue) => ({ issue, score: overlap(signal.title, issue.title) }))
          .sort((a, b) => b.score - a.score || a.issue.id.localeCompare(b.issue.id))
          .slice(0, MAX_OPEN_SHOWN)
          .map((entry) => entry.issue)
        // An unanswered workflow files anew: a duplicate costs a note, a lost request costs the work.
        decision = (await askTriage(signal, ordered, 'request')) ?? decision
      }
    }
    const notBefore = await holdOf(signal)
    const answer = await uow.run(async (s) => {
      await s.intake.lock(`human:${signal.source}:${signal.fingerprint}`)
      return humanIn(s, r, decision, filer, notBefore)
    })
    // a release's bump signal: after the filing committed, so a failure leaves the Issue filed and the packet lists it
    if (answer.ok && answer.value.outcome === 'filed' && answer.value.issue)
      await deps.replaceBumps?.(answer.value.issue)
    return answer
  }

  return { receive }
}

export type Receive = ReturnType<typeof createReceive>
