import {
  HookEventBody,
  type HookEventAnswer,
  type StopCheck,
  type StopCheckBody,
  whenWords,
} from '@software-factory/contract'
import type { SpoolLine } from '@software-factory/contract/spool'
import { parseLeadKey } from '../domains/leads/names.ts'
import { deriveSession } from '../domains/leads/session.ts'
import { decideStop, reportedSince, sendBackMessage } from '../domains/leads/stop.ts'
import { memberOfKey } from '../domains/team/keep.ts'
import { threadOfSession } from '../domains/threads/thread.ts'
import { issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { leadKey as layoutKey, mirroredTranscript } from '../kernel/lead-layout.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { recordIn } from './issues.ts'
import { type LeadDeps, loadIssue, toPortError } from './leads.ts'

/** A lead on a lead host names its transcript by the container's path; the fact stores the mini's copy of it. */
function mirrored(
  deps: LeadDeps,
  lead: NonNullable<ReturnType<typeof parseLeadKey>>,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const path = payload.transcriptPath
  if (!deps.transcriptMirror || typeof path !== 'string') return payload
  const copy = mirroredTranscript(deps.transcriptMirror, layoutKey(issueNumber(lead.issue), lead.attempt), path)
  return copy ? { ...payload, transcriptPath: copy } : payload
}

/**
 * Stores one hook event of a lead's session and reacts to it in the same transaction, so a fact and the Issue event it
 * caused are both there or both not. The key (session, event, turn) makes a replay, from the socket or the spool, one
 * event. A team member's line goes to the team record (`memberHook`), the line of a chat's agent to its chat
 * (`threadHooks`); a line of any other session is dropped.
 *
 * Reactions: a turn that starts ends an `unreported` or `wall` stall of that attempt (`woken`), and a `limit_stop` is
 * a `wall` stall and marks its account limit-hit until the window it ran into resets (`windows.hit`). Nothing else the hooks say moves the Issue; the session's state is derived when read.
 */
export async function recordHook(deps: LeadDeps, line: SpoolLine): Promise<Result<HookEventAnswer, PortError>> {
  // The socket checks a line with this schema; a spool line gets the same check, so a row of a kind the reads cannot parse is never stored.
  if (!HookEventBody.safeParse(line).success) return ok({ recorded: false, reacted: null })
  const lead = parseLeadKey(line.session)
  const member = deps.memberHook ? memberOfKey(line.session) : null
  const thread = deps.threadHooks ? threadOfSession(line.session) : null
  // `pane_gone` and `runner_restarted` are the factory's own findings: a session never reports them.
  if ((!lead && !member && thread === null) || line.kind === 'pane_gone' || line.kind === 'runner_restarted')
    return ok({ recorded: false, reacted: null })
  const at = new Date(line.at)
  if (Number.isNaN(at.getTime())) return ok({ recorded: false, reacted: null })
  if (member && deps.memberHook) return deps.memberHook(member, line)
  if (thread !== null && deps.threadHooks) return deps.threadHooks.record(thread, line)
  if (!lead) return ok({ recorded: false, reacted: null })

  // A port is never called inside a transaction: the window is read first.
  let wall = 'the account hit its window'
  if (line.kind === 'limit_stop') {
    const account = await deps.uow.run(async ({ leads }) =>
      ok((await leads.attempt(lead.issue, lead.attempt))?.account ?? null),
    )
    if (account.ok && account.value) {
      // The wall is marked on the account first: the picker then leaves it out until the window resets, whatever a sample says.
      const hit = await deps.windows.hit(account.value, at)
      const window = hit.ok && hit.value.until ? null : await deps.windows.wall(account.value, new Date(line.at))
      const opens = hit.ok && hit.value.until ? hit.value.until : window?.ok ? window.value.resetAt : null
      if (opens) wall = `the account's window opens again at ${whenWords(opens)}`
    }
  }

  const received = deps.clock.now()
  const recorded = await deps.uow.run(async ({ work, leads }) => {
    const stored = await leads.appendHook({
      issue: lead.issue,
      attempt: lead.attempt,
      session: line.session,
      fact: { key: line.key, kind: line.kind, at, payload: mirrored(deps, lead, line.payload ?? {}) },
      receivedAt: received,
    })
    if (!stored) return ok<HookEventAnswer>({ recorded: false, reacted: null })
    const loaded = await loadIssue(work, lead.issue)
    if (!loaded || loaded.issue.attempt !== lead.attempt) return ok<HookEventAnswer>({ recorded: true, reacted: null })
    const { issue, history } = loaded

    if (line.kind === 'turn_started' && issue.state === 'waiting' && issue.wait) {
      const reason = issue.wait.reason
      if (reason !== 'unreported' && reason !== 'wall') return ok<HookEventAnswer>({ recorded: true, reacted: null })
      // A line replayed from before the stall says nothing about the stall.
      const began = history.find((record) => record.version === issue.wait?.since)
      if (began && at.getTime() <= began.at.getTime()) return ok<HookEventAnswer>({ recorded: true, reacted: null })
      const result = await recordIn(work, deps, {
        issueId: lead.issue,
        key: key('woken', lead.issue, issue.wait.since),
        event: {
          kind: 'woken',
          payload: { since: issue.wait.since, detail: 'the lead started a turn' },
          actor: 'factory',
        },
      })
      return result.ok ? ok<HookEventAnswer>({ recorded: true, reacted: 'woken' }) : result
    }
    if (line.kind === 'limit_stop' && issue.state === 'working') {
      const result = await recordIn(work, deps, {
        issueId: lead.issue,
        key: key('stalled', 'wall', lead.issue, lead.attempt, line.key),
        event: { kind: 'stalled', payload: { attempt: lead.attempt, cause: 'wall', detail: wall }, actor: 'factory' },
      })
      return result.ok ? ok<HookEventAnswer>({ recorded: true, reacted: 'stalled' }) : result
    }
    return ok<HookEventAnswer>({ recorded: true, reacted: null })
  })
  return recorded.ok ? recorded : err(toPortError(recorded.error))
}

/**
 * Whether a lead's stop is turned back, asked by the Stop hook before it records anything: a stop that is sent back is
 * no end, so the turn goes on. Sent back once per turn (`sendback:<session>:<turn>`); the stop after that is let through
 * and stalls nothing (the steward's idle path owns a lead that stays quiet). A chat's agent is asked about by its own rule
 * (`threadHooks`). Any other session that is no working lead's has nothing said to it.
 */
export async function stopCheck(
  deps: LeadDeps,
  session: string,
  input: StopCheckBody,
): Promise<Result<StopCheck, PortError>> {
  const thread = threadOfSession(session)
  if (thread !== null && deps.threadHooks) return deps.threadHooks.stopCheck(thread, input)
  const lead = parseLeadKey(session)
  const through: StopCheck = { sendBack: false, message: null }
  if (!lead) return ok(through)
  // a lead a quiet window holds parks: its turn ends with nothing to report
  if (await deps.claims.quiet?.(lead.issue)) return ok(through)
  const at = deps.clock.now()
  const checked = await deps.uow.run(async ({ work, leads, capacity }) => {
    const loaded = await loadIssue(work, lead.issue)
    if (!loaded) return ok(through)
    const { issue, history } = loaded
    const working = issue.state === 'working' && issue.attempt === lead.attempt
    if (!working || input.backgroundTasks) return ok(through)
    const row = await leads.attempt(lead.issue, lead.attempt)
    const view = deriveSession(await leads.hookFacts(session))
    const turn = view.turns
    if (!row?.startedAt || turn === 0 || !view.lastTurnAt) return ok(through)
    // told to end its turn for a drain: sending it back would start work on the host being emptied
    if (row.host !== null && (await capacity.drains()).some((drain) => drain.host === row.host)) return ok(through)

    // The first turn is the brief's; a later one is the factory's when a note was typed after the one before began.
    const typed = await leads.typedAt(lead.issue, lead.attempt)
    const factoryTurn =
      turn === 1 ||
      typed.some((when) => (!view.previousTurnAt || when > view.previousTurnAt) && when <= (view.lastTurnAt as Date))
    const sendbackKey = key('sendback', session, turn)
    const decision = decideStop({
      working,
      backgroundTasks: input.backgroundTasks,
      factoryTurn,
      reported: reportedSince(history, lead.attempt, view.lastTurnAt),
      sentBack: await leads.sentBack(sendbackKey),
    })
    if (decision === 'let_through') return ok(through)
    await leads.recordSendBack({ key: sendbackKey, issue: lead.issue, attempt: lead.attempt, turn, at })
    return ok<StopCheck>({ sendBack: true, message: sendBackMessage(lead.issue) })
  })
  return checked.ok ? checked : err(toPortError(checked.error))
}

/**
 * Stores a batch of spool lines: the replay's sink. A line the server refuses is skipped, one that fails to store stops
 * the batch, and what is thrown carries the failure's kind: the replay ends its pass on a database that is not there.
 */
export async function replayLines(deps: LeadDeps, lines: readonly SpoolLine[]): Promise<number> {
  let stored = 0
  for (const line of lines) {
    const result = await recordHook(deps, line)
    if (!result.ok)
      throw Object.assign(new Error(`spool line ${line.key}: ${result.error.detail}`), { kind: result.error.kind })
    if (result.value.recorded) stored++
  }
  return stored
}
