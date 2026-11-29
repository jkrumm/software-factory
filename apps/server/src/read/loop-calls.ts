import type { SQL } from 'bun'
import * as z from 'zod'
import type { LoopCall } from './health.ts'

const Row = z.object({ loop: z.string(), claimed_at: z.date(), finished_at: z.date().nullable() })

/** The agw calls claimed since `since`, open or finished: what `loopHung` does not count. */
export async function readLoopCalls(sql: SQL, since: Date | null): Promise<LoopCall[]> {
  if (since === null) return []
  const rows: unknown[] = await sql`
    SELECT loop, claimed_at, finished_at FROM factory.loop_calls WHERE claimed_at >= ${since}`
  return rows.map((raw) => {
    const row = Row.parse(raw)
    return { loop: row.loop, claimedAt: row.claimed_at, finishedAt: row.finished_at }
  })
}
