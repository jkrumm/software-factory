import type { OwnerActor } from '../../kernel/events.ts'
import type { QuietWindow } from './quiet-window.ts'

/** `run`: admission decides. `drain`: no new lead (an incident passes a project's drain). */
export const QUEUE_STATES = ['run', 'drain'] as const
export type QueueState = (typeof QUEUE_STATES)[number]

const RESTRICTIVENESS: Record<QueueState, number> = { run: 0, drain: 1 }

/** A project's priority and an Issue's share one range. */
export const PROJECT_PRIO_MIN = -1000
export const PROJECT_PRIO_MAX = 1000

/** The key of the whole queue's switch among `switches`; no project is named so. */
export const WHOLE_QUEUE = ''

/** The longest a drain may be given to run: a year. */
export const DRAIN_UNTIL_MAX_MS = 366 * 24 * 3_600_000

/**
 * Who last set a scope's state, when, why and until when. `setBy` null: set before the factory recorded it. `until` null:
 * no end was given. `lapsed`: a drain whose `until` has passed; the state it reads as is `run`.
 */
export interface QueueSwitch {
  setAt: Date
  setBy: OwnerActor | null
  reason: string | null
  until: Date | null
  lapsed: boolean
  /** the product is paused (`isPaused`): nothing of it starts but a security fix; absent: it is not */
  paused?: boolean
}
/**
 * The scopes with a state set: global, and per project. No row is `run`. `prios`: the project priorities set (absent: 0).
 * `switches`: of each scope somebody set (`WHOLE_QUEUE` or the project), who, when and why.
 */
export interface QueueStates {
  global: QueueState
  projects: ReadonlyMap<string, QueueState>
  prios: ReadonlyMap<string, number>
  switches: ReadonlyMap<string, QueueSwitch>
  /** the quiet window that is set and not over (`quiet-window.ts`); null or absent: none */
  quiet?: QuietWindow | null
}

/**
 * The most restrictive state that applies to a project: its own and the global one. `project` is the project's name when its
 * own state is the one that applies (strictly more restrictive than the queue's); null when the queue's state does.
 */
export const effectiveScope = (states: QueueStates, project: string): { state: QueueState; project: string | null } => {
  const own = states.projects.get(project) ?? 'run'
  return RESTRICTIVENESS[own] > RESTRICTIVENESS[states.global]
    ? { state: own, project }
    : { state: states.global, project: null }
}
