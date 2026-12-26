import { DECISION_CLASSES } from '@software-factory/contract'
import { type DecisionId, type DecisionOption } from '../domains/checkpoints/decision.ts'
import { holdingOf, statusOf, type ChangedBy, type DecisionRecord } from '../domains/checkpoints/ports.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { kindAttrs, reportLine } from '../kernel/telemetry.ts'
import { splitDecided } from '../read/decided.ts'
import {
  type CheckpointDeps,
  type CheckpointError,
  type CheckpointResult,
  type CheckpointStores,
  type IssueMove,
  issueOf,
  moveOf,
} from './checkpoints.ts'
import type { NewIssueError, NewIssueInput, NewIssued } from './issue-new.ts'
import { noteIn } from './issue-owner.ts'

export interface ChangeDeps extends CheckpointDeps {
  /** files the Issue that undoes a closed Issue's work (`fileNewIssue`); absent, the change stays unfiled */
  fileChange?: (input: NewIssueInput) => Promise<Result<NewIssued, NewIssueError | PortError>>
}

export interface Changed {
  decision: DecisionRecord
  /** where the open Issue stands after the note; null for a confirmation or a closed Issue */
  issue: IssueMove | null
  /** what happened, in a line for whoever changed it */
  say: string
}

/** The changes one pass files. */
const PASS_LIMIT = 20

const sameWords = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

const optionOf = (decision: DecisionRecord, label: string): DecisionOption | undefined =>
  decision.form.options.find((option) => sameWords(option.label, label))

/** What stays of an option that was taken and cannot be taken back; empty for one that can. */
const staysOf = (decision: DecisionRecord, old: string): string => {
  const option = optionOf(decision, old)
  return option && !option.reversible
    ? `"${option.label}" cannot be taken back: what it cost stays (${option.cost}).`
    : ''
}

const noteOf = (question: string, now: string, old: string, note: string | null, stays: string): string =>
  [
    `He changes the answer to "${question}": ${now}, not ${old}.`,
    note ? `${note.replace(/\.+$/, '')}.` : '',
    stays,
    `Undo what followed from ${old} and go on.`,
  ]
    .filter(Boolean)
    .join(' ')

/** Takes back the standing word this Decision's answer gave (`--from-now-on`); false when it gave none that is open. */
async function endItsWord(
  checkpoints: CheckpointStores['checkpoints'],
  decision: DecisionRecord,
  at: Date,
  by: string,
): Promise<boolean> {
  const decisionClass = DECISION_CLASSES.find((name) => name === decision.form.class)
  if (!decisionClass) return false
  const { name } = await checkpoints.permissions.projectOf(decision.repo)
  const words = await checkpoints.permissions.openAnswers(name, decisionClass)
  const own = words.find((word) => word.sourceId === decision.id)
  return own ? checkpoints.permissions.withdraw(own.id, at, by) : false
}

/**
 * `factory decision change`: the owner (or his delegate) puts another option in place of an answered Decision's. The first
 * answer stays stored and the last change holds. The option that holds already is a confirmation: stored, told to nobody.
 * An open Issue's lead hears it as his word in one note, which wakes a sleeping one; a closed Issue's work is undone by an
 * Issue the factory files, right after and again by the pass if that call did not get there.
 */
export async function changeDecision(
  deps: ChangeDeps,
  input: { decisionId: DecisionId; option: unknown; note?: string | undefined; by?: ChangedBy },
): Promise<CheckpointResult<Changed>> {
  const asked = typeof input.option === 'string' ? input.option.trim() : ''
  if (asked === '') {
    return err({ kind: 'missing_field', fields: ['option'], detail: 'a change needs: option' })
  }
  const note = input.note?.trim() || null
  const by = input.by ?? 'owner'
  const written = await deps.uow.run<Changed & { filing: boolean }, CheckpointError>(async ({ work, checkpoints }) => {
    const decision = await checkpoints.lockDecision(input.decisionId)
    if (!decision) return err({ kind: 'not_found', what: 'Decision', id: input.decisionId })
    const status = statusOf(decision)
    const holding = holdingOf(decision)
    if (status !== 'answered' || holding === null) {
      return err({
        kind: 'invalid',
        detail:
          status === 'open'
            ? `${decision.id} has no answer yet: answer it with \`factory decision answer ${decision.id} "<option>"\``
            : `${decision.id} was withdrawn unanswered: there is nothing to change`,
      })
    }
    const option = optionOf(decision, asked)
    if (!option) {
      return err({
        kind: 'invalid',
        detail: `"${asked}" is no option of ${decision.id}: ${decision.form.options.map((o) => o.label).join(' | ')}`,
      })
    }
    const same = sameWords(option.label, holding)
    const issue = await issueOf(work, decision.issueId)
    if (!issue) return err({ kind: 'unknown_issue', issueId: decision.issueId })
    const changes = same ? decision.changes : decision.changes + 1
    const open = issue.state !== 'closed'
    // shipped and watched: its lead cannot ship again, so the pass files the change once the Issue closes
    // (a watch the steward deferred waits on a dependency and says so)
    const shipped = issue.state === 'watching' || (issue.wait?.reason === 'dependency' && issue.wait.watching === true)
    let move: IssueMove | null = null
    let told = decision.changeTold
    const stays = same ? '' : staysOf(decision, holding)
    if (!same && open && !shipped) {
      const noted = await noteIn(work, deps, {
        issueId: decision.issueId,
        text: noteOf(decision.form.question, option.label, holding, note, stays),
        actor: by,
        wake: true,
        call: `decision-change:${decision.id}:${changes}`,
      })
      if (!noted.ok) return noted
      const last = noted.value.woken ?? noted.value.noted
      if (last.result === 'refused' && noted.value.noted.result === 'refused') {
        return err({ kind: 'machine_refused', detail: noted.value.noted.event.detail ?? 'the note was refused' })
      }
      move = moveOf(last.issue, noted.value.noted.effects)
      told = option.label
    }
    // changed back before anyone was told or anything filed: what was built already is what holds
    const settled = !same && (!open || shipped) && sameWords(option.label, decision.changeTold ?? decision.answer ?? '')
    // the standing word his earlier answer gave says what no longer holds
    const ended = same ? false : await endItsWord(checkpoints, decision, deps.clock.now(), by)
    await checkpoints.changeDecision(decision.id, {
      to: option.label,
      at: deps.clock.now(),
      // a confirmation without a note keeps the one an unfiled change still has to carry
      note: same && note === null ? decision.changedNote : note,
      by,
      changes,
      told,
    })
    const stored = await checkpoints.decision(decision.id)
    if (!stored) throw new Error(`decision ${decision.id} vanished inside its own transaction`)
    const say = same
      ? `It goes on with ${option.label}, as before; nobody is told.`
      : settled
        ? `It goes on with ${option.label}, which is what was built: nothing is filed.`
        : shipped
          ? [
              `Issue ${issueNumber(decision.issueId)} has shipped: the factory files an Issue to get ${option.label}, not ${holding}, once it closes.`,
              stays,
            ]
              .filter(Boolean)
              .join(' ')
          : open
            ? [`Issue ${issueNumber(decision.issueId)} is told: ${option.label}, not ${holding}.`, stays]
                .filter(Boolean)
                .join(' ')
            : [`The factory files an Issue to get ${option.label}, not ${holding}.`, stays].filter(Boolean).join(' ')
    const word = ended ? ' The standing word it gave is taken back.' : ''
    return ok({ decision: stored, issue: move, say: `${say}${word}`, filing: !same && !open && !settled })
  })
  if (!written.ok) return written
  const { filing, ...changed } = written.value
  if (!filing) return ok(changed)
  const [filed] = await fileDecisionChanges(deps, [changed.decision.id])
  if (!filed) return ok({ ...changed, say: `${changed.say} The next pass files it.` })
  const after = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.decision(changed.decision.id)))
  if (!after.ok) return after
  return ok({
    ...changed,
    decision: after.value ?? changed.decision,
    say: `${changed.say} Filed as ${filed.issue}.`,
  })
}

/** The lead's Revert lines of the ships of an Issue. */
const revertLines = (history: readonly { kind: string; payload: unknown }[]): string[] =>
  history
    .filter((event) => event.kind === 'shipped')
    .flatMap((event) => (event.payload as { decided?: string[] }).decided ?? [])
    .filter((line) => splitDecided(line).revert !== null)

/**
 * Files the Issues the changed answers of closed Issues still owe, one per change (key `decision-change:<id>:<n>`, so a
 * crash between filing and marking files nothing twice). A filing that fails is reported and stays owed.
 */
export async function fileDecisionChanges(
  deps: ChangeDeps,
  only?: readonly DecisionId[],
): Promise<{ decision: DecisionId; issue: IssueId }[]> {
  const file = deps.fileChange
  if (!file) return []
  const owed = await deps.uow.run(async ({ work, checkpoints }) => {
    const found = await checkpoints.unfiledChanges(PASS_LIMIT)
    const picked = only ? found.filter((d) => only.includes(d.id)) : found
    return ok(
      await Promise.all(picked.map(async (decision) => ({ decision, history: await work.history(decision.issueId) }))),
    )
  })
  if (!owed.ok) {
    reportLine(
      'error',
      `decision changes could not be read: ${JSON.stringify(owed.error)}`,
      'checkpoints.change_failed',
      {
        ...kindAttrs(owed.error),
      },
    )
    return []
  }
  const out: { decision: DecisionId; issue: IssueId }[] = []
  for (const { decision, history } of owed.value) {
    const now = decision.changedTo
    const old = decision.changeTold ?? decision.answer
    if (now === null || old === null) continue
    const [was, is] = [optionOf(decision, old), optionOf(decision, now)]
    const reverts = revertLines(history ?? [])
    const stays = staysOf(decision, old)
    const filed = await file({
      repo: decision.repo,
      title: `${now}, not ${old}`,
      facts: {
        question: decision.form.question,
        [`was: ${old}`]: was?.leadsTo ?? old,
        [`now: ${now}`]: is?.leadsTo ?? now,
        ...(reverts.length > 0 ? { revert: reverts.join(' | ') } : {}),
        ...(decision.changedNote ? { 'his note': decision.changedNote } : {}),
        ...(stays ? { stays } : {}),
        decision: `${decision.id} of Issue ${issueNumber(decision.issueId)}`,
      },
      key: `decision-change:${decision.id}:${decision.changes}`,
      source: 'request',
      after: [],
      actor: decision.changedBy ?? 'owner',
    })
    if (!filed.ok) {
      reportLine(
        'error',
        `checkpoints: the change of ${decision.id} could not be filed: ${JSON.stringify(filed.error)}`,
        'checkpoints.change_failed',
        { ref: decision.id, ...kindAttrs(filed.error) },
      )
      continue
    }
    const marked = await deps.uow.run(async ({ checkpoints }) => {
      await checkpoints.markChangeFiled(decision.id, { told: now, issue: filed.value.issue.id })
      return ok(undefined)
    })
    if (marked.ok) out.push({ decision: decision.id, issue: filed.value.issue.id })
  }
  return out
}
