import type { Fault } from '@software-factory/contract'
import { hostTimeZone } from '../domains/capacity/away.ts'
import { type AutoNext, cureLines, lendLine, offerBecame } from '../domains/threads/traces.ts'
import type { Clock } from '../kernel/clock.ts'
import { ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { Threads } from './threads.ts'

/**
 * What the factory did by itself, left as lines in the chats it concerns (`domains/threads/traces.ts`). Read on a beat
 * beside the chats' wake-ups; each line has the event's own id, so a pass that runs again stores nothing.
 */

/** What became of an Issue put next, in the host's time; null: the offer still stands. */
export const offerNow = (issue: Parameters<typeof offerBecame>[0]): string | null => offerBecame(issue, hostTimeZone())

/** A read of what is broken and of the queue's own entries is too dear for every beat. */
const EVERY_MS = 60_000
/** An entry that ended longer ago than this is past telling. */
const PAST_MS = 24 * 3_600_000

export interface ThreadTracesDeps {
  clock: Clock
  events(since: Date): Promise<{ cures: AutoNext[]; lends: { project: string; since: Date }[] }>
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
        const { cures, lends } = await deps.events(new Date(now.getTime() - PAST_MS))
        const zone = hostTimeZone()
        return await deps.leave({
          machine: [
            ...cures.flatMap((cure) => cureLines(cure).map((line) => ({ ...line, repo: cure.repo }))),
            ...lends.map((stretch) => ({ ...lendLine(stretch, zone), repo: stretch.project })),
          ],
          faults: (await deps.faults(now)).map((fault) => ({
            id: fault.id,
            what: fault.what,
            since: new Date(fault.since),
            endedAt: fault.endedAt === null ? null : new Date(fault.endedAt),
            projects: fault.projects,
          })),
        })
      } catch (error) {
        return { ok: false, error: portError('unreadable', error instanceof Error ? error.message : String(error)) }
      } finally {
        running = false
      }
    },
  }
}
