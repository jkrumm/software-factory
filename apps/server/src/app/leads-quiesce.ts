import { holdsClaim } from '../domains/capacity/claims.ts'
import type { CapacityStore } from '../domains/capacity/ports.ts'
import { leadKey } from '../domains/leads/names.ts'
import { quiesceVerdict } from '../domains/leads/quiesce.ts'
import { DEFAULT_PROGRAM, type LeadAttempt } from '../domains/leads/ports.ts'
import { deriveSession, type SessionView } from '../domains/leads/session.ts'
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

interface Candidate {
  row: LeadAttempt
  name: string
  view: SessionView
  waitSince: Date | null
  version: number
}

/**
 * Quiesces the leads whose Issue waits: a lead that waits for a person, a timer or another Issue needs no process, and a
 * `claude` of 200 to 290 MiB that idles for hours is memory the host counts as used. The factory ends it
 * (`terminals.quiesce`) and keeps the attempt, its worktree and its session id; the wake that ends the wait starts the
 * session again (`noteLead`) before it delivers what woke it. The rule is `quiesceVerdict`: a quiet session, no process in
 * its tree, no slot in its worktree, a wait that gave its claim up.
 *
 * Marked before it is ended: a pass that dies between the two finds the mark with the process still running and ends it.
 * One step of the lead tick, before the outbox, so a wake never meets a lead half dormant. Returns how many were dormant.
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

  for (const { row, name } of looked.value.unfinished) {
    // The claim a Decision wait took goes back first: a release that failed at the mark is tried again here.
    const released = await deps.claims.release({ issue: row.issueId, attempt: row.attempt })
    if (released.ok) await deps.terminals.quiesce(name)
  }
  if (looked.value.waiting.length === 0) return 0

  // Read once for all: a table and the slots are the host's, and a pass with nothing waiting never asks.
  const slots = await ports.slotCwds()
  // Slots that cannot be read say nothing of what runs: nothing is dormant on a guess.
  if (!slots.ok) return 0
  const processes = await ports.processes()
  let dormant = 0
  for (const candidate of looked.value.waiting) {
    const { row, name, view, waitSince, version } = candidate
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
    // Marked only while the Issue still waits as it did: a wake since is not interrupted.
    const marked = await deps.uow.run(async ({ work, leads }) => {
      const loaded = await loadIssue(work, row.issueId)
      if (!loaded || loaded.issue.version !== version) return ok(false)
      await leads.markDormant(row.issueId, row.attempt, deps.clock.now())
      return ok(true)
    })
    if (!marked.ok || !marked.value) continue
    // A lead a late note woke in its Decision wait took a claim for it: asleep again, it has no place to hold. A failed
    // release leaves the process running, which the next pass ends after the release (`unfinished`).
    const released = await deps.claims.release({ issue: row.issueId, attempt: row.attempt })
    if (!released.ok) continue
    const ended = await deps.terminals.quiesce(name)
    if (ended.ok) dormant++
  }
  return dormant
}
