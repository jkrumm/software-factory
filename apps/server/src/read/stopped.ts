import type { SQL } from 'bun'
import * as z from 'zod'
import { readQueueDrains } from './limit-cure.ts'
import type { StoppedFacts } from './now-head.ts'

const Count = z.object({ n: z.number().int() })

/** What holds new work at `now` and how much waits for it; `nameOf`: a project's product, '' or null for one never named. */
export async function readStopped(
  sql: SQL,
  now: Date,
  nameOf: (project: string) => string | null,
): Promise<StoppedFacts> {
  const [drains, [counted]] = await Promise.all([
    readQueueDrains(sql, now),
    sql`SELECT count(*)::int AS n FROM factory.issues WHERE state IN ('queued', 'settling')` as Promise<unknown[]>,
  ])
  const whole = drains.find((drain) => drain.project === '') ?? null
  const named = drains.flatMap((drain) => (drain.project === '' ? [] : [nameOf(drain.project) || null]))
  return {
    whole,
    products: [...new Set(named.filter((name) => name !== null))].toSorted((a, b) => a.localeCompare(b)),
    queued: Count.parse(counted).n,
  }
}
