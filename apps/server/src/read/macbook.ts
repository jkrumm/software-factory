import type { SQL } from 'bun'
import * as z from 'zod'
import { boundedRead } from './bounded.ts'

const Seen = z.object({ at: z.date().nullable() })

/** The last time the step host answered, as the places read counts contact; null: none is on record (samples are pruned). */
export async function readLastAnswer(sql: SQL, host: string): Promise<Date | null> {
  const rows = await boundedRead(sql, 5_000, async (tx) => {
    const found: unknown[] = await tx`
      SELECT max(at) AS at FROM (
        SELECT at FROM factory.remote_samples WHERE host = ${host}
        UNION ALL SELECT at FROM factory.step_host_samples WHERE host = ${host} AND answered
      ) heard`
    return found
  })
  return Seen.parse(rows[0]).at
}
