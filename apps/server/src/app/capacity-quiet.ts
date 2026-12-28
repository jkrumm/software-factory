import { whenWords } from '@software-factory/contract'
import type { HostReader } from '../domains/capacity/ports.ts'
import { type QuietObservation, quietNext, quietPhase, type QuietWindow } from '../domains/capacity/quiet-window.ts'
import { leadKey } from '../domains/leads/names.ts'
import type { LeadStore } from '../domains/leads/ports.ts'
import { deriveSession } from '../domains/leads/session.ts'
import { projectOf } from '../domains/planning/sync.ts'
import { replay } from '../domains/work/machine.ts'
import { isStepHost } from '../kernel/step-hosts.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { ownerIn } from './capacity-slots.ts'
import type { PlanningStores } from './planning-deps.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface QuietDeps {
  uow: UnitOfWork<PlanningStores & { leads: LeadStore }>
  clock: { now(): Date }
  host: Pick<HostReader, 'load'>
}

/** The turns and test slots of the moment, told apart into the window's project and every other. */
async function observed(
  stores: PlanningStores & { leads: LeadStore },
  window: QuietWindow,
  now: Date,
): Promise<Omit<QuietObservation, 'load'>> {
  const projects = await stores.planning.projects()
  const seen = { otherTurn: false, otherSlot: false, ownRunning: false }
  for (const row of await stores.leads.followed()) {
    const history = await stores.work.history(row.issueId)
    if (history === null) continue
    const issue = replay(row.issueId, history)
    if (issue.state === 'closed' || issue.attempt !== row.attempt) continue
    const view = deriveSession(await stores.leads.hookFacts(leadKey(row.issueId, row.attempt)))
    // a lead at its account's limit holds its turn open and runs nothing
    const inTurn = view.state === 'working' && !view.walled
    if (projectOf(projects, issue.repo)?.name === window.project) seen.ownRunning ||= inTurn || view.backgroundTasks
    else seen.otherTurn ||= inTurn
  }
  for (const slot of await stores.capacity.slots()) {
    if (slot.slot === null || (slot.leasedUntil?.getTime() ?? 0) < now.getTime()) continue
    const own = ownerIn(projects, slot.cwd ?? undefined)?.name === window.project
    // a step on a step host does not load the mini
    if (own) seen.ownRunning = true
    else if (!isStepHost(slot.host)) seen.otherSlot = true
  }
  return seen
}

/**
 * One look at the quiet window, run before each admission pass: opens it early on a quiet host and ends it once its
 * project has nothing running (`quietNext`).
 */
export async function watchQuiet(deps: QuietDeps): Promise<Result<null, PortError>> {
  const now = deps.clock.now()
  const read = await deps.uow.run(async ({ capacity }) => ok((await capacity.queueStates(now)).quiet ?? null))
  if (!read.ok) return read
  if (quietPhase(read.value, now) === null) return ok(null)
  const load = await deps.host.load()
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const window = (await stores.capacity.queueStates(now)).quiet
    if (!window) return ok(null)
    const seen = await observed(stores, window, now)
    const next = quietNext(window, now, { ...seen, load: load.ok ? load.value : null })
    if (next === window) return ok(null)
    await stores.capacity.setQuietWindow(next)
    if (next.openedAt && !window.openedAt)
      reportLine(
        'warn',
        `quiet window of ${next.project} opened early, to ${whenWords(next.endsAt)}`,
        'capacity.quiet_opened',
      )
    if (next.endedAt)
      reportLine('warn', `quiet window of ${next.project} ended: nothing of it was running`, 'capacity.quiet_ended')
    return ok(null)
  })
}
