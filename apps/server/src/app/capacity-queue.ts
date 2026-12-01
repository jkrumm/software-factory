import {
  PROJECT_PRIO_MAX,
  PROJECT_PRIO_MIN,
  type QueueState,
  type QueueStates,
  WHOLE_QUEUE,
} from '../domains/capacity/queue-state.ts'
import type { OwnerActor } from '../kernel/events.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'

/**
 * Sets the state of a scope: the whole queue (`project` null) or one project, and keeps who set it (`by`), when and why;
 * the reason is one line, null when blank. A lifted `drain` takes effect at the next pass.
 */
export async function setQueueState(
  deps: PlanningDeps,
  input: { project: string | null; state: QueueState; by: OwnerActor; reason?: string | null },
): Promise<Result<QueueStates, PortError>> {
  const reason = input.reason?.replace(/\s+/g, ' ').trim() || null
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.setQueueState(input.project, input.state, { setAt: deps.clock.now(), setBy: input.by, reason })
    return ok(await capacity.queueStates())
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
    return ok(await capacity.queueStates())
  })
}

/** The switches that can hold one project: the whole queue's and its own. */
export const switchesFor = (states: QueueStates, project: string): QueueStates['switches'] =>
  new Map([...states.switches].filter(([name]) => name === WHOLE_QUEUE || name === project))

export async function getQueueStates(deps: PlanningDeps): Promise<Result<QueueStates, PortError>> {
  return deps.uow.run(async ({ capacity }) => ok(await capacity.queueStates()))
}
