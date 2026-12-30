import { holdsClaim } from '../domains/capacity/claims.ts'
import type { CapacityStore } from '../domains/capacity/ports.ts'
import { leadKey } from '../domains/leads/names.ts'
import { quiesceVerdict } from '../domains/leads/quiesce.ts'
import { DEFAULT_PROGRAM, type LeadAttempt, type QuiesceProcess } from '../domains/leads/ports.ts'
import { deriveSession, type SessionView } from '../domains/leads/session.ts'
import { key } from '../kernel/keys.ts'
import { ok, type Result } from '../kernel/result.ts'
import { type LeadDeps, loadIssue } from './leads.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The working directories of the slots granted now. A table that cannot be read is the error, never "no slots". */
export const heldSlotCwds =
  (uow: UnitOfWork<{ capacity: Pick<CapacityStore, 'slots'> }>) => async (): Promise<Result<string[]>> => {
    const rows = await uow.run(async ({ capacity }) => ok(await capacity.slots()))
    if (!rows.ok) return rows
    return ok(rows.value.flatMap((row) => (row.slot !== null && row.cwd ? [row.cwd] : [])))
  }

/** What runs for a lead: the mini's table for one on the mini, its container's for one on a lead host; null: not read. */
export async function processesOf(
  deps: LeadDeps,
  row: Pick<LeadAttempt, 'host'>,
  name: string,
  mini: () => Promise<QuiesceProcess[] | null>,
): Promise<QuiesceProcess[] | null> {
  if (row.host === null) return mini()
  const listed = await deps.terminals.contained?.(name)
  return listed?.ok ? listed.value : null
}

interface Candidate {
  row: LeadAttempt
  name: string
  view: SessionView
  waitSince: Date | null
  version: number
}

/**
 * Whether the lead still is as the look found it: the Issue moved nowhere, the mark stands as it stood, and nothing was typed
 * after the session's last event. A text typed since then started a turn that has not reported yet.
 */
async function unchanged(
  { work, leads }: Pick<Parameters<Parameters<LeadDeps['uow']['run']>[0]>[0], 'work' | 'leads'>,
  { row, version, view }: Candidate,
): Promise<boolean> {
  const loaded = await loadIssue(work, row.issueId)
  if (loaded?.issue.version !== version) return false
  const now = await leads.attempt(row.issueId, row.attempt)
  if (!now || (now.dormantAt === null) !== (row.dormantAt === null)) return false
  const lastTyped = (await leads.typedAt(row.issueId, row.attempt)).at(-1)
  return !lastTyped || lastTyped.getTime() <= (view.lastEventAt?.getTime() ?? 0)
}

/**
 * Ends a dormant lead's process. A container removed under its program says no `SessionEnd`, so for a lead on a lead host
 * the factory records the end itself: without it every pass would end the lead again.
 */
async function end(deps: LeadDeps, { row, name, view }: Candidate): Promise<boolean> {
  if (!(await deps.terminals.quiesce(name)).ok) return false
  if (row.host === null) return true
  const at = deps.clock.now()
  const recorded = await deps.uow.run(async ({ leads }) => {
    await leads.appendHook({
      issue: row.issueId,
      attempt: row.attempt,
      session: name,
      // once per quiet spell: a later wake reports events of its own
      fact: { key: key(name, 'pane_gone', view.lastEventAt?.getTime() ?? 0), kind: 'pane_gone', at, payload: {} },
      receivedAt: at,
    })
    return ok(undefined)
  })
  return recorded.ok
}

/**
 * Quiesces the leads whose Issue waits: a lead that waits for a person, a timer or another Issue needs no process, and a
 * `claude` of 200 to 290 MiB that idles for hours is memory the host counts as used. The factory ends it
 * (`terminals.quiesce`) and keeps the attempt, its worktree and its session id; the wake that ends the wait starts the
 * session again (`noteLead`) before it delivers what woke it. The rule is `quiesceVerdict`: a quiet session, no process in
 * its tree, no slot in its worktree, a wait that gave its claim up.
 *
 * Marked before it is ended: a pass that dies between the two finds the mark with the process still running and ends it.
 * One step of the lead tick, before the outbox. Another pass may wake or tell the same lead meanwhile, so each is ended under
 * its guard: a lead that is held is skipped, one that changed since the look is left alone. Returns how many were dormant.
 */
export async function quiesceLeads(deps: LeadDeps): Promise<number> {
  const ports = deps.quiesce
  if (!ports) return 0
  const now = deps.clock.now()
  const looked = await deps.uow.run(async ({ work, leads }) => {
    const waiting: Candidate[] = []
    const unfinished: Candidate[] = []
    for (const row of await leads.followed()) {
      if (!row.terminal) continue
      const loaded = await loadIssue(work, row.issueId)
      if (!loaded || loaded.issue.attempt !== row.attempt) continue
      const { state, wait } = loaded.issue
      if (state !== 'waiting' || !wait || holdsClaim(state, wait.reason)) continue
      const name = leadKey(row.issueId, row.attempt)
      const view = deriveSession(await leads.hookFacts(name))
      const candidate = {
        row,
        name,
        view,
        waitSince: loaded.history.find((record) => record.version === wait.since)?.at ?? null,
        version: loaded.issue.version,
      }
      // Dormant, yet its session never ended: the end of the last pass failed (a killed `claude` reports `SessionEnd`).
      if (row.dormantAt) {
        if (view.state !== 'gone') unfinished.push(candidate)
      } else if (
        view.state === 'idle' &&
        view.lastEventAt &&
        now.getTime() - view.lastEventAt.getTime() >= ports.afterMs
      )
        waiting.push(candidate)
    }
    return ok({ waiting, unfinished })
  })
  if (!looked.ok) return 0

  for (const candidate of looked.value.unfinished) {
    const { row, name } = candidate
    await deps.guard.tryHold(name, async () => {
      const same = await deps.uow.run(async (stores) => {
        if (!(await unchanged(stores, candidate))) return ok(false)
        // A wake that answered an error may still have started the session: its note's retry settles it.
        return ok(!row.dormantAt || !(await stores.leads.sentUntyped(row.issueId, row.attempt, row.dormantAt)))
      })
      if (!same.ok || !same.value) return
      // The claim a Decision wait took goes back first: a release that failed at the mark is tried again here.
      const released = await deps.claims.release({ issue: row.issueId, attempt: row.attempt })
      if (released.ok) await end(deps, candidate)
    })
  }
  if (looked.value.waiting.length === 0) return 0

  // Read once for all: a table and the slots are the host's, and a pass with nothing waiting never asks.
  const slots = await ports.slotCwds()
  // Slots that cannot be read say nothing of what runs: nothing is dormant on a guess.
  if (!slots.ok) return 0
  // The mini's table is read once for every lead on it, and not at all for a pass of hosted leads only.
  let table: Promise<QuiesceProcess[] | null> | undefined
  const mini = () => (table ??= ports.processes())
  let dormant = 0
  for (const candidate of looked.value.waiting) {
    const { row, name, view, waitSince } = candidate
    const processes = await processesOf(deps, row, name, mini)
    const verdict = quiesceVerdict({
      now,
      afterMs: ports.afterMs,
      session: name,
      waitingFree: true,
      waitSince,
      view,
      processes,
      helpers: deps.programTraits?.(row.program ?? DEFAULT_PROGRAM)?.helpers,
      worktree: row.worktreePath,
      slotCwds: slots.value,
    })
    if (!verdict.quiesce) continue
    const slept = await deps.guard.tryHold(name, async () => {
      // Marked only while the Issue still waits as it did: a wake since is not interrupted.
      const marked = await deps.uow.run(async (stores) => {
        if (!(await unchanged(stores, candidate))) return ok(false)
        await stores.leads.markDormant(row.issueId, row.attempt, deps.clock.now())
        return ok(true)
      })
      if (!marked.ok || !marked.value) return false
      // A lead a late note woke in its Decision wait took a claim for it: asleep again, it has no place to hold. A failed
      // release leaves the process running, which the next pass ends after the release (`unfinished`).
      const released = await deps.claims.release({ issue: row.issueId, attempt: row.attempt })
      if (!released.ok) return false
      return end(deps, candidate)
    })
    if (slept) dormant++
  }
  return dormant
}
