import {
  DRAIN_UNTIL_MAX_MS,
  PROJECT_PRIO_MAX,
  PROJECT_PRIO_MIN,
  type QueueState,
  type QueueStates,
  WHOLE_QUEUE,
} from '../domains/capacity/queue-state.ts'
import { QUIET_AHEAD_MAX_MS, type QuietWindow } from '../domains/capacity/quiet-window.ts'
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
  input: {
    project: string | null
    state: QueueState
    by: OwnerActor
    reason?: string | null
    until?: string | null
    paused?: boolean
  },
): Promise<Result<{ states: QueueStates; notice: string | null }, PortError>> {
  const reason = input.reason?.replace(/\s+/g, ' ').trim() || null
  const now = deps.clock.now()
  if (input.until && input.state !== 'drain') return err(portError('refused', 'until ends a drain: it is not for run'))
  const paused = input.paused === true
  if (paused && (input.state !== 'drain' || input.project === null))
    return err(
      portError(
        'refused',
        'paused goes with a drain of one project: factory queue set drain --project <name> --paused',
      ),
    )
  if (paused && input.until)
    return err(portError('refused', 'until does not go with paused: a pause has no end, factory queue set run ends it'))
  const end = input.until ? drainEnd(input.until, now) : ok(null)
  if (!end.ok) return end
  const notice = input.state === 'drain' && !paused && reason === null && end.value === null ? DRAIN_BARE_NOTICE : null
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.setQueueState(input.project, input.state, {
      setAt: now,
      setBy: input.by,
      reason,
      until: end.value,
      paused,
    })
    return ok({ states: await capacity.queueStates(now), notice })
  })
}

/**
 * Sets the quiet window (it replaces the one before) or clears it (`window` null). It starts after now and at most
 * `QUIET_AHEAD_MAX_MS` ahead, or now; the minutes are bounded by the contract.
 */
export async function setQuietWindow(
  deps: PlanningDeps,
  input: { window: { project: string; at: string; minutes: number; reason: string | null } | null; by: OwnerActor },
): Promise<Result<QueueStates, PortError>> {
  const now = deps.clock.now()
  const asked = input.window
  let window: QuietWindow | null = null
  if (asked) {
    const startsAt = asked.at === 'now' ? now : new Date(asked.at)
    const ahead = startsAt.getTime() - now.getTime()
    // a minute of grace for "now" typed a moment ago
    if (Number.isNaN(ahead) || ahead < -60_000 || ahead > QUIET_AHEAD_MAX_MS)
      return err(
        portError(
          'refused',
          `at must be now or an ISO time up to 30 days ahead, such as ${new Date(now.getTime() + 3_600_000).toISOString()}`,
        ),
      )
    window = {
      project: asked.project,
      startsAt,
      endsAt: new Date(startsAt.getTime() + asked.minutes * 60_000),
      setAt: now,
      setBy: input.by,
      reason: asked.reason?.replace(/\s+/g, ' ').trim() || null,
      openedAt: null,
      quietSince: null,
      ranAt: null,
      idleSince: null,
      endedAt: null,
    }
  }
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.setQuietWindow(window)
    return ok(await capacity.queueStates(now))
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
