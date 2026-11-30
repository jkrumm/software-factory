import type { ProjectQueue } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'

/** A project's queue state as the Projects table and the project page both show it. Read-only SQL. */

/** from the least to the most restrictive: the one that applies to a project is the later of its own and the whole queue's */
const QUEUE_STATE_ORDER = ['run', 'pace', 'drain'] as const
const QueueScope = z.object({
  project: z.string(),
  state: z.enum(['run', 'pace', 'drain']),
  prio: z.number().int(),
  set_at: z.date(),
  set_by: z.enum(['owner', 'orchestrator']).nullable(),
  reason: z.string().nullable(),
})
/** Each project's queue state with the switch that applies to it (`ProjectQueue`); the whole queue's wins a tie. */
export async function readProjectQueues(sql: SQL): Promise<(name: string) => ProjectQueue> {
  const rows: unknown[] = await sql`
    SELECT project, state, prio, set_at, set_by, reason FROM factory.capacity_queue_states`
  const scopes = rows.map((raw) => QueueScope.parse(raw))
  const whole = scopes.find((row) => row.project === '')
  return (name) => {
    const own = scopes.find((row) => row.project === name)
    const byWhole = QUEUE_STATE_ORDER.indexOf(whole?.state ?? 'run') >= QUEUE_STATE_ORDER.indexOf(own?.state ?? 'run')
    const applies = byWhole ? whole : own
    const set = applies && applies.state !== 'run' ? applies : null
    return {
      state: applies?.state ?? 'run',
      prio: own?.prio ?? 0,
      whole: set !== null && byWhole,
      setAt: set ? set.set_at.toISOString() : null,
      setBy: set?.set_by ?? null,
      reason: set?.reason ?? null,
    }
  }
}
