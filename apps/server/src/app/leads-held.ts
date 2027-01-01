import { leadKey, parseLeadKey } from '../domains/leads/names.ts'
import { DEFAULT_PROGRAM, type LeadAttempt } from '../domains/leads/ports.ts'
import { runsAChild } from '../domains/leads/quiesce.ts'
import { blockedAtStart, deriveSession } from '../domains/leads/session.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { recordHook } from './leads-hooks.ts'
import { processesOf } from './leads-quiesce.ts'
import { type LeadDeps, loadIssue } from './leads.ts'
import { hostDown } from './leads-silence.ts'

/** A turn open and silent this long, with nothing running in its tree, on an account whose window is closed is held at the wall, not working. */
export const HELD_AFTER_MS = 2 * 60_000

/**
 * A prompt submitted to an account that is out of window is refused by Claude Code before any answer: `UserPromptSubmit`
 * fires (a turn starts), the message goes back into the input box, and neither `Stop` nor `StopFailure` follows. The hooks
 * then show a turn that never ends, so the lead counts as working and nothing wakes it (a resumed lead's first message
 * is the usual case, issue 2414). A working lead whose turn has been silent for `HELD_AFTER_MS`, with no process in its
 * tree (a tool that runs is silent to the hooks too, and a move of the lead would end it), on an account that
 * capacity reads as closed and spent (its own limit reached, not only the ceiling the factory keeps below it) is recorded as the limit stop the hook missed: the same fact, so the Issue stalls as a `wall`
 * and the steward wakes it when the window opens (or moves it to an open account). Once per turn (the key carries it);
 * a turn that starts later clears the wall as any turn does. A lead of a program that never reports `limit_stop` runs on no
 * account's window (an OpenCode lead's account is only booked): it has no hook to miss and is never held. Returns how many
 * leads it recorded.
 */
export async function holdWalledLeads(deps: LeadDeps): Promise<number> {
  const now = deps.clock.now()
  const candidates = await deps.uow.run(async ({ work, leads }) => {
    const found: {
      row: LeadAttempt
      name: string
      account: string
      turns: number
      helpers: readonly string[] | undefined
    }[] = []
    for (const row of await leads.followed()) {
      if (!row.terminal || !row.account || hostDown(deps, row.host)) continue
      const traits = deps.programTraits?.(row.program ?? DEFAULT_PROGRAM)
      if (traits && !traits.events.includes('limit_stop')) continue
      const loaded = await loadIssue(work, row.issueId)
      if (loaded?.issue.state !== 'working' || loaded.issue.attempt !== row.attempt) continue
      const name = leadKey(row.issueId, row.attempt)
      const view = deriveSession(await leads.hookFacts(name))
      if (view.state !== 'working' || view.walled || !view.turnStartedAt) continue
      const quietFrom = Math.max(view.lastEventAt?.getTime() ?? 0, view.turnStartedAt.getTime())
      if (now.getTime() - quietFrom < HELD_AFTER_MS) continue
      found.push({ row, name, account: row.account, turns: view.turns, helpers: traits?.helpers })
    }
    return ok(found)
  })
  if (!candidates.ok || candidates.value.length === 0) return 0
  let held = 0
  for (const { row, name, account, turns, helpers } of candidates.value) {
    // Capacity is asked outside any transaction. No `since`: the newest reading decides, so a lead is never held on a window that is open.
    const window = await deps.windows.wall(account)
    if (!window.ok || !window.value.resetAt || window.value.resetAt <= now) continue
    // Closed is not refused: the factory keeps accounts below their limit (the weekly ceiling, the 5-hour maximum), and Claude
    // Code takes prompts up to it. A quiet turn there is a lead thinking, and holding it stalled a working lead every two minutes.
    const spent = await deps.windows.spent(account)
    if (!spent.ok || !spent.value) continue
    // Fresh, and last before the record: a table that cannot be read says nothing of what runs, so nothing is held on a guess.
    const processes = await processesOf(deps, row, name, async () => (await deps.processTable?.()) ?? null).catch(
      () => null,
    )
    if (!processes || runsAChild(processes, name, helpers)) continue
    const recorded = await recordHook(deps, {
      key: `${name}:limit_stop:${turns}:held`,
      session: name,
      kind: 'limit_stop',
      at: now.toISOString(),
      payload: { error: 'rate_limit', source: 'held' },
    })
    if (recorded.ok && recorded.value.recorded) held++
  }
  return held
}

/**
 * A turn open this long with no hook event and no transcript write is one whose end was never reported. Past the longest
 * foreground command timeout (2 h, after which a command goes to the background and the transcript is written), so a tool at
 * work does not read as silence. No process-tree check, unlike the wall: an OpenCode lead always runs a `serve` child, and
 * a wrong read costs only the steward's note.
 */
export const SILENT_TURN_MS = 3 * 60 * 60_000

/**
 * A lost `Stop` leaves a lead `working` for ever: the steward's idle path reads only a session whose turn ended, so nothing
 * nudges it and its Issue holds its chain (an OpenCode lead sat 25 h, Issue 4451). A working lead whose open turn has had
 * no hook event and no transcript write for `SILENT_TURN_MS` is recorded as the turn end the hooks missed, so the session
 * reads idle and the steward wakes it. Once per turn (the key carries it). A lead whose transcript cannot be read is left
 * alone, and so is one at the wall. Returns how many leads it recorded.
 */
export async function endSilentTurns(deps: LeadDeps): Promise<number> {
  const tails = deps.apiErrors?.tails
  if (!tails) return 0
  const now = deps.clock.now()
  const silent = (since: Date): boolean => now.getTime() - since.getTime() >= SILENT_TURN_MS
  const candidates = await deps.uow.run(async ({ work, leads }) => {
    const found: { name: string; transcript: string; turns: number }[] = []
    for (const row of await leads.followed()) {
      // a remote lead's transcript here is the copy of its last turn end: its age says nothing of the open turn
      if (!row.terminal || row.host !== null) continue
      const loaded = await loadIssue(work, row.issueId)
      if (loaded?.issue.state !== 'working' || loaded.issue.attempt !== row.attempt) continue
      const name = leadKey(row.issueId, row.attempt)
      const view = deriveSession(await leads.hookFacts(name))
      if (view.state !== 'working' || view.walled || !view.turnStartedAt || !view.transcriptPath) continue
      if (!silent(new Date(Math.max(view.lastEventAt?.getTime() ?? 0, view.turnStartedAt.getTime())))) continue
      found.push({ name, transcript: view.transcriptPath, turns: view.turns })
    }
    return ok(found)
  })
  if (!candidates.ok) return 0
  let ended = 0
  for (const { name, transcript, turns } of candidates.value) {
    const written = await tails.lastWrite(transcript)
    if (!written.ok || !written.value || !silent(written.value)) continue
    const recorded = await recordHook(deps, {
      key: `${name}:turn_ended:${turns}:silent`,
      session: name,
      kind: 'turn_ended',
      at: now.toISOString(),
      payload: { source: 'silent' },
    })
    if (recorded.ok && recorded.value.recorded) ended++
  }
  return ended
}

/**
 * Whether the background work a lead's last turn listed has ended without waking it: its program lists shells only
 * (`LeadProgram.backgroundIsProcess`), its process is on the table, and nothing runs below it or its helpers. An OpenCode
 * shell that is lost (killed with its group, its record dropped) reports no exit, so the plugin keeps listing it and the
 * steward would wait out the background threshold for work that is gone (Issue 5258). False for any program that may run
 * a task inside itself, a session that is not running, and a table that cannot be read: nothing is cleared on a guess.
 */
export async function backgroundEnded(deps: LeadDeps, lead: string): Promise<Result<boolean, PortError>> {
  const parsed = parseLeadKey(lead)
  if (!parsed || !deps.processTable) return ok(false)
  const row = await deps.uow.run(async ({ leads }) => ok(await leads.attempt(parsed.issue, parsed.attempt)))
  if (!row.ok) return row
  const traits = deps.programTraits?.(row.value?.program ?? DEFAULT_PROGRAM)
  if (!traits?.backgroundIsProcess) return ok(false)
  const processes = await deps.processTable().catch(() => null)
  if (!processes || !processes.some((proc) => proc.session === lead)) return ok(false)
  return ok(!runsAChild(processes, lead, traits.helpers))
}

/** Whether a lead's agent sits blocked in a terminal that saw no turn; a terminal that cannot be read is no answer. */
export async function blockedUnstarted(deps: LeadDeps, lead: string): Promise<Result<boolean, PortError>> {
  const found = await deps.terminals.find(lead)
  return found.ok ? ok(blockedAtStart(found.value)) : found
}
