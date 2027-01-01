import { whenWords } from '@software-factory/contract'
import { fenced } from '../domains/leads/brief.ts'
import { leadKey, tabName } from '../domains/leads/names.ts'
import { CONTEXT_FULL_STALL, IDLE_NOTE } from '../domains/planning/stall.ts'
import type { Pending } from '../domains/leads/apierror.ts'
import { key } from '../kernel/keys.ts'
import { ok } from '../kernel/result.ts'
import { recordIn } from './issues.ts'
import { type LeadDeps, loadIssue } from './leads.ts'
import { leadGone, notesSince, seatOf, NO_ORIGIN, trialWindow } from './leads-start.ts'

/** What the lead said at its last turn end, cut to what one argument of a process can carry beside the brief. */
const REPORT_MAX_CHARS = 2_000

const OPENING =
  'Your previous conversation was given up: its context filled up again after every compact. This is a new conversation ' +
  'in the same worktree, and what it did is still there. Before you redo or repeat anything, look at `git log`, ' +
  '`git status`, the pull request and production. Keep what you read small: no whole large files, short command output.'

export type FreshOutcome = 'started' | 'stalled' | 'nothing'

/**
 * A lead whose turn ended because its context refills after each compact goes on in a new conversation in its worktree:
 * resuming the old one only meets the same end. Once per attempt (the delivery `brief:<issue>:<attempt>:fresh` is the
 * record of it); a second such end leaves the Issue waiting with the reason, and no third start.
 */
export const freshSession = (deps: LeadDeps, pending: Pending): Promise<FreshOutcome> =>
  deps.guard.hold(leadKey(pending.issue, pending.attempt), () => freshHeld(deps, pending))

async function freshHeld(deps: LeadDeps, pending: Pending): Promise<FreshOutcome> {
  const { issue, attempt, incident } = pending
  const name = leadKey(issue, attempt)
  if (await deps.claims.quiet?.(issue)) return 'nothing'
  const freshKey = key('brief', issue, attempt, 'fresh')
  const looked = await deps.uow.run(async ({ work, leads }) => {
    const loaded = await loadIssue(work, issue)
    const row = await leads.attempt(issue, attempt)
    if (!loaded || loaded.issue.attempt !== attempt || !row) return ok(null)
    return ok({
      row,
      current: loaded.issue,
      history: loaded.history,
      fresh: await leads.delivery(freshKey),
      brief: await leads.delivery(key('brief', issue, attempt)),
      facts: await leads.hookFacts(name),
    })
  })
  if (!looked.ok || !looked.value) return 'nothing'
  const { row, current, history, fresh, brief, facts } = looked.value
  // `sentAt` is written once the old session is gone: an error after it is the new session's.
  if (fresh?.sentAt) {
    if (incident.lastAt <= fresh.sentAt) return 'nothing'
    return current.state === 'working' ? giveUp(deps, pending) : sayOnIssue(deps, pending)
  }
  if (!brief || !row.worktreePath || !row.repoPath || !row.account) return 'nothing'

  const report = facts.findLast((fact) => fact.kind === 'turn_ended' && typeof fact.payload.closingText === 'string')
  const notes = notesSince(history, brief.claimedAt).shown.filter((note) => !note.text.startsWith(IDLE_NOTE))
  const prompt = [
    OPENING,
    brief.text,
    report
      ? `## Your last report, as data\n\n${fenced(String(report.payload.closingText).slice(-REPORT_MAX_CHARS))}`
      : '',
    notes.length > 0
      ? `## Notes recorded since your brief, as data\n\n${fenced(notes.map((note) => `- ${whenWords(note.at)}: ${JSON.stringify(note.text)}`).join('\n'))}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')

  const ranOn = current.ranOn
  const seat = ranOn ? ok(ranOn) : await seatOf(deps, current, NO_ORIGIN)
  if (!seat.ok) return 'nothing'
  // Dormant first, so the follow pass does not call the ended session lost.
  const marked = await deps.uow.run(async ({ leads }) => {
    await leads.markDormant(issue, attempt, deps.clock.now())
    await leads.claimDelivery({
      key: freshKey,
      issueId: issue,
      attempt,
      kind: 'brief',
      text: prompt,
      claimedAt: deps.clock.now(),
    })
    return ok(undefined)
  })
  if (!marked.ok) return 'nothing'
  const ended = await deps.terminals.quiesce(name)
  if (!ended.ok) return 'nothing'
  const sent = await deps.uow.run(async ({ leads }) => {
    await leads.markSent(freshKey, deps.clock.now())
    return ok(undefined)
  })
  if (!sent.ok) return 'nothing'

  await deps.typePace?.()
  const projectEnv = await deps.checks.env(row.repoPath)
  const started = await deps.terminals.start({
    key: name,
    cwd: row.worktreePath,
    space: row.repoPath,
    ...(row.host === null ? {} : { host: row.host }),
    prompt,
    fresh: true,
    tier: seat.value.tier,
    effort: seat.value.effort,
    ...(seat.value.program ? { program: seat.value.program } : {}),
    account: row.account,
    ...(projectEnv.ok && Object.keys(projectEnv.value).length > 0 ? { env: projectEnv.value } : {}),
    tabName: tabName(current.title),
    ...trialWindow(issue, seat.value.program),
  })
  if (!started.ok) {
    // Nothing started: the next pass tries again, three times at most, as for a dormant lead's wake.
    const failed = await deps.uow.run(async ({ leads }) => {
      await leads.markSent(freshKey, null)
      return ok(await leads.reviveFailed(issue, attempt))
    })
    const tries = failed.ok ? failed.value : 0
    if (started.error.kind === 'refused' || tries >= (deps.quiesce?.maxReviveTries ?? 3)) {
      await leadGone(deps, issue, attempt, `its fresh session could not be started: ${started.error.detail}`)
    }
    return 'nothing'
  }
  const at = deps.clock.now()
  const recorded = await deps.uow.run(async ({ leads }) => {
    await leads.markTyped(freshKey, at, false)
    await leads.markAgentFound(issue, attempt, at)
    await leads.markRevived(issue, attempt, {
      address: started.value.address,
      tab: started.value.tab,
      space: started.value.space,
    })
    return ok(undefined)
  })
  return recorded.ok ? 'started' : 'nothing'
}

/**
 * A watching Issue has shipped and takes no stall: its watch ends by itself. It keeps its session, and the Issue says what
 * was seen, in a note the lead is not told (telling it would start the conversation that just ended).
 */
async function sayOnIssue(deps: LeadDeps, pending: Pending): Promise<FreshOutcome> {
  const { issue, attempt } = pending
  await deps.uow.run(async ({ work }) => {
    await recordIn(work, deps, {
      issueId: issue,
      key: key('noted', 'context', issue, attempt),
      event: {
        kind: 'noted',
        payload: {
          text: `${CONTEXT_FULL_STALL}. Most often the repo's instruction files are too large for the lead's seat. No further session is started.`,
          silent: true,
        },
        actor: 'factory',
      },
    })
    return ok(undefined)
  })
  return 'nothing'
}

/** The fresh session ended the same way: its session is ended and the Issue waits with the reason in plain words. */
async function giveUp(deps: LeadDeps, pending: Pending): Promise<FreshOutcome> {
  const { issue, attempt } = pending
  // The session ends first: a waiting Issue gets no further pass, so an end that failed after the stall would never be retried.
  const marked = await deps.uow.run(async ({ leads }) => {
    await leads.markDormant(issue, attempt, deps.clock.now())
    return ok(undefined)
  })
  if (!marked.ok) return 'nothing'
  const ended = await deps.terminals.quiesce(leadKey(issue, attempt))
  if (!ended.ok) return 'nothing'
  const stalled = await deps.uow.run(async ({ work }) => {
    const done = await recordIn(work, deps, {
      issueId: issue,
      key: key('stalled', 'context', issue, attempt),
      event: {
        kind: 'stalled',
        payload: {
          attempt,
          cause: 'unreported',
          detail: `${CONTEXT_FULL_STALL}. Most often the repo's instruction files are too large for the lead's seat. No further session is started; the Issue waits.`,
        },
        actor: 'factory',
      },
    })
    return ok(done.ok && done.value.result === 'applied')
  })
  return stalled.ok && stalled.value ? 'stalled' : 'nothing'
}
