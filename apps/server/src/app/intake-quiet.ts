import { MAX_TITLE_CHARS, whenWords } from '@software-factory/contract'
import { type Alert, type Received, type RepoSignals, type Triaged } from '../domains/intake/model.ts'
import { type SubjectRow } from '../domains/intake/ports.ts'
import {
  causeOwnerIn,
  movedBetween,
  QUIET_MS,
  QUIET_RULE,
  RETUNE_AFTER,
  RETUNE_WINDOW_MS,
  retuneTitle,
  unshipped,
} from '../domains/intake/quiet.ts'
import { type WorkStore } from '../domains/work/ports.ts'
import { type Issue } from '../domains/work/issue.ts'
import { type IssueId } from '../kernel/ids.ts'
import { ok } from '../kernel/result.ts'
import {
  closingReason,
  eventKeyOf,
  loadIssue,
  type Out,
  type Stores,
  triaged,
  type IntakeDeps,
  type Ledger,
} from './intake-kit.ts'

/** A closing note as the next Issue quotes it. */
const MAX_NOTE_CHARS = 2_000

/** What the lead or the owner wrote when the Issue closed. */
async function closingNote(work: WorkStore, id: IssueId): Promise<string> {
  return closingReason((await work.history(id)) ?? [])?.slice(0, MAX_NOTE_CHARS) ?? ''
}

/** The quiet after a close without a change, and what the Issue filed after it says. */
export function createQuiet(d: { deps: IntakeDeps; ledger: Ledger }) {
  const { deps } = d
  const { clock } = d.deps
  const { store } = d.ledger

  /**
   * A firing of a quiet subject: it raises the count and is stored as joined to the closed Issue. A source may say a
   * thing once (a monitor notifies on a change), so the firing is also kept pending until the quiet ends; an `up`
   * drops it.
   */
  async function stayQuiet(
    s: Stores,
    r: Received,
    alert: Alert,
    latest: SubjectRow,
    quiet: { issue: Issue; until: Date },
  ): Out<Triaged> {
    const now = clock.now()
    const { signal } = r
    await s.intake.touchSubject(latest.id, { at: now, upAt: null, repeat: true })
    await s.intake.insertPending({
      source: signal.source,
      subject: alert.subject,
      repo: signal.repo as string,
      received: r,
      rule: { when: QUIET_RULE, graceMs: 0, runbook: null, max: 0 },
      openedAt: now,
      dueAt: quiet.until,
      attempts: 0,
      results: [],
    })
    const stored = await store(s, r, eventKeyOf(r), 'amended', quiet.issue.id)
    const reason = `${quiet.issue.id} closed ${quiet.issue.outcome} without a change: quiet until ${whenWords(quiet.until)}`
    return ok(triaged('amended', 'repeat', quiet.issue.id, stored, reason))
  }

  /** The alert as filed after a close without a change: its text says the count and the closing note of the Issue before. */
  async function afterQuiet(
    s: Stores,
    r: Received,
    alert: Alert,
    latest: SubjectRow,
    before: Issue,
  ): Promise<Received> {
    const note = await closingNote(s.work, before.id)
    const said = [
      `It still fires after ${before.id} closed ${before.outcome} without a change; ${latest.repeats} more firings since that Issue was filed.`,
      note ? `Its closing note: ${note}` : 'It closed with no note.',
    ].join('\n')
    return { signal: { ...r.signal, text: [r.signal.text, said].filter(Boolean).join('\n\n') }, alert }
  }

  /**
   * Where a firing inside the quiet goes instead: the project the closing note names, when the Issue was another's. Once
   * a day, so two repos naming each other end in the quiet.
   */
  async function movesTo(
    s: Stores,
    source: string,
    subject: string,
    before: Issue,
    owner: RepoSignals | null,
  ): Promise<RepoSignals | null> {
    if (!owner || owner.repo === before.repo) return null
    const ids = await s.intake.openedBy(source, subject, new Date(clock.now().getTime() - QUIET_MS))
    const lastTwo: Issue[] = []
    for (const id of ids.slice(-2)) {
      const issue = await loadIssue(s.work, id)
      if (issue) lastTwo.push(issue)
    }
    return movedBetween(lastTwo) ? null : owner
  }

  /** The title (and repo) of a subject that keeps opening Issues nothing ships from; else the alert as it is. */
  async function retuned(s: Stores, r: Received, alert: Alert, owner: RepoSignals | null): Promise<Received> {
    const since = new Date(clock.now().getTime() - RETUNE_WINDOW_MS)
    const ids = await s.intake.openedBy(r.signal.source, alert.subject, since)
    if (ids.length < RETUNE_AFTER) return r
    const issues: Issue[] = []
    for (const id of ids) {
      const issue = await loadIssue(s.work, id)
      if (issue) issues.push(issue)
    }
    if (unshipped(issues) < RETUNE_AFTER) return r
    const title = retuneTitle(alert.subject).slice(0, MAX_TITLE_CHARS)
    return { ...r, signal: { ...r.signal, title, repo: owner?.repo ?? r.signal.repo } }
  }

  /**
   * The project the last closing note of the subject names as owner of the cause, when it is one an alert may file in.
   * Read before the filing transaction: the project list is a port with a transaction of its own.
   */
  async function causeOwner(source: string, subject: string): Out<RepoSignals | null> {
    const named = await deps.uow.run(async (s) => {
      const latest = await s.intake.latestSubject(source, subject)
      return ok(latest ? causeOwnerIn(await closingNote(s.work, latest.issueId)) : null)
    })
    if (!named.ok) return named
    if (!named.value) return ok(null)
    const found = await deps.projects.find(named.value)
    if (!found.ok) return found
    return ok(found.value && !found.value.work ? found.value : null)
  }

  return { stayQuiet, movesTo, afterQuiet, retuned, causeOwner }
}
