import type { SQL } from 'bun'
import { holdKindOf, pulseStateOf } from '@software-factory/contract'
import { IDLE_DEAD_MS, type IdleFacts } from './health.ts'
import type { QueueReasons } from './flow.ts'

/** Queue reasons that end without a person (the clock, the host's own doctor or boot), so work held by them is not a stopped factory. */
const ENDS_BY_ITSELF: ReadonlySet<string> = new Set(['window', 'doctor', 'boot'])

/**
 * How many queued Issues are ready as the Pulse says (not held by a switch, a date, a chain or a Spec) and not held only by
 * a reason that ends by itself. An Issue with no queue reason is ready: nothing keeps it out.
 */
export function readyCount(queued: readonly string[], queue: QueueReasons): number {
  return queued.filter((id) => {
    const kind = holdKindOf(queue.get(id))
    return (
      pulseStateOf({ state: 'queued', queueKind: kind }) === 'ready' && !(kind !== null && ENDS_BY_ITSELF.has(kind))
    )
  }).length
}

/**
 * The facts the dead-man judges (`judgeIdle`): how many Issues are ready, and when a lead last started, an Issue shipped or a
 * lead was woken within the dead-man window. The queue costs a whole capacity view, so it is asked for only when nothing moved
 * in the window; a move leaves `ready` uncounted. A null queue: the capacity read gave no reasons, so what is ready is unknown.
 */
export async function readIdleFacts(
  sql: SQL,
  input: { now: Date; queue: () => Promise<QueueReasons | null> },
): Promise<IdleFacts | null> {
  const since = new Date(input.now.getTime() - IDLE_DEAD_MS)
  const moved: { at: Date | null }[] = await sql`
    SELECT max(at) AS at FROM factory.issue_events
    WHERE result = 'applied' AND kind IN ('lead_started', 'shipped', 'woken') AND at > ${since} AND at <= ${input.now}`
  const at = moved[0]?.at
  if (at instanceof Date) return { ready: null, lastMoveAt: at.toISOString() }
  const queue = await input.queue()
  if (queue === null) return null
  const queued: { id: string }[] = await sql`SELECT id FROM factory.issues WHERE state = 'queued'`
  return {
    ready: readyCount(
      queued.map((row) => row.id),
      queue,
    ),
    lastMoveAt: null,
  }
}
