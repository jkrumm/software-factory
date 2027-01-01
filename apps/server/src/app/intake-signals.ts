import { type Signal } from '@software-factory/contract'
import { type Alert, type KeyedFinding, type OpenIssue, type Received, type Triaged } from '../domains/intake/model.ts'
import { FINDING_PREFIX, drillCaseOf, runIdsOf, runOfUrl, statesAcceptance } from '../domains/intake/rules.ts'
import { type IssueId } from '../kernel/ids.ts'
import { settledLine } from '../kernel/judgments.ts'
import { type Key, key as keyOf } from '../kernel/keys.ts'
import { ok, type Result } from '../kernel/result.ts'
import {
  type Decision,
  closingReason,
  dropped,
  eventKeyOf,
  type IntakeError,
  isOpen,
  latestHeld,
  loadIssue,
  type Out,
  replayedOf,
  type Stores,
  triaged,
  type IntakeDeps,
  type Ledger,
  MAX_DISMISS_REASON,
} from './intake-kit.ts'
import { type Alerts } from './intake-alerts.ts'

/** What a signal that is no monitor does: a GitHub issue, a person's request, a loop's finding. */
export function createSignals(d: { deps: IntakeDeps; ledger: Ledger; alerts: Alerts }) {
  const { uow, clock, ids, settings } = d.deps
  const { note, store } = d.ledger
  const { fileNew } = d.alerts

  /**
   * The workflow named a recently closed Issue for the ask. The ask is filed anew all the same, its text saying which Issue
   * triage took it for, how that one closed and why: a lead looks there first, and nothing is dismissed on the workflow's word.
   */
  async function namingClosed(s: Stores, r: Received, closedId: IssueId): Promise<Received> {
    const issue = await loadIssue(s.work, closedId)
    const reason = closingReason((await s.work.history(closedId)) ?? [])?.slice(0, MAX_DISMISS_REASON)
    const how = issue?.outcome ? `closed ${issue.outcome}` : 'closed'
    const line = settledLine(closedId, how, reason)
    return { ...r, signal: { ...r.signal, text: [r.signal.text, line].filter(Boolean).join('\n\n') } }
  }

  /** A signal whose fingerprint an Issue still carries: not closed, or filed in the window. */
  async function repeatIn(
    s: Stores,
    r: Received,
    noteKey: (issue: IssueId) => Key,
    stateKey: Key | null,
  ): Promise<Result<Triaged, IntakeError> | null> {
    const now = clock.now()
    const match = await s.intake.latestByFingerprint(r.signal.source, r.signal.fingerprint)
    if (!match) return null
    const issue = await loadIssue(s.work, match.issueId)
    const recent = now.getTime() - match.filedAt.getTime() < settings.fingerprintWindowMs
    if (!issue || (!isOpen(issue) && !recent)) return null
    await s.intake.touchSubject(match.id, { at: now, upAt: match.upAt, repeat: true })
    if (!isOpen(issue)) return ok(dropped('repeat', `it repeats ${match.issueId}, closed within the window`))
    const noted = await note(s, issue.id, noteKey(issue.id), r, 'repeated')
    if (!noted.ok) return noted
    const stored = await store(s, r, stateKey, 'amended', issue.id)
    return ok(triaged('amended', 'repeat', issue.id, stored))
  }

  /**
   * An issue the repo's own Actions bot opened: its subject is the workflow, so one workflow's failures are one Issue. While
   * that Issue is open each further GitHub issue adds one note with the count and raises the subject's repeats; with none
   * open it is a new episode and files anew. A replay (the same GitHub issue polled again) is its first answer.
   */
  async function botIn(s: Stores, r: Received, alert: Alert, evKey: Key): Out<Triaged> {
    const { signal } = r
    const latest = await s.intake.latestSubject(signal.source, alert.subject)
    const issue = latest ? await loadIssue(s.work, latest.issueId) : null
    if (latest && isOpen(issue)) {
      // the filed one is the first occurrence, each repeat one more
      const count = latest.repeats + 2
      const noted = await note(
        s,
        issue.id,
        keyOf('noted', 'signal', signal.source, alert.subject, alert.event),
        r,
        `the same workflow failed again (${count} times now)`,
      )
      if (!noted.ok) return noted
      await s.intake.touchSubject(latest.id, { at: clock.now(), upAt: latest.upAt, repeat: true })
      const stored = await store(s, r, evKey, 'amended', issue.id)
      return ok(triaged('amended', 'repeat', issue.id, stored))
    }
    return fileNew(s, r, keyOf('filed', 'signal', signal.source, alert.subject, alert.event), {
      groupKey: null,
      writeback: false,
      admitted: null,
    })
  }

  async function eventIn(s: Stores, r: Received, alert: Alert): Out<Triaged> {
    const { signal } = r
    const evKey = eventKeyOf(r) as Key
    const prior = await s.intake.signalByKey(evKey)
    if (prior) return ok(replayedOf(prior))
    if ((alert.facts as { bot?: unknown } | null)?.bot === true) return botIn(s, r, alert, evKey)
    // One GitHub issue is one subject however often it is labelled: seen once, it is not filed again.
    if (await s.intake.latestSubject(signal.source, alert.subject))
      return ok(dropped('replayed', 'this subject was filed before'))
    const repeat = await repeatIn(s, r, (issue) => keyOf('noted', 'signal', signal.source, alert.subject, issue), evKey)
    if (repeat) return repeat
    const facts = alert.facts as { writeback?: unknown; admitted?: unknown } | null
    const filed = await fileNew(s, r, keyOf('filed', 'signal', signal.source, alert.subject), {
      groupKey: null,
      writeback: facts?.writeback === true,
      admitted: typeof facts?.admitted === 'string' ? facts.admitted : null,
    })
    if (filed.ok && filed.value.outcome === 'filed' && filed.value.detail === 'new') {
      // A held copy of the same subject became work by another road (its label): it is promoted.
      const held = await latestHeld(s.intake, signal.source, alert.subject)
      if (held?.state === 'held') await s.intake.setSignal(held.id, { state: 'promoted', issueId: filed.value.issue })
    }
    return filed
  }

  /**
   * `filer`: the Issue whose lead filed this; only a new Issue follows it, a joined one is left as it is. `notBefore`: a
   * new Issue starts no earlier.
   */
  async function humanIn(
    s: Stores,
    r: Received,
    decision: Decision,
    filer: IssueId | null,
    notBefore: Date | null = null,
  ): Out<Triaged> {
    const { signal } = r
    // The same words twice are one note (a replay); the same title with other text is a new one the lead must hear.
    const said = new Bun.CryptoHasher('sha256').update(signal.text).digest('hex').slice(0, 12)
    // A drill's failure is matched by its case alone (receive): a fingerprint would drop a case closed inside the window, and join one whose title differs by a digit.
    const repeat =
      drillCaseOf(signal.title) === null
        ? await repeatIn(
            s,
            r,
            (issue) => keyOf('noted', 'signal', signal.source, signal.fingerprint, issue, said),
            null,
          )
        : null
    if (repeat) return repeat
    // A lead at work reads a note as data and cannot tell whether new acceptance lines are its own: they are filed apart.
    let blocker: IssueId | null = null
    if (decision.amend && !decision.settled) {
      const issue = await loadIssue(s.work, decision.amend)
      if (isOpen(issue) && issue.attempt > 0 && statesAcceptance(signal.text) && !decision.fold) blocker = issue.id
      else if (isOpen(issue)) {
        const noted = await note(
          s,
          issue.id,
          keyOf('noted', 'signal', signal.source, signal.fingerprint, issue.id, said),
          r,
        )
        if (!noted.ok) return noted
        const stored = await store(s, r, null, 'amended', issue.id)
        // The amended Issue carries the fingerprint from now on: the same words again are a repeat, never asked again.
        await keepFingerprint(s, signal, issue.id)
        return ok(triaged('amended', 'matched', issue.id, stored))
      }
    }
    const id = ids.next('signal')
    const follows = signal.trust === 'agent' && filer ? await loadIssue(s.work, filer) : null
    const filing = decision.settled ? await namingClosed(s, r, decision.settled) : r
    const filedOut = await fileNew(s, filing, keyOf('filed', 'signal', id), {
      groupKey: null,
      stateKey: null,
      follows,
      notBefore,
    })
    if (!filedOut.ok || filedOut.value.outcome !== 'filed') return filedOut
    // The two touch the same work: the new one waits for the started one.
    if (blocker && filedOut.value.issue) {
      await s.planning.addEdge({
        issue: filedOut.value.issue,
        after: blocker,
        kind: 'after',
        source: 'signal',
        actor: 'factory',
        key: '',
        at: clock.now(),
      })
    }
    // A person's request has no subject row to match its fingerprint by next time: one is kept for it.
    if (!r.alert && filedOut.value.issue) await keepFingerprint(s, signal, filedOut.value.issue)
    return filedOut
  }

  /** The subject row a stateless signal is found by next time: its fingerprint, or a loop's finding key. */
  async function keepFingerprint(s: Stores, signal: Signal, issueId: IssueId, findingKey?: Key): Promise<void> {
    const now = clock.now()
    await s.intake.insertSubject({
      source: signal.source,
      subject: findingKey ?? signal.fingerprint,
      fingerprint: findingKey ? null : signal.fingerprint,
      issueId,
      groupKey: null,
      filedAt: now,
      lastSeen: now,
      repeats: 0,
      upAt: null,
      writeback: false,
      admitted: null,
    })
  }

  /**
   * A loop's finding is one subject, its key: an open Issue of that key takes it as a note, one filed within the window
   * and closed counts it as a repeat, else it is a new Issue. No text match and no workflow: the key alone decides, so a
   * finding is never folded into an Issue of another subject. A replay finds the amend it made by its key.
   */
  async function findingIn(s: Stores, r: Received, finding: KeyedFinding, filer: IssueId | null): Out<Triaged> {
    const { signal } = r
    const { key: findingKey, repeatWindowMs } = finding
    const now = clock.now()
    const keyed = await s.intake.latestSubject(signal.source, findingKey)
    // An Issue a loop filed before its findings carried a key has only its title's fingerprint row: while it is open it
    // is taken over once under the key (never one that already carries a key), so the first pass after the change notes it
    // instead of filing it twice.
    const adopted = keyed ? null : await s.intake.latestByFingerprint(signal.source, signal.fingerprint)
    const taken =
      adopted && (await s.intake.subjectsOfIssue(adopted.issueId)).some((row) => row.subject.startsWith(FINDING_PREFIX))
    const adoptable = adopted && !taken ? await loadIssue(s.work, adopted.issueId) : null
    if (adopted && isOpen(adoptable)) await keepFingerprint(s, signal, adoptable.id, findingKey)
    const match = keyed ?? (isOpen(adoptable) ? adopted : null)
    const issue = keyed ? await loadIssue(s.work, keyed.issueId) : adoptable
    if (match && isOpen(issue)) {
      const said = new Bun.CryptoHasher('sha256').update(signal.text).digest('hex').slice(0, 12)
      const amendKey = keyOf('amended', 'finding', findingKey, issue.id, said)
      const prior = await s.intake.signalByKey(amendKey)
      if (prior) return ok(replayedOf(prior))
      const noted = await note(s, issue.id, keyOf('noted', 'finding', findingKey, issue.id, said), r, 'repeated')
      if (!noted.ok) return noted
      await s.intake.touchSubject(match.id, { at: now, upAt: match.upAt, repeat: true })
      const stored = await store(s, r, amendKey, 'amended', issue.id)
      return ok(triaged('amended', 'repeat', issue.id, stored))
    }
    // A finding that names its own window counts it from the close; otherwise it is intake's, from the filing.
    const windowMs = repeatWindowMs ?? settings.fingerprintWindowMs
    const since = repeatWindowMs === undefined ? match?.filedAt : (issue?.closedAt ?? match?.filedAt)
    if (match && issue && since && now.getTime() - since.getTime() < windowMs) {
      await s.intake.touchSubject(match.id, { at: now, upAt: match.upAt, repeat: true })
      return ok(dropped('repeat', `it repeats ${match.issueId}, closed within the window`))
    }
    const filed = await fileNew(s, r, keyOf('filed', 'signal', ids.next('signal')), {
      groupKey: null,
      stateKey: null,
      loop: finding.loop,
      ...(finding.plan ? { plan: finding.plan } : {}),
      ...(finding.actor ? { actor: finding.actor } : {}),
      ...(finding.kind ? { kind: finding.kind } : {}),
      // The retro lead's finding is a lead's; the other loops that name an Issue (the steward) are not.
      follows: finding.loop === 'retro' && filer ? await loadIssue(s.work, filer) : null,
    })
    if (!filed.ok || filed.value.outcome !== 'filed' || !filed.value.issue) return filed
    await keepFingerprint(s, signal, filed.value.issue, findingKey)
    return filed
  }

  /** The open Issues a loop's finding filed are not an agent's to amend: each answers its own key alone. */
  async function withoutFindings(open: readonly OpenIssue[]): Out<OpenIssue[]> {
    return uow.run(async (s) => {
      const kept: OpenIssue[] = []
      for (const issue of open) {
        const subjects = await s.intake.subjectsOfIssue(issue.id)
        if (!subjects.some((row) => row.subject.startsWith(FINDING_PREFIX))) kept.push(issue)
      }
      return ok(kept)
    })
  }

  /**
   * The open Issue a checks source filed for a CI run the signal names: one of its checks carries that run's link. The
   * Issue is already on that red, so an agent's report of it is a note there, never an Issue of its own.
   */
  async function coveringRun(signal: Signal, open: readonly OpenIssue[]): Out<IssueId | null> {
    const runs = runIdsOf(`${signal.title}\n${signal.text}`)
    if (runs.length === 0) return ok(null)
    return uow.run(async (s) => {
      for (const issue of open) {
        const subjects = await s.intake.subjectsOfIssue(issue.id)
        if (!subjects.some((row) => row.source === 'checks')) continue
        for (const { facts } of await s.intake.alertFacts(issue.id)) {
          const url = (facts as { url?: unknown } | null)?.url
          const run = typeof url === 'string' ? runOfUrl(url) : null
          if (run !== null && runs.includes(run)) return ok(issue.id)
        }
      }
      return ok(null)
    })
  }

  return { eventIn, humanIn, findingIn, withoutFindings, coveringRun }
}

export type Signals = ReturnType<typeof createSignals>
