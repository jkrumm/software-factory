import {
  DRAIN_UNTIL_MAX_MS,
  PROJECT_PRIO_MAX,
  PROJECT_PRIO_MIN,
  type QueueState,
  type QueueStates,
  WHOLE_QUEUE,
} from '../domains/capacity/queue-state.ts'
import type { OwnerActor } from '../kernel/events.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'

/** Said with a drain that has neither a reason nor an end: it shows as "no reason given" and nothing ends it but a `run`. */
const DRAIN_BARE_NOTICE =
  'this drain has no reason and no end: it shows as "no reason given" and holds until someone sets run; add both with factory queue set drain --why "<reason>" --until <iso time>'

/** The end of a drain as a time: after `now` and at most a year ahead; a refusal names `until`. */
function drainEnd(until: string, now: Date): Result<Date, PortError> {
  const at = new Date(until)
  if (Number.isNaN(at.getTime()))
    return err(
      portError(
        'refused',
        `until must be an ISO time such as ${new Date(now.getTime() + 7 * 86_400_000).toISOString()}`,
      ),
    )
  if (at.getTime() <= now.getTime()) return err(portError('refused', 'until must be in the future'))
  if (at.getTime() - now.getTime() > DRAIN_UNTIL_MAX_MS)
    return err(portError('refused', 'until must be at most a year ahead'))
  return ok(at)
}

/**
 * Sets the state of a scope: the whole queue (`project` null) or one project, and keeps who set it (`by`), when, why and
 * until when; the reason is one line, null when blank. `until` ends a drain at that time and is for a drain only. A lifted
 * `drain` takes effect at the next pass. A drain with neither a reason nor an end is taken as it is, with a notice.
 */
export async function setQueueState(
  deps: PlanningDeps,
  input: { project: string | null; state: QueueState; by: OwnerActor; reason?: string | null; until?: string | null },
): Promise<Result<{ states: QueueStates; notice: string | null }, PortError>> {
  const reason = input.reason?.replace(/\s+/g, ' ').trim() || null
  const now = deps.clock.now()
  if (input.until && input.state !== 'drain') return err(portError('refused', 'until ends a drain: it is not for run'))
  const end = input.until ? drainEnd(input.until, now) : ok(null)
  if (!end.ok) return end
  const notice = input.state === 'drain' && reason === null && end.value === null ? DRAIN_BARE_NOTICE : null
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.setQueueState(input.project, input.state, { setAt: now, setBy: input.by, reason, until: end.value })
    return ok({ states: await capacity.queueStates(now), notice })
  })
}

/** Sets a project's priority, an integer in an Issue's range; its queue state stays as it is. */
export async function setProjectPrio(
  deps: PlanningDeps,
  input: { project: string; prio: number },
): Promise<Result<QueueStates, PortError>> {
  if (!Number.isInteger(input.prio) || input.prio < PROJECT_PRIO_MIN || input.prio > PROJECT_PRIO_MAX) {
    return err(
      portError('refused', `a project priority is a whole number from ${PROJECT_PRIO_MIN} to ${PROJECT_PRIO_MAX}`),
    )
  }
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.setProjectPrio(input.project, input.prio, deps.clock.now())
    return ok(await capacity.queueStates(deps.clock.now()))
  })
}

/** The switches that can hold one project: the whole queue's and its own. */
export const switchesFor = (states: QueueStates, project: string): QueueStates['switches'] =>
  new Map([...states.switches].filter(([name]) => name === WHOLE_QUEUE || name === project))

export async function getQueueStates(deps: PlanningDeps): Promise<Result<QueueStates, PortError>> {
  return deps.uow.run(async ({ capacity }) => ok(await capacity.queueStates(deps.clock.now())))
}
