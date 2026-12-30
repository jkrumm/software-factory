import type { Fault } from '@software-factory/contract'
import type { Clock } from '../kernel/clock.ts'
import { ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { Threads } from './threads.ts'

/**
 * What is broken, left as lines in the chats it concerns (`domains/threads/traces.ts`). Read on a beat beside the chats'
 * wake-ups; each line has the event's own id, so a pass that runs again stores nothing.
 */

/** A read of what is broken is too dear for every beat. */
const EVERY_MS = 60_000

export interface ThreadTracesDeps {
  clock: Clock
  faults(now: Date): Promise<readonly Fault[]>
  leave: Threads['leave']
}

export function threadTraces(deps: ThreadTracesDeps) {
  let at = 0
  let running = false

  return {
    /** One at a time, at most once a minute. */
    async tick(): Promise<Result<number, PortError>> {
      const now = deps.clock.now()
      if (running || now.getTime() - at < EVERY_MS) return ok(0)
      running = true
      at = now.getTime()
      try {
        return await deps.leave(
          (await deps.faults(now)).map((fault) => ({
            id: fault.id,
            what: fault.what,
            since: new Date(fault.since),
            endedAt: fault.endedAt === null ? null : new Date(fault.endedAt),
            projects: fault.projects,
          })),
        )
      } catch (error) {
        return { ok: false, error: portError('unreadable', error instanceof Error ? error.message : String(error)) }
      } finally {
        running = false
      }
    },
  }
}
